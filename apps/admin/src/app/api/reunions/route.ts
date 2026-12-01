import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import type { PoolClient } from 'pg';
import { requireAuth, type JWTPayload } from '@/lib/auth';
import pool from '@/lib/db';
import { ecrireAuditDansTransaction } from '@/lib/audit';
import { dateLongue, lireReunion, listerReunions, validerReunion, type StatutReunion } from '@/lib/reunions';

/**
 * Réunions d'équipe.
 *   GET    : liste (les animateurs ne voient pas les ordres du jour en préparation) ;
 *   POST   : création ou enregistrement complet d'une réunion (admin) :
 *            informations, ordre du jour, ce qui s'est dit, décisions ;
 *   PATCH  : { id, action: 'partager' | 'cloturer' | 'rouvrir', notifier? } (admin) ;
 *   DELETE : ?id= (admin).
 */

const estAdmin = (s: JWTPayload) => s.role === 'admin';

export async function GET(req: NextRequest) {
  const session = await requireAuth(req);
  if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
  try {
    const id = req.nextUrl.searchParams.get('id');
    if (id) {
      const reunion = await lireReunion(session.tenant_id, id, { brouillons: estAdmin(session) });
      if (!reunion) return NextResponse.json({ error: 'Réunion introuvable' }, { status: 404 });
      return NextResponse.json({ reunion });
    }
    return NextResponse.json({ reunions: await listerReunions(session.tenant_id, { brouillons: estAdmin(session) }) });
  } catch (err) {
    console.error('[GET /api/reunions]', err);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}

class Refus extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

/**
 * Remet en attente les idées des animateurs dont le point a été retiré de
 * l'ordre du jour (ou dont la réunion est supprimée) : elles réapparaissent
 * dans la liste des propositions à traiter.
 */
async function libererPropositionsOrphelines(client: PoolClient, reunionId: string, tenantId: string) {
  await client.query(`
    UPDATE reunion_propositions SET statut = 'proposee', reunion_id = NULL, traitee_le = NULL
     WHERE tenant_id = $2 AND reunion_id = $1 AND statut = 'retenue'
       AND id NOT IN (SELECT proposition_id FROM reunion_points
                       WHERE reunion_id = $1 AND proposition_id IS NOT NULL)
  `, [reunionId, tenantId]);
}

export async function POST(req: NextRequest) {
  const session = await requireAuth(req);
  if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
  if (!estAdmin(session)) return NextResponse.json({ error: 'Accès refusé' }, { status: 403 });
  const { tenant_id } = session;

  const validation = validerReunion(await req.json().catch(() => null));
  if (!validation.ok) return NextResponse.json({ error: validation.erreur }, { status: 400 });
  const r = validation.valeur;

  const client = await pool.connect();
  let reunionId: string;
  try {
    await client.query('BEGIN');

    if (r.id) {
      const maj = await client.query(`
        UPDATE reunions SET titre = $3, date = $4, heure_debut = $5, heure_fin = $6, lieu = $7,
               presents = $8, excuses = $9, notes = $10, updated_at = now()
         WHERE id = $1 AND tenant_id = $2
      `, [r.id, tenant_id, r.titre, r.date, r.heureDebut, r.heureFin, r.lieu, r.presents, r.excuses, r.notes]);
      if (maj.rowCount === 0) throw new Refus('Réunion introuvable', 404);
      reunionId = r.id;
    } else {
      reunionId = `reu-${randomUUID()}`;
      await client.query(`
        INSERT INTO reunions (id, tenant_id, titre, date, heure_debut, heure_fin, lieu, presents, excuses, notes, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      `, [reunionId, tenant_id, r.titre, r.date, r.heureDebut, r.heureFin, r.lieu, r.presents, r.excuses, r.notes, session.id]);
    }

    // Points : ceux qui ont un identifiant doivent appartenir à CETTE réunion ;
    // les autres sont créés ; ceux qui ne sont plus envoyés sont retirés.
    const existants = await client.query<{ id: string }>(
      'SELECT id FROM reunion_points WHERE reunion_id = $1 AND tenant_id = $2', [reunionId, tenant_id]);
    const idsExistants = new Set(existants.rows.map(x => x.id));
    for (const p of r.points) {
      if (p.id && !idsExistants.has(p.id)) throw new Refus("Un point de l'ordre du jour n'appartient pas à cette réunion.");
    }
    const gardes = r.points.map(p => p.id).filter((x): x is string => !!x);
    await client.query(
      'DELETE FROM reunion_points WHERE reunion_id = $1 AND tenant_id = $2 AND NOT (id = ANY($3::text[]))',
      [reunionId, tenant_id, gardes]);

    const idsPoints: string[] = [];
    for (const [ordre, p] of r.points.entries()) {
      const pid = p.id ?? `pt-${randomUUID()}`;
      idsPoints.push(pid);
      if (p.id) {
        await client.query(`
          UPDATE reunion_points SET ordre = $3, titre = $4, details = $5, porteur = $6, duree_minutes = $7, compte_rendu = $8
           WHERE id = $1 AND reunion_id = $2
        `, [pid, reunionId, ordre, p.titre, p.details, p.porteur, p.dureeMinutes, p.compteRendu]);
      } else {
        // Un point neuf ne se rattache qu'à une idée déjà retenue pour cette réunion.
        const propositionId = p.propositionId
          ? (await client.query('SELECT 1 FROM reunion_propositions WHERE id = $1 AND tenant_id = $2 AND reunion_id = $3',
              [p.propositionId, tenant_id, reunionId])).rowCount ? p.propositionId : null
          : null;
        await client.query(`
          INSERT INTO reunion_points (id, reunion_id, tenant_id, ordre, titre, details, porteur, duree_minutes, proposition_id, compte_rendu)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        `, [pid, reunionId, tenant_id, ordre, p.titre, p.details, p.porteur, p.dureeMinutes, propositionId, p.compteRendu]);
      }
    }
    await libererPropositionsOrphelines(client, reunionId, tenant_id);

    // Décisions : même règle que les points.
    const decExistantes = await client.query<{ id: string }>(
      'SELECT id FROM reunion_decisions WHERE reunion_id = $1 AND tenant_id = $2', [reunionId, tenant_id]);
    const idsDec = new Set(decExistantes.rows.map(x => x.id));
    for (const d of r.decisions) {
      if (d.id && !idsDec.has(d.id)) throw new Refus("Une décision n'appartient pas à cette réunion.");
    }
    await client.query(
      'DELETE FROM reunion_decisions WHERE reunion_id = $1 AND tenant_id = $2 AND NOT (id = ANY($3::text[]))',
      [reunionId, tenant_id, r.decisions.map(d => d.id).filter((x): x is string => !!x)]);
    for (const [ordre, d] of r.decisions.entries()) {
      const pointId = d.pointIndex == null ? null : idsPoints[d.pointIndex];
      if (d.id) {
        await client.query(`
          UPDATE reunion_decisions SET point_id = $3, ordre = $4, texte = $5, responsable = $6, echeance = $7, statut = $8, updated_at = now()
           WHERE id = $1 AND reunion_id = $2
        `, [d.id, reunionId, pointId, ordre, d.texte, d.responsable, d.echeance, d.statut]);
      } else {
        await client.query(`
          INSERT INTO reunion_decisions (id, reunion_id, point_id, tenant_id, ordre, texte, responsable, echeance, statut)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        `, [`dec-${randomUUID()}`, reunionId, pointId, tenant_id, ordre, d.texte, d.responsable, d.echeance, d.statut]);
      }
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err instanceof Refus) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error('[POST /api/reunions]', err);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  } finally {
    client.release();
  }

  const reunion = await lireReunion(tenant_id, reunionId, { brouillons: true });
  return NextResponse.json({ success: true, reunion });
}

const TRANSITIONS: Record<string, { depuis: StatutReunion[]; vers: StatutReunion }> = {
  partager: { depuis: ['brouillon'], vers: 'partagee' },
  cloturer: { depuis: ['brouillon', 'partagee'], vers: 'cloturee' },
  rouvrir: { depuis: ['cloturee'], vers: 'partagee' },
};

export async function PATCH(req: NextRequest) {
  const session = await requireAuth(req);
  if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
  if (!estAdmin(session)) return NextResponse.json({ error: 'Accès refusé' }, { status: 403 });
  const { tenant_id } = session;

  const body = await req.json().catch(() => null) as { id?: unknown; action?: unknown; notifier?: unknown } | null;
  const id = typeof body?.id === 'string' ? body.id : '';
  const action = typeof body?.action === 'string' ? body.action : '';
  const transition = TRANSITIONS[action];
  if (!id || !transition) return NextResponse.json({ error: 'Requête invalide' }, { status: 400 });
  const notifier = body?.notifier !== false;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ statut: StatutReunion; titre: string; date: string; nb: number }>(`
      SELECT statut, titre, date::text AS date,
             (SELECT count(*)::int FROM reunion_points WHERE reunion_id = r.id) AS nb
        FROM reunions r WHERE id = $1 AND tenant_id = $2 FOR UPDATE
    `, [id, tenant_id]);
    const actuelle = rows[0];
    if (!actuelle) throw new Refus('Réunion introuvable', 404);
    if (!transition.depuis.includes(actuelle.statut)) throw new Refus('Cette action ne correspond pas à l’état de la réunion.', 409);
    if (action === 'partager' && actuelle.nb === 0) throw new Refus("Ajoutez au moins un point à l'ordre du jour avant de le diffuser.");

    await client.query(`
      UPDATE reunions SET statut = $3, updated_at = now(),
             partagee_le = CASE WHEN $3 = 'partagee' THEN COALESCE(partagee_le, now()) ELSE partagee_le END,
             cloturee_le = CASE WHEN $3 = 'cloturee' THEN now() ELSE cloturee_le END
       WHERE id = $1 AND tenant_id = $2
    `, [id, tenant_id, transition.vers]);

    if (notifier && action !== 'rouvrir') {
      const quand = dateLongue(actuelle.date);
      const [titre, message] = action === 'partager'
        ? [`Ordre du jour : ${actuelle.titre}`, `L'ordre du jour de la réunion du ${quand} est disponible. Vous pouvez encore proposer des points.`]
        : [`Relevé de décisions : ${actuelle.titre}`, `Le relevé de décisions de la réunion du ${quand} est disponible.`];
      await client.query(`
        INSERT INTO notifications (id, type, titre, message, cible, urgent, envoye_par, sortie_url, tenant_id)
        VALUES ($1, 'reunion', $2, $3, 'Tous', false, $4, $5, $6)
      `, [`notif-${randomUUID()}`, titre, message, session.username, `/animateur/reunions/${id}`, tenant_id]);
    }

    await ecrireAuditDansTransaction(client, {
      action: `REUNION_${action.toUpperCase()}`, tableName: 'reunions', recordId: id,
      animateurId: session.id, animateurUsername: session.username, tenant_id,
    });
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err instanceof Refus) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error('[PATCH /api/reunions]', err);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  } finally {
    client.release();
  }

  return NextResponse.json({ success: true, reunion: await lireReunion(tenant_id, id, { brouillons: true }) });
}

