import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const cookieCourant = vi.hoisted(() => ({ valeur: '' }));
const jour = vi.hoisted(() => ({ valeur: '2026-08-20' }));
vi.mock('next/headers', () => ({ cookies: () => ({ get: () => ({ value: cookieCourant.valeur }) }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/sauvegarde-base', () => ({ sauvegarderBase: vi.fn(async () => '/opt/backups/pj-db/avant-cloture-test.dump') }));
vi.mock('@/lib/dates', async (orig) => ({ ...(await orig<typeof import('@/lib/dates')>()), todayLocal: () => jour.valeur }));

import pool from '@/lib/db';
import { signJWT, type JWTPayload } from '@/lib/auth';
import { cloturerAnneeAction } from '@/app/(admin)/admin/annees-scolaires/actions';
import { resetDb } from './helpers';
import { seedCompte, MOT_DE_PASSE } from './securite-helpers';

/** L'action de clôture : qui peut, avec quelles confirmations, et quand. */
async function connecter(compte: JWTPayload, gereDroits: boolean) {
  await pool.query(`UPDATE animateurs SET gere_droits = $2 WHERE id = $1`, [compte.id, gereDroits]);
  cookieCourant.valeur = await signJWT({ ...compte, gereDroits });
}
const jeunes = async () => Number((await pool.query(`SELECT count(*) AS n FROM jeunes`)).rows[0].n);

describe('action « Clôturer l\'année »', () => {
  let admin: JWTPayload;

  beforeEach(async () => {
    await resetDb();
    jour.valeur = '2026-08-20';
    admin = await seedCompte({ role: 'admin' });
    await pool.query(`INSERT INTO jeunes (id, nom, prenom, tenant_id, created_at) VALUES ('J1', 'A', 'B', $1, '2026-03-01')`, [admin.tenant_id]);
  });

  afterAll(async () => { await pool.end(); });

  const bon = () => ({ annee: '2025-2026', confirmation: '2025-2026', motDePasse: MOT_DE_PASSE });

  it('réussit pour le compte qui gère les droits, avec année retapée et mot de passe', async () => {
    await connecter(admin, true);
    const r = await cloturerAnneeAction(bon());
    expect(r).toMatchObject({ success: true, annee: '2025-2026', sauvegarde: '/opt/backups/pj-db/avant-cloture-test.dump' });
    expect(await jeunes()).toBe(0);
  });

  it('refuse un administrateur qui ne gère pas les droits, et un animateur', async () => {
    await connecter(admin, false);
    expect(await cloturerAnneeAction(bon())).toMatchObject({ success: false });
    const anim = await seedCompte({ role: 'animateur' });
    cookieCourant.valeur = await signJWT(anim);
    expect(await cloturerAnneeAction(bon())).toMatchObject({ success: false });
    expect(await jeunes()).toBe(1);
  });

  it('refuse sans session', async () => {
    cookieCourant.valeur = '';
    expect(await cloturerAnneeAction(bon())).toMatchObject({ success: false });
    expect(await jeunes()).toBe(1);
  });

  it('refuse un mauvais mot de passe, une confirmation fausse, une autre année', async () => {
    await connecter(admin, true);
    expect(await cloturerAnneeAction({ ...bon(), motDePasse: 'faux' })).toMatchObject({ success: false, error: 'Mot de passe incorrect.' });
    expect(await cloturerAnneeAction({ ...bon(), confirmation: '2025' })).toMatchObject({ success: false });
    expect(await cloturerAnneeAction({ ...bon(), annee: '2024-2025', confirmation: '2024-2025' })).toMatchObject({ success: false });
    expect(await jeunes()).toBe(1);
  });

  it('refuse avant le 15 août', async () => {
    jour.valeur = '2026-08-14';
    await connecter(admin, true);
    // Le 14 août, l'année proposée est encore 2024-2025, et 2025-2026 n'est pas ouverte.
    expect(await cloturerAnneeAction(bon())).toMatchObject({ success: false });
    expect(await jeunes()).toBe(1);
  });
});
