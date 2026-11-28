import pool from '@/lib/db';
import { lireAnnee } from '@/lib/annee-scolaire';

/**
 * Lecture (seule) de l'archive d'une année scolaire clôturée : chaque élément
 * y est conservé tel qu'il était à la clôture (archives_annee.donnees, JSON de
 * la ligne d'origine). Rien ici ne modifie l'archive.
 *
 * Les pièces jointes (fiche AGORA, fiche santé, bon de commande) sont lourdes :
 * elles sont retirées des listes et fiches (remplacées par un indicateur) et
 * ne sont lues qu'à la demande, par pieceArchivee().
 */

export type Donnees = Record<string, any>;

const PIECES = ['fiche_agora', 'fiche_sante', 'bon_commande'] as const;
export type ChampPiece = (typeof PIECES)[number];

/** JSON sans les pièces jointes, avec un indicateur « a_<pièce> ». */
const SANS_PIECES = `(donnees - 'fiche_agora' - 'fiche_sante' - 'bon_commande')
  || jsonb_build_object(
       'a_fiche_agora', COALESCE(donnees->>'fiche_agora', '') <> '',
       'a_fiche_sante', COALESCE(donnees->>'fiche_sante', '') <> '',
       'a_bon_commande', COALESCE(donnees->>'bon_commande', '') <> '')`;

export interface ClotureArchivee {
  annee: string;
  debut: string;
  fin: string;
  clotureeLe: string;
  clotureeParNom: string;
  comptes: Record<string, number>;
}

/** L'année est-elle archivée pour cette structure ? (null sinon, ou si l'année est mal écrite) */
export async function clotureArchivee(tenantId: string, annee: string): Promise<ClotureArchivee | null> {
  if (!lireAnnee(annee)) return null;
  const { rows } = await pool.query(
    `SELECT annee, debut::text AS debut, fin::text AS fin, cloturee_le AS "clotureeLe",
            COALESCE(cloturee_par_nom, '') AS "clotureeParNom", comptes
       FROM annees_scolaires_clotures WHERE tenant_id = $1 AND annee = $2`, [tenantId, annee]);
  if (!rows[0]) return null;
  return { ...rows[0], clotureeLe: new Date(rows[0].clotureeLe).toISOString() };
}

const TRI: Record<string, string> = {
  jeunes: `lower(donnees->>'nom'), lower(donnees->>'prenom')`,
  activites: `donnees->>'date', donnees->>'titre'`,
  sorties: `donnees->>'date', donnees->>'titre'`,
  pij_accueils: `donnees->>'date_visite', lower(donnees->>'nom')`,
  pij_dossiers: `lower(donnees->>'nom'), lower(donnees->>'prenom')`,
  pij_rdv: `donnees->>'date', donnees->>'heure'`,
  projets: `lower(donnees->>'titre')`,
  evenements: `donnees->>'date', donnees->>'titre'`,
  actualites: `donnees->>'date' DESC`,
  reservations_vehicules: `donnees->>'date_debut'`,
};

/**
 * Éléments d'une catégorie, triés. `recherche` filtre sur le nom, le prénom
 * ou le titre (sans tenir compte de la casse). Au plus `limite` éléments.
 */
export async function lireCategorie(
  tenantId: string, annee: string, categorie: string,
  opts: { recherche?: string; limite?: number } = {},
): Promise<{ elements: Donnees[]; total: number }> {
  const tri = TRI[categorie] ?? 'id';
  const limite = Math.min(Math.max(opts.limite ?? 500, 1), 2000);
  const recherche = (opts.recherche ?? '').trim();
  const params: unknown[] = [tenantId, annee, categorie];
  let filtre = '';
  if (recherche) {
    params.push(`%${recherche.replace(/[\\%_]/g, m => `\\${m}`)}%`);
    filtre = `AND (concat_ws(' ', donnees->>'nom', donnees->>'prenom', donnees->>'prenom', donnees->>'nom', donnees->>'titre') ILIKE $4)`;
  }
  const { rows } = await pool.query(
    `SELECT ${SANS_PIECES} AS d, count(*) OVER () AS total
       FROM archives_annee
      WHERE tenant_id = $1 AND annee = $2 AND categorie = $3 ${filtre}
      ORDER BY ${tri}
      LIMIT ${limite}`, params);
  return { elements: rows.map(r => r.d), total: rows[0] ? Number(rows[0].total) : 0 };
}

export interface FicheJeuneArchivee {
  jeune: Donnees;
  contacts: Donnees[];
  inscriptions: Donnees[];
  presences: Donnees[];
  pointages: Donnees[];
  sorties: Donnees[];
}

