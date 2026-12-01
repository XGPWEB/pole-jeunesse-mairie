import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { requireAuth } from '@/lib/auth';
import pool, { queryOne } from '@/lib/db';
import { todayLocal } from '@/lib/dates';
import { listerPropositions, validerProposition } from '@/lib/reunions';

/**
 * Idées de points pour l'ordre du jour d'une prochaine réunion.
 *   GET    : l'admin voit toutes les propositions, un animateur les siennes ;
 *   POST   : { titre, details?, reunionId? } — toute l'équipe ;
 *   PATCH  : { id, action: 'retenir', reunionId } | { id, action: 'ecarter', reponse? } (admin) ;
 *   DELETE : ?id= — l'auteur, tant que sa proposition n'est pas traitée.
 */

export async function GET(req: NextRequest) {
  const session = await requireAuth(req);
  if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
  try {
    const propositions = await listerPropositions(session.tenant_id,
      session.role === 'admin' ? {} : { auteurId: session.id });
    return NextResponse.json({ propositions });
  } catch (err) {
    console.error('[GET /api/reunions/propositions]', err);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const session = await requireAuth(req);
  if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
  const { tenant_id } = session;

  const validation = validerProposition(await req.json().catch(() => null));
  if (!validation.ok) return NextResponse.json({ error: validation.erreur }, { status: 400 });
  const { titre, details, reunionId } = validation.valeur;

  try {
    if (reunionId) {
      // Seulement une réunion à venir dont l'ordre du jour est ouvert, et que
      // l'auteur peut voir (un animateur ne connaît pas les brouillons).
      const ouverte = await queryOne(`
        SELECT 1 FROM reunions
         WHERE id = $1 AND tenant_id = $2 AND date >= $3::date
           AND (statut = 'partagee' OR ($4 AND statut = 'brouillon'))
      `, [reunionId, tenant_id, todayLocal(), session.role === 'admin']);
      if (!ouverte) return NextResponse.json({ error: "Cette réunion n'accepte plus de propositions." }, { status: 400 });
    }
    const auteur = await queryOne<{ prenom: string | null; nom: string | null }>(
      'SELECT prenom, nom FROM animateurs WHERE id = $1 AND tenant_id = $2', [session.id, tenant_id]);
    const auteurNom = `${auteur?.prenom ?? ''} ${auteur?.nom ?? ''}`.trim() || session.username;
    const id = `prop-${randomUUID()}`;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`
        INSERT INTO reunion_propositions (id, tenant_id, auteur_id, auteur_nom, titre, details, reunion_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
      `, [id, tenant_id, session.id, auteurNom, titre, details, reunionId]);
      // L'administration est prévenue de chaque idée venue de l'équipe
      // (cible 'admin' : jamais montrée aux animateurs).
      if (session.role !== 'admin') {
        await client.query(`
          INSERT INTO notifications
            (id, type, titre, message, cible, urgent, envoye_par, sortie_url,
             expediteur_id, expediteur_nom, expediteur_username, expediteur_espace, tenant_id)
          VALUES ($1, 'idee-reunion', $2, $3, 'admin', FALSE, $4, '/admin/reunions?onglet=idees', $5, $6, $4, $7, $8)
        `, [`notif-${randomUUID()}`, `💡 Idée pour une réunion — ${titre}`,
            details ? `${auteurNom} : « ${details.length > 300 ? `${details.slice(0, 300)}…` : details} »` : `${auteurNom} propose ce point pour l'ordre du jour.`,
            session.username, session.id, auteurNom, session.espaceAssigne ?? '', tenant_id]);
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    const propositions = await listerPropositions(tenant_id, session.role === 'admin' ? {} : { auteurId: session.id });
    return NextResponse.json({ success: true, id, propositions });
  } catch (err) {
    console.error('[POST /api/reunions/propositions]', err);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  const session = await requireAuth(req);
  if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
  if (session.role !== 'admin') return NextResponse.json({ error: 'Accès refusé' }, { status: 403 });
  const { tenant_id } = session;

  const body = await req.json().catch(() => null) as { id?: unknown; action?: unknown; reunionId?: unknown; reponse?: unknown } | null;
  const id = typeof body?.id === 'string' ? body.id : '';
  const action = body?.action;
  if (!id || (action !== 'retenir' && action !== 'ecarter')) {
    return NextResponse.json({ error: 'Requête invalide' }, { status: 400 });
  }
  const reponse = typeof body?.reponse === 'string' ? body.reponse.trim().slice(0, 2000) : '';

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ titre: string; details: string; auteur_nom: string; statut: string }>(
      'SELECT titre, details, auteur_nom, statut FROM reunion_propositions WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
      [id, tenant_id]);
    const prop = rows[0];
    if (!prop) {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'Proposition introuvable' }, { status: 404 });
    }
    if (prop.statut !== 'proposee') {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'Cette proposition a déjà été traitée.' }, { status: 409 });
    }

    let point: Record<string, unknown> | null = null;
    if (action === 'retenir') {
      const reunionId = typeof body?.reunionId === 'string' ? body.reunionId : '';
      const reu = await client.query(
        `SELECT 1 FROM reunions WHERE id = $1 AND tenant_id = $2 AND statut <> 'cloturee' FOR UPDATE`, [reunionId, tenant_id]);
      if (!reu.rowCount) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: "Choisissez une réunion dont l'ordre du jour est encore ouvert." }, { status: 400 });
      }
      const pid = `pt-${randomUUID()}`;
      const ins = await client.query(`
        INSERT INTO reunion_points (id, reunion_id, tenant_id, ordre, titre, details, porteur, proposition_id)
        VALUES ($1, $2, $3,
                (SELECT COALESCE(max(ordre) + 1, 0) FROM reunion_points WHERE reunion_id = $2),
                $4, $5, $6, $7)
        RETURNING id, ordre, titre, details, porteur, duree_minutes AS "dureeMinutes",
                  proposition_id AS "propositionId", compte_rendu AS "compteRendu"
      `, [pid, reunionId, tenant_id, prop.titre, prop.details, prop.auteur_nom, id]);
      point = ins.rows[0];
      await client.query(`
        UPDATE reunion_propositions SET statut = 'retenue', reunion_id = $3, reponse = $4, traitee_le = now()
         WHERE id = $1 AND tenant_id = $2
      `, [id, tenant_id, reunionId, reponse]);
    } else {
      await client.query(`
        UPDATE reunion_propositions SET statut = 'ecartee', reponse = $3, traitee_le = now()
         WHERE id = $1 AND tenant_id = $2
      `, [id, tenant_id, reponse]);
    }
    await client.query('COMMIT');
    return NextResponse.json({ success: true, point, propositions: await listerPropositions(tenant_id) });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[PATCH /api/reunions/propositions]', err);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  } finally {
    client.release();
  }
}

export async function DELETE(req: NextRequest) {
  const session = await requireAuth(req);
  if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
  const id = req.nextUrl.searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'ID requis' }, { status: 400 });
  try {
    const supprimee = await queryOne(`
      DELETE FROM reunion_propositions
       WHERE id = $1 AND tenant_id = $2 AND auteur_id = $3 AND statut = 'proposee' RETURNING id
    `, [id, session.tenant_id, session.id]);
    if (!supprimee) return NextResponse.json({ error: 'Proposition introuvable ou déjà traitée' }, { status: 404 });
    return NextResponse.json({ success: true, propositions: await listerPropositions(session.tenant_id, { auteurId: session.id }) });
  } catch (err) {
    console.error('[DELETE /api/reunions/propositions]', err);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}
