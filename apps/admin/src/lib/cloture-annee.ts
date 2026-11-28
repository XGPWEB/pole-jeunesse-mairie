import type { PoolClient } from 'pg';
import pool from '@/lib/db';
import { ecrireAuditDansTransaction } from '@/lib/audit';
import { lireAnnee, finConservation, anneeACloturer, cloturePossible, etapeRappel, type AnneeScolaire } from '@/lib/annee-scolaire';

/**
 * Clôture d'une année scolaire : tout le périmètre est COPIÉ dans
 * archives_annee puis SUPPRIMÉ des tables de travail, dans une seule
 * transaction (tout ou rien). Ce qui est daté à partir du 1er septembre
 * suivant (rentrée déjà préparée) reste en place.
 *
 * Le périmètre est décrit une seule fois (SELECTIONS) : l'aperçu, l'archivage
 * et la suppression utilisent exactement les mêmes lignes. Les identifiants
 * sont figés au début de la transaction dans des tables temporaires : une
 * saisie faite pendant la clôture n'est ni archivée ni supprimée.
 */

export interface Categorie {
  /** Nom de la catégorie dans l'archive (et clé des comptes). */
  categorie: string;
  /** Libellé affiché. */
  libelle: string;
  /** Table d'origine. */
  table: string;
  /** Table temporaire des identifiants retenus. */
  temp: string;
  /** Colonne d'identifiant (texte) dans la table d'origine. */
  cle: string;
  /** Requête (paramètres $1 = tenant, $2 = limite AAAA-MM-JJ) des identifiants retenus. */
  selection: string;
}

// Ordre = ordre de SUPPRESSION (les lignes qui en référencent d'autres d'abord).
// Les sélections des « enfants » s'appuient sur les tables temporaires des
// parents (_cl_jeunes, _cl_activites…), déclarées plus bas mais créées avant.
const PARENTS: Categorie[] = [
  { categorie: 'jeunes', libelle: 'Fiches jeunes', table: 'jeunes', temp: '_cl_jeunes', cle: 'id',
    selection: `SELECT id FROM jeunes WHERE tenant_id = $1 AND (created_at IS NULL OR created_at < $2::date)` },
  { categorie: 'activites', libelle: 'Activités', table: 'activites', temp: '_cl_activites', cle: 'id',
    selection: `SELECT id FROM activites WHERE tenant_id = $1 AND COALESCE(date, created_at::date, '0001-01-01') < $2::date` },
  { categorie: 'sorties', libelle: 'Sorties', table: 'sorties', temp: '_cl_sorties', cle: 'id',
    selection: `SELECT id FROM sorties WHERE tenant_id = $1 AND COALESCE(date, created_at::date, '0001-01-01') < $2::date` },
  { categorie: 'pij_dossiers', libelle: 'PIJ — dossiers', table: 'pij_dossiers', temp: '_cl_pij_dossiers', cle: 'id',
    selection: `SELECT id FROM pij_dossiers WHERE tenant_id = $1 AND (created_at IS NULL OR created_at < $2::date)` },
  { categorie: 'projets', libelle: 'Projets', table: 'projets', temp: '_cl_projets', cle: 'id',
    selection: `SELECT id FROM projets WHERE tenant_id = $1 AND (created_at IS NULL OR created_at < $2::date)` },
];

