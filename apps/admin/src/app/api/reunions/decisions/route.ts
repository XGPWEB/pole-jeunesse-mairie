import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { queryOne } from '@/lib/db';
import { listerDecisionsSuivies, STATUTS_DECISION, type StatutDecision } from '@/lib/reunions';

/**
 * Suivi des décisions prises en réunion.
 *   GET   : décisions des réunions diffusées (?ouvertes=1 : seulement celles qui restent à faire) ;
 *   PATCH : { id, statut } — mise à jour de l'état de suivi (admin).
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

  const body = await req.json().catch(() => null) as { id?: unknown; statut?: unknown } | null;
  const id = typeof body?.id === 'string' ? body.id : '';
  const statut = body?.statut as StatutDecision;
  if (!id || !STATUTS_DECISION.includes(statut)) return NextResponse.json({ error: 'Requête invalide' }, { status: 400 });

  try {
    const maj = await queryOne<{ id: string }>(`
      UPDATE reunion_decisions SET statut = $3, updated_at = now()
       WHERE id = $1 AND tenant_id = $2 RETURNING id
    `, [id, session.tenant_id, statut]);
    if (!maj) return NextResponse.json({ error: 'Décision introuvable' }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error('[PATCH /api/reunions/decisions]', err);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}
