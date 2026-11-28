import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { mkdtemp, stat } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';

import pool from '@/lib/db';
import { apercuCloture, cloturerAnnee, purgerArchivesExpirees, anneesCloturees, ClotureRefuseeError } from '@/lib/cloture-annee';
import { sauvegarderBase } from '@/lib/sauvegarde-base';
import { resetDb, seedTenant } from './helpers';

/**
 * Clôture de l'année scolaire 2025-2026 (limite : 1er septembre 2026), contre
 * un vrai PostgreSQL. Ce qui est daté avant le 1er septembre est archivé puis
 * vidé ; la rentrée déjà préparée et l'autre structure ne bougent pas.
 */
const q = (sql: string, params: unknown[] = []) => pool.query(sql, params);
const n = async (sql: string, params: unknown[] = []) => Number((await q(sql, params)).rows[0].n);
const AUTEUR = { id: 'admin-1', nom: 'Admin Test', username: 'admin.test' };
const sansSauvegarde = async () => 'test.dump';

async function semer() {
  await seedTenant('nogent');
  await seedTenant('autre');
  // Jeunes : J1 de l'année écoulée (avec fiche santé), J2 inscrit pour la rentrée.
  await q(`INSERT INTO jeunes (id, nom, prenom, tenant_id, created_at, observations) VALUES
    ('J1', 'Ancien', 'Alice', 'nogent', '2026-03-01', 'allergie arachide'),
    ('J2', 'Nouveau', 'Bilal', 'nogent', '2026-09-05', NULL),
    ('JX', 'Autre', 'Structure', 'autre', '2026-03-01', NULL)`);
  await q(`INSERT INTO jeunes_contacts (jeune_id, nom, lien) VALUES ('J1', 'Mère Ancien', 'Mère')`);
  await q(`INSERT INTO activites (id, titre, date, tenant_id) VALUES
    ('A1', 'Atelier juin', '2026-06-10', 'nogent'),
    ('A2', 'Atelier rentrée', '2026-09-15', 'nogent'),
    ('AX', 'Autre structure', '2026-06-10', 'autre')`);
  await q(`INSERT INTO inscriptions (id, jeune_id, activite_id, tenant_id) VALUES
    ('I1', 'J1', 'A1', 'nogent'), ('I2', 'J2', 'A2', 'nogent')`);
  await q(`INSERT INTO presences (jeune_id, activite_id, date, statut, tenant_id) VALUES ('J1', 'A1', '2026-06-10', 'present', 'nogent')`);
  await q(`INSERT INTO pointages (id, jeune_id, date, tenant_id, prenom_manuel) VALUES
    ('P1', 'J1', '2026-06-10', 'nogent', NULL),
    ('P2', NULL, '2026-05-01', 'nogent', 'Visiteur'),
    ('P3', NULL, '2026-09-03', 'nogent', 'Rentrée')`);
  await q(`INSERT INTO sorties (id, titre, date, tenant_id) VALUES
    ('S1', 'Sortie juillet', '2026-07-01', 'nogent'), ('S2', 'Sortie rentrée', '2026-09-20', 'nogent')`);
  await q(`INSERT INTO sorties_participants (sortie_id, jeune_id) VALUES ('S1', 'J1'), ('S2', 'J2')`);
  await q(`INSERT INTO pij_dossiers (id, tenant_id, type, nom, prenom, created_at) VALUES ('D1', 'nogent', 'permis', 'Doss', 'Ier', '2026-01-10')`);
  await q(`INSERT INTO pij_missions (id, tenant_id, dossier_id, date, libelle, heures) VALUES ('M1', 'nogent', 'D1', '2026-02-01', 'Mission', 3)`);
  await q(`INSERT INTO pij_accueils (id, tenant_id, date_visite, nom, prenom) VALUES ('AC1', 'nogent', '2026-02-02', 'Acc', 'Ueil')`);
  await q(`INSERT INTO pij_rdv (id, tenant_id, date, heure, nom, prenom) VALUES
    ('R1', 'nogent', '2026-03-03', '10:00', 'Rdv', 'Ancien'), ('R2', 'nogent', '2026-09-10', '10:00', 'Rdv', 'Rentree')`);
  await q(`INSERT INTO projets (id, titre, tenant_id, created_at) VALUES ('PR1', 'Séjour', 'nogent', '2026-01-15')`);
  await q(`INSERT INTO projets_budget (projet_id, designation, cout) VALUES ('PR1', 'Car', 300)`);
  await q(`INSERT INTO evenements (id, titre, date, tenant_id) VALUES ('E1', 'Fête', '2026-05-20', 'nogent')`);
  await q(`INSERT INTO actualites (id, titre, date, tenant_id) VALUES
    ('N1', 'Ancienne', '2026-04-01', 'nogent'), ('N2', 'Rentrée', '2026-09-02', 'nogent')`);
  await q(`INSERT INTO reservations_vehicules (id, date_debut, date_fin, tenant_id) VALUES ('V1', '2026-06-01', '2026-06-02', 'nogent')`);
}