export async function DELETE(req: NextRequest) {
  const session = await requireAuth(req);
  if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
  if (!estAdmin(session)) return NextResponse.json({ error: 'Accès refusé' }, { status: 403 });
  const { tenant_id } = session;
  const id = req.nextUrl.searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'ID requis' }, { status: 400 });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Les idées retenues pour cette réunion redeviennent des propositions à traiter.
    await client.query(`
      UPDATE reunion_propositions SET statut = 'proposee', reunion_id = NULL, traitee_le = NULL
       WHERE tenant_id = $2 AND reunion_id = $1 AND statut = 'retenue'
    `, [id, tenant_id]);
    const { rows } = await client.query<{ titre: string }>(
      'DELETE FROM reunions WHERE id = $1 AND tenant_id = $2 RETURNING titre', [id, tenant_id]);
    if (!rows[0]) throw new Refus('Réunion introuvable', 404);
    await ecrireAuditDansTransaction(client, {
      action: 'REUNION_SUPPRIMEE', tableName: 'reunions', recordId: id,
      animateurId: session.id, animateurUsername: session.username, tenant_id, details: { titre: rows[0].titre },
    });
    await client.query('COMMIT');
    return NextResponse.json({ success: true });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err instanceof Refus) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error('[DELETE /api/reunions]', err);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  } finally {
    client.release();
  }
}