/** Fiche complète d'un jeune archivé, avec tout ce qui le concerne dans la même archive. */
export async function jeuneArchive(tenantId: string, annee: string, id: string): Promise<FicheJeuneArchivee | null> {
  const base = `FROM archives_annee WHERE tenant_id = $1 AND annee = $2`;
  const j = await pool.query(`SELECT ${SANS_PIECES} AS d ${base} AND categorie = 'jeunes' AND id_origine = $3`, [tenantId, annee, id]);
  if (!j.rows[0]) return null;
  const parJeune = async (categorie: string, tri: string) => (await pool.query(
    `SELECT donnees AS d ${base} AND categorie = $3 AND donnees->>'jeune_id' = $4 ORDER BY ${tri}`,
    [tenantId, annee, categorie, id])).rows.map(r => r.d);
  const [contacts, inscriptions, presences, pointages] = await Promise.all([
    parJeune('jeunes_contacts', `donnees->>'nom'`),
    parJeune('inscriptions', `donnees->>'date_inscription'`),
    parJeune('presences', `donnees->>'date'`),
    parJeune('pointages', `donnees->>'date', donnees->>'heure_arrivee'`),
  ]);
  // Titres des activités (présences) et des sorties (participations), lus dans la même archive.
  const activites = new Map((await pool.query(
    `SELECT id_origine, donnees->>'titre' AS titre ${base} AND categorie = 'activites'`, [tenantId, annee])).rows
    .map(r => [r.id_origine, r.titre]));
  const sorties = (await pool.query(
    `SELECT s.donnees->>'id' AS id, s.donnees->>'titre' AS titre, s.donnees->>'date' AS date,
            s.donnees->>'lieu_destination' AS destination, (p.donnees->>'en_attente')::boolean AS en_attente
       FROM archives_annee p
       JOIN archives_annee s ON s.tenant_id = p.tenant_id AND s.annee = p.annee
                            AND s.categorie = 'sorties' AND s.id_origine = p.donnees->>'sortie_id'
      WHERE p.tenant_id = $1 AND p.annee = $2 AND p.categorie = 'sorties_participants' AND p.donnees->>'jeune_id' = $3
      ORDER BY s.donnees->>'date'`, [tenantId, annee, id])).rows;
  return {
    jeune: j.rows[0].d,
    contacts,
    inscriptions,
    presences: presences.map(p => ({ ...p, activite_titre: activites.get(p.activite_id) ?? null })),
    pointages: pointages.map(p => ({ ...p, activite_titre: p.activite_id ? activites.get(p.activite_id) ?? null : null })),
    sorties,
  };
}

/** Une pièce jointe archivée (contenu stocké + nom), ou null. */
export async function pieceArchivee(
  tenantId: string, annee: string, categorie: string, id: string, champ: string,
): Promise<{ valeur: string; nom: string | null } | null> {
  const autorise = (categorie === 'jeunes' && (champ === 'fiche_agora' || champ === 'fiche_sante'))
    || (categorie === 'sorties' && champ === 'bon_commande');
  if (!autorise || !lireAnnee(annee)) return null;
  // Champ choisi parmi trois constantes ci-dessus, jamais d'après la requête telle quelle.
  const c = PIECES.find(p => p === champ)!;
  const { rows } = await pool.query(
    `SELECT donnees->>'${c}' AS valeur, donnees->>'${c}_nom' AS nom
       FROM archives_annee WHERE tenant_id = $1 AND annee = $2 AND categorie = $3 AND id_origine = $4`,
    [tenantId, annee, categorie, id]);
  if (!rows[0]?.valeur) return null;
  return { valeur: rows[0].valeur, nom: rows[0].nom };
}

/** Chiffres clés de l'année archivée. */
export async function syntheseArchive(tenantId: string, annee: string): Promise<{
  jeunesParEspace: { espaceId: string | null; nombre: number }[];
  presencesPresent: number;
  pointagesJeunes: number;
}> {
  const params = [tenantId, annee];
  const [parEspace, presences, pointages] = await Promise.all([
    pool.query(`SELECT donnees->>'espace_id' AS "espaceId", count(*)::int AS nombre FROM archives_annee
                 WHERE tenant_id = $1 AND annee = $2 AND categorie = 'jeunes' GROUP BY 1 ORDER BY 2 DESC`, params),
    pool.query(`SELECT count(*)::int AS n FROM archives_annee
                 WHERE tenant_id = $1 AND annee = $2 AND categorie = 'presences' AND donnees->>'statut' = 'present'`, params),
    pool.query(`SELECT count(DISTINCT donnees->>'jeune_id')::int AS n FROM archives_annee
                 WHERE tenant_id = $1 AND annee = $2 AND categorie = 'pointages' AND donnees->>'jeune_id' IS NOT NULL`, params),
  ]);
  return { jeunesParEspace: parEspace.rows, presencesPresent: presences.rows[0].n, pointagesJeunes: pointages.rows[0].n };
}

/**
 * Inscrit une consultation de l'archive au journal d'audit, une seule fois par
 * période de 30 secondes pour la même personne et la même consultation (une
 * page peut être rendue deux fois pour un seul affichage). « Au mieux » : un
 * échec d'écriture n'empêche pas la consultation.
 */
export async function journaliserConsultation(
  session: { id: string; tenant_id: string; username?: string },
  annee: string,
  details: Record<string, unknown>,
): Promise<void> {
  try {
    const d = JSON.stringify(Object.fromEntries(Object.entries(details).filter(([, v]) => v !== undefined && v !== '')));
    await pool.query(
      `INSERT INTO audit_log (action, table_name, record_id, animateur_id, animateur_username, tenant_id, details)
       SELECT 'CONSULTATION_ARCHIVE', 'archives_annee', $1::text, $2::text, $3::text, $4::varchar, $5::jsonb
        WHERE NOT EXISTS (
          SELECT 1 FROM audit_log
           WHERE action = 'CONSULTATION_ARCHIVE' AND record_id = $1::text AND animateur_id = $2::text AND tenant_id = $4::varchar
             AND details = $5::jsonb AND created_at > now() - interval '30 seconds')`,
      [annee, session.id, session.username ?? null, session.tenant_id, d]);
  } catch (e) {
    console.error('[archive] journal de consultation', e);
  }
}