const ATTENDU = {
  jeunes: 1, activites: 1, sorties: 1, pij_dossiers: 1, projets: 1,
  inscriptions: 1, presences: 1, pointages: 2, sorties_participants: 1, jeunes_contacts: 1,
  pij_missions: 1, projets_budget: 1, pij_rdv: 1, pij_accueils: 1, evenements: 1, actualites: 1,
  reservations_vehicules: 1,
};

describe('clôture de l\'année scolaire', () => {
  beforeEach(async () => {
    await resetDb();
    await semer();
  });

  afterAll(async () => {
    await pool.end();
  });

  it('l\'aperçu compte exactement ce qui sera archivé, sans rien modifier', async () => {
    expect(await apercuCloture('nogent', '2025-2026')).toEqual(ATTENDU);
    expect(await n(`SELECT count(*) AS n FROM jeunes`)).toBe(3);
    expect(await n(`SELECT count(*) AS n FROM archives_annee`)).toBe(0);
  });

  it('archive puis vide l\'année écoulée ; la rentrée et l\'autre structure restent', async () => {
    const { comptes } = await cloturerAnnee({ tenantId: 'nogent', annee: '2025-2026', auteur: AUTEUR, sauvegarder: sansSauvegarde });
    expect(comptes).toEqual(ATTENDU);

    // Restent : la rentrée préparée et l'autre structure.
    expect((await q(`SELECT id FROM jeunes ORDER BY id`)).rows.map(r => r.id)).toEqual(['J2', 'JX']);
    expect((await q(`SELECT id FROM activites ORDER BY id`)).rows.map(r => r.id)).toEqual(['A2', 'AX']);
    expect((await q(`SELECT id FROM inscriptions`)).rows.map(r => r.id)).toEqual(['I2']);
    expect((await q(`SELECT id FROM pointages`)).rows.map(r => r.id)).toEqual(['P3']);
    expect((await q(`SELECT id FROM sorties`)).rows.map(r => r.id)).toEqual(['S2']);
    expect((await q(`SELECT sortie_id, jeune_id FROM sorties_participants`)).rows).toEqual([{ sortie_id: 'S2', jeune_id: 'J2' }]);
    expect((await q(`SELECT id FROM pij_rdv`)).rows.map(r => r.id)).toEqual(['R2']);
    expect((await q(`SELECT id FROM actualites`)).rows.map(r => r.id)).toEqual(['N2']);
    for (const t of ['jeunes_contacts', 'presences', 'pij_dossiers', 'pij_missions', 'pij_accueils', 'projets', 'projets_budget', 'evenements', 'reservations_vehicules']) {
      expect(await n(`SELECT count(*) AS n FROM ${t}`), t).toBe(0);
    }

    // L'archive garde les lignes telles quelles (fiche santé comprise).
    const j1 = (await q(`SELECT donnees FROM archives_annee WHERE annee = '2025-2026' AND categorie = 'jeunes' AND id_origine = 'J1'`)).rows[0].donnees;
    expect(j1).toMatchObject({ nom: 'Ancien', prenom: 'Alice', observations: 'allergie arachide', tenant_id: 'nogent' });
    expect(await n(`SELECT count(*) AS n FROM archives_annee WHERE tenant_id = 'nogent'`))
      .toBe(Object.values(ATTENDU).reduce((s, v) => s + v, 0));
    expect(await n(`SELECT count(*) AS n FROM archives_annee WHERE tenant_id = 'autre'`)).toBe(0);

    // Clôture enregistrée et tracée.
    const cl = (await q(`SELECT cloturee_par, cloturee_par_nom, sauvegarde, comptes FROM annees_scolaires_clotures`)).rows[0];
    expect(cl).toMatchObject({ cloturee_par: 'admin-1', cloturee_par_nom: 'Admin Test', sauvegarde: 'test.dump' });
    expect(cl.comptes).toEqual(ATTENDU);
    expect(await n(`SELECT count(*) AS n FROM audit_log WHERE action = 'CLOTURE_ANNEE_SCOLAIRE' AND record_id = '2025-2026'`)).toBe(1);
    expect(await anneesCloturees('nogent')).toEqual(['2025-2026']);
  });

  it('refuse une deuxième clôture de la même année', async () => {
    await cloturerAnnee({ tenantId: 'nogent', annee: '2025-2026', auteur: AUTEUR, sauvegarder: sansSauvegarde });
    await expect(cloturerAnnee({ tenantId: 'nogent', annee: '2025-2026', auteur: AUTEUR, sauvegarder: sansSauvegarde }))
      .rejects.toBeInstanceOf(ClotureRefuseeError);
  });

  it('refuse une année mal écrite', async () => {
    await expect(cloturerAnnee({ tenantId: 'nogent', annee: "2025-2026'; DROP TABLE jeunes; --", auteur: AUTEUR, sauvegarder: sansSauvegarde }))
      .rejects.toBeInstanceOf(ClotureRefuseeError);
    expect(await n(`SELECT count(*) AS n FROM jeunes`)).toBe(3);
  });

  it('sauvegarde impossible : rien n\'est modifié', async () => {
    await expect(cloturerAnnee({
      tenantId: 'nogent', annee: '2025-2026', auteur: AUTEUR,
      sauvegarder: async () => { throw new Error('disque plein'); },
    })).rejects.toThrow('disque plein');
    expect(await n(`SELECT count(*) AS n FROM jeunes`)).toBe(3);
    expect(await n(`SELECT count(*) AS n FROM annees_scolaires_clotures`)).toBe(0);
  });

  it('échec en cours de route : tout est annulé (rien d\'archivé, rien de supprimé)', async () => {
    await q(`CREATE OR REPLACE FUNCTION _test_bloque() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'panne simulée'; END $$`);
    await q(`CREATE TRIGGER _test_bloque BEFORE DELETE ON jeunes FOR EACH ROW EXECUTE FUNCTION _test_bloque()`);
    try {
      await expect(cloturerAnnee({ tenantId: 'nogent', annee: '2025-2026', auteur: AUTEUR, sauvegarder: sansSauvegarde }))
        .rejects.toThrow('panne simulée');
    } finally {
      await q(`DROP TRIGGER _test_bloque ON jeunes`);
      await q(`DROP FUNCTION _test_bloque()`);
    }
    expect(await n(`SELECT count(*) AS n FROM jeunes`)).toBe(3);
    expect(await n(`SELECT count(*) AS n FROM inscriptions`)).toBe(2);
    expect(await n(`SELECT count(*) AS n FROM archives_annee`)).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM annees_scolaires_clotures`)).toBe(0);
  });

  it('supprime les archives 5 ans après la fin de l\'année, pas avant', async () => {
    await q(`INSERT INTO annees_scolaires_clotures (tenant_id, annee, debut, fin) VALUES
      ('nogent', '2019-2020', '2019-09-01', '2020-08-31'), ('nogent', '2021-2022', '2021-09-01', '2022-08-31')`);
    await q(`INSERT INTO archives_annee (tenant_id, annee, categorie, id_origine, donnees) VALUES
      ('nogent', '2019-2020', 'jeunes', 'old', '{}'), ('nogent', '2021-2022', 'jeunes', 'recent', '{}')`);
    expect(await purgerArchivesExpirees('nogent', '2026-09-01')).toEqual(['2019-2020']);
    expect(await anneesCloturees('nogent')).toEqual(['2021-2022']);
    expect((await q(`SELECT id_origine FROM archives_annee`)).rows.map(r => r.id_origine)).toEqual(['recent']);
    expect(await n(`SELECT count(*) AS n FROM audit_log WHERE action = 'PURGE_ARCHIVE_ANNEE'`)).toBe(1);
  });

  it('sauvegarde réelle de la base avant clôture (pg_dump, fichier protégé)', async () => {
    const dossier = await mkdtemp(path.join(tmpdir(), 'pj-sauvegarde-'));
    const avant = process.env.PJ_BACKUP_DIR;
    process.env.PJ_BACKUP_DIR = dossier;
    try {
      const fichier = await sauvegarderBase('avant-cloture-2025-2026');
      expect(path.dirname(fichier)).toBe(dossier);
      const s = await stat(fichier);
      expect(s.size).toBeGreaterThan(1000);
      expect(s.mode & 0o777).toBe(0o600);
    } finally {
      if (avant === undefined) delete process.env.PJ_BACKUP_DIR; else process.env.PJ_BACKUP_DIR = avant;
    }
  });
});