const ENFANTS: Categorie[] = [
  { categorie: 'inscriptions', libelle: 'Inscriptions', table: 'inscriptions', temp: '_cl_inscriptions', cle: 'id',
    selection: `SELECT id FROM inscriptions WHERE tenant_id = $1
                  AND (jeune_id IN (SELECT id FROM _cl_jeunes) OR activite_id IN (SELECT id FROM _cl_activites))` },
  { categorie: 'presences', libelle: 'Présences', table: 'presences', temp: '_cl_presences', cle: 'id',
    selection: `SELECT id::text FROM presences WHERE tenant_id = $1
                  AND (jeune_id IN (SELECT id FROM _cl_jeunes) OR activite_id IN (SELECT id FROM _cl_activites))` },
  { categorie: 'pointages', libelle: 'Pointages', table: 'pointages', temp: '_cl_pointages', cle: 'id',
    selection: `SELECT id FROM pointages WHERE tenant_id = $1
                  AND (jeune_id IN (SELECT id FROM _cl_jeunes) OR activite_id IN (SELECT id FROM _cl_activites)
                       OR COALESCE(date, created_at::date, '0001-01-01') < $2::date)` },
  { categorie: 'sorties_participants', libelle: 'Participants aux sorties', table: 'sorties_participants', temp: '_cl_sorties_participants',
    cle: `sortie_id || '|' || jeune_id`,
    selection: `SELECT sp.sortie_id || '|' || sp.jeune_id FROM sorties_participants sp
                  WHERE (sp.sortie_id IN (SELECT id FROM _cl_sorties) OR sp.jeune_id IN (SELECT id FROM _cl_jeunes))
                    AND EXISTS (SELECT 1 FROM sorties s WHERE s.id = sp.sortie_id AND s.tenant_id = $1)` },
  { categorie: 'jeunes_contacts', libelle: 'Contacts des jeunes', table: 'jeunes_contacts', temp: '_cl_jeunes_contacts', cle: 'id',
    selection: `SELECT id::text FROM jeunes_contacts WHERE jeune_id IN (SELECT id FROM _cl_jeunes)` },
  { categorie: 'pij_missions', libelle: 'PIJ — missions', table: 'pij_missions', temp: '_cl_pij_missions', cle: 'id',
    selection: `SELECT id::text FROM pij_missions WHERE tenant_id = $1 AND dossier_id IN (SELECT id FROM _cl_pij_dossiers)` },
  { categorie: 'projets_budget', libelle: 'Budgets des projets', table: 'projets_budget', temp: '_cl_projets_budget', cle: 'id',
    selection: `SELECT id::text FROM projets_budget WHERE projet_id IN (SELECT id FROM _cl_projets)` },
];

const AUTONOMES: Categorie[] = [
  { categorie: 'pij_rdv', libelle: 'PIJ — rendez-vous', table: 'pij_rdv', temp: '_cl_pij_rdv', cle: 'id',
    selection: `SELECT id::text FROM pij_rdv WHERE tenant_id = $1 AND COALESCE(date, created_at::date, '0001-01-01') < $2::date` },
  { categorie: 'pij_accueils', libelle: 'PIJ — accueils', table: 'pij_accueils', temp: '_cl_pij_accueils', cle: 'id',
    selection: `SELECT id::text FROM pij_accueils WHERE tenant_id = $1 AND COALESCE(date_visite, created_at::date, '0001-01-01') < $2::date` },
  { categorie: 'evenements', libelle: 'Événements', table: 'evenements', temp: '_cl_evenements', cle: 'id',
    selection: `SELECT id::text FROM evenements WHERE tenant_id = $1 AND COALESCE(date, created_at::date, '0001-01-01') < $2::date` },
  { categorie: 'actualites', libelle: 'Actualités', table: 'actualites', temp: '_cl_actualites', cle: 'id',
    selection: `SELECT id::text FROM actualites WHERE tenant_id = $1 AND COALESCE(date, '0001-01-01') < $2::date` },
  { categorie: 'reservations_vehicules', libelle: 'Réservations du véhicule', table: 'reservations_vehicules', temp: '_cl_reservations', cle: 'id',
    selection: `SELECT id::text FROM reservations_vehicules WHERE tenant_id = $1
                  AND COALESCE(date_fin, date_debut, created_at::date, '0001-01-01') < $2::date` },
];

/** Ordre de création des tables temporaires (parents d'abord). */
const ORDRE_SELECTION = [...PARENTS, ...ENFANTS, ...AUTONOMES];
/** Ordre de suppression (enfants d'abord). */
const ORDRE_SUPPRESSION = [...ENFANTS, ...AUTONOMES, ...[...PARENTS].reverse()];

export const CATEGORIES: ReadonlyArray<Pick<Categorie, 'categorie' | 'libelle'>> =
  ORDRE_SELECTION.map(({ categorie, libelle }) => ({ categorie, libelle }));

export type Comptes = Record<string, number>;

/**
 * Fige, dans des tables temporaires à une colonne « id » (texte), les
 * identifiants retenus pour chaque catégorie. Les sélections n'utilisent pas
 * toutes le tenant et la limite : la requête englobante les référence
 * toujours, pour que PostgreSQL accepte les deux paramètres.
 */
