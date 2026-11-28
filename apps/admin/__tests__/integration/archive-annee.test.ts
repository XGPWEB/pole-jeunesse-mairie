import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { NextRequest } from 'next/server';

import pool from '@/lib/db';
import { signJWT } from '@/lib/auth';
import { cloturerAnnee } from '@/lib/cloture-annee';
import { clotureArchivee, lireCategorie, jeuneArchive, pieceArchivee, syntheseArchive } from '@/lib/archive-annee';
import { GET as piece } from '@/app/api/archives/piece/route';
import { resetDb, seedTenant, seedAnimateur } from './helpers';

/** Consultation de l'archive d'une année clôturée : lecture seule, cloisonnée, tracée. */
const PDF = `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n').toString('base64')}`;
const q = (sql: string, p: unknown[] = []) => pool.query(sql, p);

async function semerEtCloturer() {
  await seedTenant('nogent');
  await seedTenant('autre');
  await q(`INSERT INTO jeunes (id, nom, prenom, tenant_id, created_at, allergies, fiche_sante, fiche_sante_nom) VALUES
    ('J1', 'Martin', 'Alice', 'nogent', '2026-03-01', 'arachide', $1, 'sante-alice.pdf'),
    ('J2', 'Durand', 'Bilal', 'nogent', '2026-03-02', NULL, NULL, NULL)`, [PDF]);
  await q(`INSERT INTO jeunes_contacts (jeune_id, nom, lien, telephone) VALUES ('J1', 'Mme Martin', 'Mère', '0600000000')`);
  await q(`INSERT INTO activites (id, titre, date, tenant_id) VALUES ('A1', 'Atelier BD', '2026-06-10', 'nogent')`);
  await q(`INSERT INTO inscriptions (id, jeune_id, activite_id, activite_titre, tenant_id) VALUES ('I1', 'J1', 'A1', 'Atelier BD', 'nogent')`);
  await q(`INSERT INTO presences (jeune_id, activite_id, date, statut, tenant_id) VALUES ('J1', 'A1', '2026-06-10', 'present', 'nogent')`);
  await q(`INSERT INTO sorties (id, titre, date, lieu_destination, tenant_id, bon_commande, bon_commande_nom) VALUES
    ('S1', 'Parc Astérix', '2026-07-01', 'Plailly', 'nogent', $1, 'bon.pdf')`, [PDF]);
  await q(`INSERT INTO sorties_participants (sortie_id, jeune_id) VALUES ('S1', 'J1')`);
  await cloturerAnnee({ tenantId: 'nogent', annee: '2025-2026', auteur: { id: 'a', nom: 'Chef' }, sauvegarder: async () => 'x.dump' });
}

const requete = (url: string, jeton: string) =>
  new NextRequest(url, { headers: { cookie: `pj_token=${jeton}` } });

