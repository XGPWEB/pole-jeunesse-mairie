/**
 * Espace « Réunions » : lectures en base partagées par les pages et les
 * routes API (`/api/reunions`). Règles et types : lib/reunions-regles.ts.
 */
import { query, queryOne } from '@/lib/db';
import type { DecisionSuivie, Decision, PointOdj, Proposition, Reunion, ReunionComplete } from '@/lib/reunions-regles';

export * from '@/lib/reunions-regles';

// ── Lectures ────────────────────────────────────────────────────────────────

const COLONNES_REUNION = `
  r.id, r.titre, r.date::text AS date, r.heure_debut AS "heureDebut", r.heure_fin AS "heureFin",
  r.lieu, r.statut, r.presents, r.excuses, r.notes,
  r.partagee_le AS "partageeLe", r.cloturee_le AS "clotureeLe"
`;

/** Réunions du tenant, les plus récentes d'abord. Les animateurs ne voient pas les brouillons. */
export async function listerReunions(tenantId: string, opts: { brouillons: boolean }): Promise<Reunion[]> {
  return query<Reunion>(`
    SELECT ${COLONNES_REUNION},
           (SELECT count(*)::int FROM reunion_points p WHERE p.reunion_id = r.id) AS "nbPoints",
           (SELECT count(*)::int FROM reunion_decisions d WHERE d.reunion_id = r.id) AS "nbDecisions"
      FROM reunions r
     WHERE r.tenant_id = $1 AND ($2 OR r.statut <> 'brouillon')
     ORDER BY r.date DESC, r.heure_debut DESC
  `, [tenantId, opts.brouillons]);
}

export async function lireReunion(tenantId: string, id: string, opts: { brouillons: boolean }): Promise<ReunionComplete | null> {
  const reunion = await queryOne<Reunion>(`
    SELECT ${COLONNES_REUNION} FROM reunions r
     WHERE r.id = $1 AND r.tenant_id = $2 AND ($3 OR r.statut <> 'brouillon')
  `, [id, tenantId, opts.brouillons]);
  if (!reunion) return null;
  const [points, decisions] = await Promise.all([
    query<PointOdj>(`
      SELECT id, ordre, titre, details, porteur, duree_minutes AS "dureeMinutes",
             proposition_id AS "propositionId", compte_rendu AS "compteRendu"
        FROM reunion_points WHERE reunion_id = $1 AND tenant_id = $2 ORDER BY ordre, id
    `, [id, tenantId]),
    query<Decision>(`
      SELECT id, point_id AS "pointId", ordre, texte, responsable, echeance::text AS echeance, statut
        FROM reunion_decisions WHERE reunion_id = $1 AND tenant_id = $2 ORDER BY ordre, id
    `, [id, tenantId]),
  ]);
  return { ...reunion, points, decisions };
}

/** Décisions des réunions diffusées, pour le tableau de suivi. */
export async function listerDecisionsSuivies(tenantId: string, opts: { brouillons: boolean; seulementOuvertes?: boolean }): Promise<DecisionSuivie[]> {
  return query<DecisionSuivie>(`
    SELECT d.id, d.point_id AS "pointId", d.ordre, d.texte, d.responsable, d.echeance::text AS echeance, d.statut,
           r.id AS "reunionId", r.titre AS "reunionTitre", r.date::text AS "reunionDate"
      FROM reunion_decisions d
      JOIN reunions r ON r.id = d.reunion_id AND r.tenant_id = d.tenant_id
     WHERE d.tenant_id = $1 AND ($2 OR r.statut <> 'brouillon') AND (NOT $3 OR d.statut <> 'fait')
     ORDER BY (d.statut = 'fait'), d.echeance NULLS LAST, r.date DESC, d.ordre
  `, [tenantId, opts.brouillons, opts.seulementOuvertes ?? false]);
}

/** Propositions du tenant (admin) ou d'un auteur (animateur). */
export async function listerPropositions(tenantId: string, opts: { auteurId?: string } = {}): Promise<Proposition[]> {
  return query<Proposition>(`
    SELECT p.id, p.auteur_id AS "auteurId", p.auteur_nom AS "auteurNom", p.titre, p.details, p.statut,
           p.reunion_id AS "reunionId", r.titre AS "reunionTitre", r.date::text AS "reunionDate",
           p.reponse, p.created_at AS "createdAt"
      FROM reunion_propositions p
      LEFT JOIN reunions r ON r.id = p.reunion_id AND r.tenant_id = p.tenant_id
     WHERE p.tenant_id = $1 AND ($2::text IS NULL OR p.auteur_id = $2)
     ORDER BY (p.statut <> 'proposee'), p.created_at DESC
  `, [tenantId, opts.auteurId ?? null]);
}

/**
 * Réunions à venir auxquelles une idée peut être rattachée : celles dont
 * l'ordre du jour est encore ouvert (brouillon pour l'admin, diffusé pour
 * tous), à partir d'aujourd'hui.
 */
export async function reunionsOuvertesAuxPropositions(tenantId: string, aujourdHui: string, opts: { brouillons: boolean }): Promise<Pick<Reunion, 'id' | 'titre' | 'date' | 'statut'>[]> {
  return query(`
    SELECT id, titre, date::text AS date, statut FROM reunions
     WHERE tenant_id = $1 AND date >= $2::date
       AND (statut = 'partagee' OR ($3 AND statut = 'brouillon'))
     ORDER BY date, heure_debut
  `, [tenantId, aujourdHui, opts.brouillons]);
}