async function figerSelections(client: Pick<PoolClient, 'query'>, tenantId: string, a: AnneeScolaire): Promise<Comptes> {
  const comptes: Comptes = {};
  for (const c of ORDRE_SELECTION) {
    await client.query(`DROP TABLE IF EXISTS ${c.temp}`);
    await client.query(
      `CREATE TEMP TABLE ${c.temp} ON COMMIT DROP AS
         SELECT (s.id)::text AS id FROM (${c.selection}) AS s(id)
          WHERE $1::varchar IS NOT NULL AND $2::date IS NOT NULL`,
      [tenantId, a.limite]);
    const { rows } = await client.query(`SELECT count(*)::int AS n FROM ${c.temp}`);
    comptes[c.categorie] = rows[0].n;
  }
  return comptes;
}

/** Ce que la clôture archiverait et viderait (lecture seule, rien n'est modifié). */
export async function apercuCloture(tenantId: string, annee: string): Promise<Comptes> {
  const a = lireAnnee(annee);
  if (!a) throw new Error(`Année scolaire invalide : ${annee}`);
  const client = await pool.connect();
  try {
    // Mêmes sélections que la clôture, dans une transaction annulée ensuite :
    // seules des tables temporaires sont créées, rien n'est modifié.
    await client.query('BEGIN');
    const comptes = await figerSelections(client, tenantId, a);
    await client.query('ROLLBACK');
    return comptes;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

export async function anneesCloturees(tenantId: string): Promise<string[]> {
  const { rows } = await pool.query<{ annee: string }>(
    `SELECT annee FROM annees_scolaires_clotures WHERE tenant_id = $1 ORDER BY annee`, [tenantId]);
  return rows.map(r => r.annee);
}

export interface Auteur { id: string; nom: string; username?: string }

export class ClotureRefuseeError extends Error {}

/**
 * Clôture l'année : `sauvegarder` est appelé AVANT toute modification (s'il
 * échoue, rien n'est fait), puis archivage et suppression en une transaction.
 * Renvoie le nombre d'éléments archivés par catégorie.
 */
export async function cloturerAnnee(params: {
  tenantId: string;
  annee: string;
  auteur: Auteur;
  sauvegarder: () => Promise<string>;
}): Promise<{ comptes: Comptes; sauvegarde: string }> {
  const a = lireAnnee(params.annee);
  if (!a) throw new ClotureRefuseeError(`Année scolaire invalide : ${params.annee}`);
  const deja = await pool.query(
    `SELECT 1 FROM annees_scolaires_clotures WHERE tenant_id = $1 AND annee = $2`, [params.tenantId, a.annee]);
  if (deja.rowCount) throw new ClotureRefuseeError(`L'année ${a.annee} est déjà clôturée.`);

  const sauvegarde = await params.sauvegarder();

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Une seule clôture à la fois par structure (verrou levé à la fin de la transaction).
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('cloture-annee:' || $1))`, [params.tenantId]);
    const encore = await client.query(
      `SELECT 1 FROM annees_scolaires_clotures WHERE tenant_id = $1 AND annee = $2`, [params.tenantId, a.annee]);
    if (encore.rowCount) throw new ClotureRefuseeError(`L'année ${a.annee} est déjà clôturée.`);

    const comptes = await figerSelections(client, params.tenantId, a);

    await client.query(
      `INSERT INTO annees_scolaires_clotures (tenant_id, annee, debut, fin, cloturee_par, cloturee_par_nom, sauvegarde, comptes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [params.tenantId, a.annee, a.debut, a.fin, params.auteur.id, params.auteur.nom, sauvegarde, JSON.stringify(comptes)]);

    for (const c of ORDRE_SELECTION) {
      await client.query(
        `INSERT INTO archives_annee (tenant_id, annee, categorie, id_origine, donnees)
         SELECT $1, $2, $3, (${c.cle})::text, to_jsonb(t) FROM ${c.table} t
          WHERE (${c.cle})::text IN (SELECT id FROM ${c.temp})`,
        [params.tenantId, a.annee, c.categorie]);
    }
    for (const c of ORDRE_SUPPRESSION) {
      await client.query(`DELETE FROM ${c.table} WHERE (${c.cle})::text IN (SELECT id FROM ${c.temp})`);
    }

    // L'année est clôturée : ses rappels n'ont plus lieu d'être.
    await client.query(`DELETE FROM notifications WHERE tenant_id = $1 AND type = $2`, [params.tenantId, TYPE_RAPPEL]);

    await ecrireAuditDansTransaction(client, {
      action: 'CLOTURE_ANNEE_SCOLAIRE', tableName: 'annees_scolaires_clotures', recordId: a.annee,
      animateurId: params.auteur.id, animateurUsername: params.auteur.username, tenant_id: params.tenantId,
      details: { comptes, sauvegarde },
    });
    await client.query('COMMIT');
    return { comptes, sauvegarde };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

/**
 * Supprime les archives dont la durée de conservation est écoulée (5 ans
 * après la fin de l'année). Renvoie les années supprimées.
 */
export async function purgerArchivesExpirees(tenantId: string, aujourdhui: string): Promise<string[]> {
  const { rows } = await pool.query<{ annee: string }>(
    `SELECT annee FROM annees_scolaires_clotures WHERE tenant_id = $1`, [tenantId]);
  const expirees = rows.map(r => r.annee).filter(an => {
    const a = lireAnnee(an);
    return a !== null && finConservation(a) < aujourdhui;
  });
  for (const annee of expirees) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM annees_scolaires_clotures WHERE tenant_id = $1 AND annee = $2`, [tenantId, annee]);
      await ecrireAuditDansTransaction(client, {
        action: 'PURGE_ARCHIVE_ANNEE', tableName: 'annees_scolaires_clotures', recordId: annee, tenant_id: tenantId,
        details: { motif: 'durée de conservation écoulée (registre RGPD)' },
      });
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }
  return expirees;
}

