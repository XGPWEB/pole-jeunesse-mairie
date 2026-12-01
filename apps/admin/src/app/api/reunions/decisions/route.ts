import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { queryOne } from '@/lib/db';
import { estDateCivile } from '@/lib/dates';
import { listerDecisionsSuivies, STATUTS_DECISION, type StatutDecision } from '@/lib/reunions';

/**
 * Suivi des décisions prises en réunion.
 *   GET   : décisions des réunions diffusées (?ouvertes=1 : seulement celles qui restent à faire) ;
 *   PATCH : { id, statut?, responsable?, echeance? } — mise à jour du suivi (admin) ;
 *           seuls les champs présents sont modifiés.
 */
export async function GET(req: NextRequest) {
  const session = await requireAuth(req);
  if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
  try {
    const decisions = await listerDecisionsSuivies(session.tenant_id, {
      brouillons: session.role === 'admin',
      seulementOuvertes: req.nextUrl.searchParams.get('ouvertes') === '1',
    });
    return NextResponse.json({ decisions });
  } catch (err) {
    console.error('[GET /api/reunions/decisions]', err);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  const session = await requireAuth(req);
  if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
  if (session.role !== 'admin') return NextResponse.json({ error: 'Accès refusé' }, { status: 403 });

  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  const id = typeof body?.id === 'string' ? body.id : '';
  if (!id || !body) return NextResponse.json({ error: 'Requête invalide' }, { status: 400 });

  // Seuls les champs envoyés sont modifiés (édition « cellule par cellule »).
  const avecStatut = 'statut' in body;
  const avecResponsable = 'responsable' in body;
  const avecEcheance = 'echeance' in body;
  if (!avecStatut && !avecResponsable && !avecEcheance) return NextResponse.json({ error: 'Rien à modifier' }, { status: 400 });

  const statut = body.statut as StatutDecision;
  if (avecStatut && !STATUTS_DECISION.includes(statut)) return NextResponse.json({ error: 'État de suivi invalide' }, { status: 400 });
  const responsable = typeof body.responsable === 'string' ? body.responsable.trim() : null;
  if (avecResponsable && (responsable === null || responsable.length > 200)) return NextResponse.json({ error: 'Responsable invalide' }, { status: 400 });
  const echeance = body.echeance === '' || body.echeance == null ? null : body.echeance;
  if (avecEcheance && echeance !== null && !estDateCivile(echeance)) return NextResponse.json({ error: 'Échéance invalide' }, { status: 400 });

  try {
    const maj = await queryOne<{ id: string }>(`
      UPDATE reunion_decisions
         SET statut      = CASE WHEN $4 THEN $3 ELSE statut END,
             responsable = CASE WHEN $6 THEN $5 ELSE responsable END,
             echeance    = CASE WHEN $8 THEN $7::date ELSE echeance END,
             updated_at  = now()
       WHERE id = $1 AND tenant_id = $2 RETURNING id
    `, [id, session.tenant_id, avecStatut ? statut : null, avecStatut,
        avecResponsable ? responsable : null, avecResponsable, avecEcheance ? echeance : null, avecEcheance]);
    if (!maj) return NextResponse.json({ error: 'Décision introuvable' }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error('[PATCH /api/reunions/decisions]', err);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}
