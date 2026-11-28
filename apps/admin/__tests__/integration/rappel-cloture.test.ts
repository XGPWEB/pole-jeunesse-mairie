import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import pool from '@/lib/db';
import { assurerRappelCloture, cloturerAnnee, TYPE_RAPPEL } from '@/lib/cloture-annee';
import { resetDb, seedTenant } from './helpers';

/** Rappels de clôture : ponctuels, sans doublon, jamais affichés en permanence. */
const rappels = async () => (await pool.query(
  `SELECT id, dismissed_par AS "dismissedPar", cible FROM notifications WHERE tenant_id = 'nogent' AND type = $1 ORDER BY id`, [TYPE_RAPPEL])).rows;

describe('rappels de clôture de l\'année scolaire', () => {
  beforeEach(async () => {
    await resetDb();
    await seedTenant('nogent');
    await pool.query(`INSERT INTO jeunes (id, nom, prenom, tenant_id, created_at) VALUES ('J1', 'A', 'B', 'nogent', '2026-03-01')`);
  });
  afterAll(async () => { await pool.end(); });

  it('rien avant le 15 août', async () => {
    await assurerRappelCloture('nogent', '2026-08-14');
    expect(await rappels()).toEqual([]);
  });

  it('une seule notification par date de rappel, réservée aux administrateurs', async () => {
    await assurerRappelCloture('nogent', '2026-08-15');
    await assurerRappelCloture('nogent', '2026-08-20');
    const r = await rappels();
    expect(r.map(x => x.id)).toEqual(['cloture-annee-nogent-2025-2026-2026-08-15']);
    expect(r[0].cible).toBe('admins');
  });

  it('« Traité » : ne revient pas avant la date suivante, qui la remplace', async () => {
    await assurerRappelCloture('nogent', '2026-08-15');
    await pool.query(`UPDATE notifications SET dismissed_par = ARRAY['admin-1'] WHERE type = $1`, [TYPE_RAPPEL]);
    await assurerRappelCloture('nogent', '2026-08-24');
    expect((await rappels())[0].dismissedPar).toEqual(['admin-1']);
    await assurerRappelCloture('nogent', '2026-08-25');
    const r = await rappels();
    expect(r.map(x => x.id)).toEqual(['cloture-annee-nogent-2025-2026-2026-08-25']);
    expect(r[0].dismissedPar ?? []).toEqual([]);
  });

  it('fin novembre, en retard : le rappel du 1er novembre', async () => {
    await assurerRappelCloture('nogent', '2026-11-28');
    expect((await rappels()).map(x => x.id)).toEqual(['cloture-annee-nogent-2025-2026-2026-11-01']);
  });

  it('année clôturée : plus aucun rappel', async () => {
    await assurerRappelCloture('nogent', '2026-08-25');
    await cloturerAnnee({ tenantId: 'nogent', annee: '2025-2026', auteur: { id: 'a', nom: 'A' }, sauvegarder: async () => 'x.dump' });
    expect(await rappels()).toEqual([]);
    await assurerRappelCloture('nogent', '2026-09-01');
    expect(await rappels()).toEqual([]);
  });

  it('rien à archiver (installation récente) : pas de rappel', async () => {
    await pool.query(`DELETE FROM jeunes`);
    await assurerRappelCloture('nogent', '2026-08-25');
    expect(await rappels()).toEqual([]);
  });

  it('les animateurs ne voient pas le rappel', async () => {
    await assurerRappelCloture('nogent', '2026-08-25');
    const visibles = await pool.query(
      `SELECT id FROM notifications WHERE tenant_id = 'nogent' AND (cible = 'Tous' OR cible = 'Collégiens' OR dest_animateur_id = 'anim-1')`);
    expect(visibles.rowCount).toBe(0);
  });
});