describe('consultation de l\'archive', () => {
  beforeEach(async () => {
    await resetDb();
    await semerEtCloturer();
  });
  afterAll(async () => { await pool.end(); });

  it('seules les années réellement archivées de la structure sont consultables', async () => {
    expect(await clotureArchivee('nogent', '2025-2026')).toMatchObject({ annee: '2025-2026', clotureeParNom: 'Chef' });
    expect(await clotureArchivee('nogent', '2024-2025')).toBeNull();
    expect(await clotureArchivee('autre', '2025-2026')).toBeNull();
    expect(await clotureArchivee('nogent', "2025-2026' OR '1'='1")).toBeNull();
  });

  it('liste les jeunes triés, sans les pièces jointes, et les recherche', async () => {
    const { elements, total } = await lireCategorie('nogent', '2025-2026', 'jeunes');
    expect(total).toBe(2);
    expect(elements.map(j => j.nom)).toEqual(['Durand', 'Martin']);
    const alice = elements.find(j => j.id === 'J1')!;
    expect(alice.fiche_sante).toBeUndefined();
    expect(alice.a_fiche_sante).toBe(true);
    // « prénom nom » comme « nom prénom »
    expect((await lireCategorie('nogent', '2025-2026', 'jeunes', { recherche: 'alice mar' })).elements.map(j => j.id)).toEqual(['J1']);
    expect((await lireCategorie('nogent', '2025-2026', 'jeunes', { recherche: 'martin alice' })).elements.map(j => j.id)).toEqual(['J1']);
    expect((await lireCategorie('nogent', '2025-2026', 'jeunes', { recherche: 'mart' })).elements.map(j => j.id)).toEqual(['J1']);
    expect((await lireCategorie('nogent', '2025-2026', 'jeunes', { recherche: '%' })).total).toBe(0);
    expect((await lireCategorie('autre', '2025-2026', 'jeunes')).total).toBe(0);
  });

  it('fiche d\'un jeune archivé : santé, contacts, inscriptions, présences, sorties', async () => {
    const f = (await jeuneArchive('nogent', '2025-2026', 'J1'))!;
    expect(f.jeune).toMatchObject({ nom: 'Martin', allergies: 'arachide', a_fiche_sante: true });
    expect(f.jeune.fiche_sante).toBeUndefined();
    expect(f.contacts).toMatchObject([{ nom: 'Mme Martin', lien: 'Mère' }]);
    expect(f.inscriptions).toMatchObject([{ activite_titre: 'Atelier BD' }]);
    expect(f.presences).toMatchObject([{ statut: 'present', activite_titre: 'Atelier BD' }]);
    expect(f.sorties).toMatchObject([{ titre: 'Parc Astérix', destination: 'Plailly' }]);
    expect(await jeuneArchive('autre', '2025-2026', 'J1')).toBeNull();
    expect(await jeuneArchive('nogent', '2025-2026', 'inconnu')).toBeNull();
  });

  it('pièces : seulement les champs prévus, dans la bonne catégorie et la bonne structure', async () => {
    expect((await pieceArchivee('nogent', '2025-2026', 'jeunes', 'J1', 'fiche_sante'))?.nom).toBe('sante-alice.pdf');
    expect(await pieceArchivee('nogent', '2025-2026', 'sorties', 'S1', 'bon_commande')).not.toBeNull();
    expect(await pieceArchivee('nogent', '2025-2026', 'jeunes', 'J1', 'nom')).toBeNull();
    expect(await pieceArchivee('nogent', '2025-2026', 'jeunes', 'J1', 'bon_commande')).toBeNull();
    expect(await pieceArchivee('nogent', '2025-2026', 'jeunes', 'J2', 'fiche_sante')).toBeNull();
    expect(await pieceArchivee('autre', '2025-2026', 'jeunes', 'J1', 'fiche_sante')).toBeNull();
  });

  it('synthèse de l\'année', async () => {
    expect(await syntheseArchive('nogent', '2025-2026')).toMatchObject({ presencesPresent: 1, jeunesParEspace: [{ espaceId: null, nombre: 2 }] });
  });

  it('téléchargement d\'une pièce : réservé au compte qui gère les droits, tracé', async () => {
    const url = 'http://localhost/api/archives/piece?annee=2025-2026&categorie=jeunes&id=J1&champ=fiche_sante';
    const gerant = await seedAnimateur({ role: 'admin' });
    await q(`UPDATE animateurs SET gere_droits = true WHERE id = $1`, [gerant.id]);
    const admin = await seedAnimateur({ role: 'admin' });
    const anim = await seedAnimateur({ role: 'animateur' });

    expect((await piece(new NextRequest(url))).status).toBe(401);
    expect((await piece(requete(url, await signJWT(anim)))).status).toBe(403);
    expect((await piece(requete(url, await signJWT(admin)))).status).toBe(403);

    const ok = await piece(requete(url, await signJWT({ ...gerant, gereDroits: true })));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('application/pdf');
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
    expect(Buffer.from(await ok.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
    const traces = await q(`SELECT details FROM audit_log WHERE action = 'CONSULTATION_ARCHIVE' AND animateur_id = $1`, [gerant.id]);
    expect(traces.rows[0].details).toMatchObject({ piece: 'fiche_sante', categorie: 'jeunes', id: 'J1' });
    // Même consultation répétée aussitôt : une seule trace.
    await piece(requete(url, await signJWT({ ...gerant, gereDroits: true })));
    expect((await q(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'CONSULTATION_ARCHIVE' AND animateur_id = $1`, [gerant.id])).rows[0].n).toBe(1);

    const autreStructure = await seedAnimateur({ role: 'admin', tenantId: 'autre' });
    await q(`UPDATE animateurs SET gere_droits = true WHERE id = $1`, [autreStructure.id]);
    expect((await piece(requete(url, await signJWT({ ...autreStructure, gereDroits: true })))).status).toBe(404);
    const champInterdit = url.replace('champ=fiche_sante', 'champ=nom');
    expect((await piece(requete(champInterdit, await signJWT({ ...gerant, gereDroits: true })))).status).toBe(404);
  });
});