/** Y a-t-il quelque chose à archiver pour cette année ? (rappel du tableau de bord) */
export async function aDesDonneesAArchiver(tenantId: string, annee: string): Promise<boolean> {
  const comptes = await apercuCloture(tenantId, annee);
  return Object.values(comptes).some(n => n > 0);
}

export const TYPE_RAPPEL = 'cloture-annee';

/**
 * Rappels de clôture : des notifications PONCTUELLES (pas d'affichage
 * permanent), aux dates de datesRappel() — 15 et 25 août, 1er et 15
 * septembre, puis le 1er du mois — tant que l'année n'est pas clôturée et
 * qu'il y a des données à archiver. Appelée à l'ouverture du tableau de bord.
 *
 * Une notification par date : identifiant déterministe, donc jamais de
 * doublon, et une notification marquée « Traité » ne revient pas avant la
 * date suivante. La précédente est remplacée par la nouvelle. Destinée aux
 * administrateurs (cible « admins » : les animateurs ne la voient pas) ; le
 * panneau ne l'affiche qu'au compte qui gère les droits.
 */
export async function assurerRappelCloture(tenantId: string, jour: string): Promise<void> {
  const a = anneeACloturer(jour);
  const cloturee = await pool.query(
    `SELECT 1 FROM annees_scolaires_clotures WHERE tenant_id = $1 AND annee = $2`, [tenantId, a.annee]);
  const etape = etapeRappel(jour, a);
  if (cloturee.rowCount || !cloturePossible(jour, a) || !etape || !(await aDesDonneesAArchiver(tenantId, a.annee))) {
    await pool.query(`DELETE FROM notifications WHERE tenant_id = $1 AND type = $2`, [tenantId, TYPE_RAPPEL]);
    return;
  }
  const id = `cloture-annee-${tenantId}-${a.annee}-${etape}`;
  await pool.query(`DELETE FROM notifications WHERE tenant_id = $1 AND type = $2 AND id <> $3`, [tenantId, TYPE_RAPPEL, id]);
  const enRetard = jour >= a.limite;
  await pool.query(
    `INSERT INTO notifications (id, type, titre, message, cible, urgent, envoye_par, envoye_at, tenant_id)
     VALUES ($1, $2, $3, $4, 'admins', $5, 'Pôle Jeunesse', now(), $6)
     ON CONFLICT (id) DO NOTHING`,
    [id, TYPE_RAPPEL, `Clôturer l'année scolaire ${a.annee}`,
     enRetard
       ? `La rentrée a commencé et l'année ${a.annee} n'est pas encore clôturée : archivage puis remise à zéro des jeunes, inscriptions, sorties et activités. Exporter le bilan CAF avant.`
       : `À faire au 1er septembre : archivage de l'année ${a.annee} puis remise à zéro des jeunes, inscriptions, sorties et activités. Exporter le bilan CAF avant.`,
     enRetard, tenantId]);
}
