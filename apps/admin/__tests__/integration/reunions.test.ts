import { describe, it, expect, beforeEach, afterAll } from 'vitest';

import pool from '@/lib/db';
import * as reunions from '@/app/api/reunions/route';
import * as propositions from '@/app/api/reunions/propositions/route';
import * as decisions from '@/app/api/reunions/decisions/route';
import { todayLocal } from '@/lib/dates';
import { resetDb, seedAnimateur, cookieFor, jsonRequest } from './helpers';

/**
 * Espace « Réunions » : vrais handlers contre un vrai PostgreSQL.
 * Cycle complet : un animateur propose, l'admin prépare et diffuse l'ordre du
 * jour, rédige le relevé, le diffuse, puis suit les décisions.
 */

const dans = (jours: number) => {
  const d = new Date(`${todayLocal()}T12:00:00`);
  d.setDate(d.getDate() + jours);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

let admin: string;
let anim: string;
let anim2: string;

const appel = async (handler: (r: any) => Promise<Response>, url: string, cookie: string, method = 'GET', body?: unknown) => {
  const res = await handler(jsonRequest(url, { method, cookie, body }));
  return { status: res.status, data: await res.json() };
};

async function creerReunion(corps: Record<string, unknown> = {}) {
  const { status, data } = await appel(reunions.POST, '/api/reunions', admin, 'POST', {
    titre: 'Réunion d’équipe', date: dans(7), heureDebut: '09:30', heureFin: '11:00',
    points: [{ titre: 'Planning des vacances', dureeMinutes: 20 }], ...corps,
  });
  expect(status).toBe(200);
  return data.reunion;
}

beforeEach(async () => {
  await resetDb();
  admin = await cookieFor(await seedAnimateur({ role: 'admin' }));
  anim = await cookieFor(await seedAnimateur({ role: 'animateur' }));
  anim2 = await cookieFor(await seedAnimateur({ role: 'animateur' }));
});
afterAll(async () => { await pool.end(); });

describe('réunions : préparation et diffusion', () => {
  it("un brouillon reste invisible des animateurs jusqu'à sa diffusion, qui les notifie", async () => {
    const r = await creerReunion();
    expect(r.statut).toBe('brouillon');
    expect((await appel(reunions.GET, '/api/reunions', anim)).data.reunions).toHaveLength(0);
    expect((await appel(reunions.GET, `/api/reunions?id=${r.id}`, anim)).status).toBe(404);

    const diff = await appel(reunions.PATCH, '/api/reunions', admin, 'PATCH', { id: r.id, action: 'partager' });
    expect(diff.status).toBe(200);
    expect(diff.data.reunion.statut).toBe('partagee');

    const vue = await appel(reunions.GET, `/api/reunions?id=${r.id}`, anim);
    expect(vue.status).toBe(200);
    expect(vue.data.reunion.points.map((p: any) => p.titre)).toEqual(['Planning des vacances']);

    const { rows } = await pool.query(`SELECT type, cible, sortie_url FROM notifications`);
    expect(rows).toEqual([{ type: 'reunion', cible: 'Tous', sortie_url: `/animateur/reunions/${r.id}` }]);
  });

  it("refuse de diffuser un ordre du jour vide, et les écritures d'un animateur", async () => {
    const r = await creerReunion({ points: [] });
    expect((await appel(reunions.PATCH, '/api/reunions', admin, 'PATCH', { id: r.id, action: 'partager' })).status).toBe(400);
    expect((await appel(reunions.POST, '/api/reunions', anim, 'POST', { titre: 'X', date: dans(1) })).status).toBe(403);
    expect((await appel(reunions.PATCH, '/api/reunions', anim, 'PATCH', { id: r.id, action: 'cloturer' })).status).toBe(403);
    expect((await appel(reunions.DELETE, `/api/reunions?id=${r.id}`, anim, 'DELETE')).status).toBe(403);
  });

  it("l'enregistrement complet garde les identifiants, réordonne et relie les décisions aux points", async () => {
    const r = await creerReunion({ points: [{ titre: 'A' }, { titre: 'B' }] });
    const [a, b] = r.points;
    const maj = await appel(reunions.POST, '/api/reunions', admin, 'POST', {
      id: r.id, titre: r.titre, date: r.date,
      points: [{ id: b.id, titre: 'B', compteRendu: 'On en a parlé' }, { titre: 'C' }],
      decisions: [{ texte: 'Faire B', pointIndex: 0, responsable: 'Léa', echeance: dans(14) }, { texte: 'Pour C', pointIndex: 1 }],
    });
    expect(maj.status).toBe(200);
    const pts = maj.data.reunion.points;
    expect(pts.map((p: any) => p.titre)).toEqual(['B', 'C']);
    expect(pts[0].id).toBe(b.id);
    expect(pts.some((p: any) => p.id === a.id)).toBe(false);
    expect(maj.data.reunion.decisions.map((d: any) => d.pointId)).toEqual([b.id, pts[1].id]);
    expect(maj.data.reunion.decisions[0].echeance).toBe(dans(14));
  });

  it("refuse un point qui appartient à une autre réunion", async () => {
    const r1 = await creerReunion();
    const r2 = await creerReunion();
    const res = await appel(reunions.POST, '/api/reunions', admin, 'POST', {
      id: r2.id, titre: 'R2', date: r2.date, points: [{ id: r1.points[0].id, titre: 'Volé' }],
    });
    expect(res.status).toBe(400);
    const { rows } = await pool.query(`SELECT reunion_id, titre FROM reunion_points WHERE id = $1`, [r1.points[0].id]);
    expect(rows[0]).toEqual({ reunion_id: r1.id, titre: 'Planning des vacances' });
  });

  it('le relevé diffusé, les décisions se suivent ; un animateur ne peut pas les modifier', async () => {
    const r = await creerReunion();
    await appel(reunions.POST, '/api/reunions', admin, 'POST', {
      id: r.id, titre: r.titre, date: r.date, presents: 'Toute l’équipe',
      points: [{ id: r.points[0].id, titre: r.points[0].titre, compteRendu: 'Accord général' }],
      decisions: [{ texte: 'Envoyer le planning aux familles', pointIndex: 0, responsable: 'Sam' }],
    });
    expect((await appel(reunions.PATCH, '/api/reunions', admin, 'PATCH', { id: r.id, action: 'cloturer' })).data.reunion.statut).toBe('cloturee');

    const suivi = await appel(decisions.GET, '/api/reunions/decisions?ouvertes=1', anim);
    expect(suivi.data.decisions).toHaveLength(1);
    const dec = suivi.data.decisions[0];
    expect(dec.reunionId).toBe(r.id);

    expect((await appel(decisions.PATCH, '/api/reunions/decisions', anim, 'PATCH', { id: dec.id, statut: 'fait' })).status).toBe(403);
    expect((await appel(decisions.PATCH, '/api/reunions/decisions', admin, 'PATCH', { id: dec.id, statut: 'fait' })).status).toBe(200);
    expect((await appel(decisions.GET, '/api/reunions/decisions?ouvertes=1', anim)).data.decisions).toHaveLength(0);

    const audit = await pool.query(`SELECT action FROM audit_log WHERE record_id = $1 ORDER BY id`, [r.id]);
    expect(audit.rows.map(x => x.action)).toEqual(['REUNION_CLOTURER']);
  });
});

describe('réunions : idées proposées par les animateurs', () => {
  it("chacun voit ses propositions ; l'admin les voit toutes et en retient une, qui devient un point", async () => {
    const r = await creerReunion();
    await appel(reunions.PATCH, '/api/reunions', admin, 'PATCH', { id: r.id, action: 'partager', notifier: false });

    const p1 = await appel(propositions.POST, '/api/reunions/propositions', anim, 'POST', { titre: 'Sortie ski', reunionId: r.id });
    expect(p1.status).toBe(200);
    await appel(propositions.POST, '/api/reunions/propositions', anim2, 'POST', { titre: 'Local du CLAS' });

    expect((await appel(propositions.GET, '/api/reunions/propositions', anim)).data.propositions.map((p: any) => p.titre)).toEqual(['Sortie ski']);
    expect((await appel(propositions.GET, '/api/reunions/propositions', admin)).data.propositions).toHaveLength(2);

    const ret = await appel(propositions.PATCH, '/api/reunions/propositions', admin, 'PATCH', { id: p1.data.id, action: 'retenir', reunionId: r.id });
    expect(ret.status).toBe(200);
    expect(ret.data.point).toMatchObject({ titre: 'Sortie ski', porteur: 'Utilisateur Test', propositionId: p1.data.id, ordre: 1 });

    const mienne = (await appel(propositions.GET, '/api/reunions/propositions', anim)).data.propositions[0];
    expect(mienne).toMatchObject({ statut: 'retenue', reunionId: r.id });
    // Déjà traitée : ni nouveau traitement, ni retrait par l'auteur.
    expect((await appel(propositions.PATCH, '/api/reunions/propositions', admin, 'PATCH', { id: p1.data.id, action: 'ecarter' })).status).toBe(409);
    expect((await appel(propositions.DELETE, `/api/reunions/propositions?id=${p1.data.id}`, anim, 'DELETE')).status).toBe(404);
  });

  it("un point retiré de l'ordre du jour remet l'idée en attente", async () => {
    const r = await creerReunion();
    const p = await appel(propositions.POST, '/api/reunions/propositions', anim, 'POST', { titre: 'Idée' });
    await appel(propositions.PATCH, '/api/reunions/propositions', admin, 'PATCH', { id: p.data.id, action: 'retenir', reunionId: r.id });
    await appel(reunions.POST, '/api/reunions', admin, 'POST', {
      id: r.id, titre: r.titre, date: r.date, points: [{ id: r.points[0].id, titre: r.points[0].titre }],
    });
    const { rows } = await pool.query(`SELECT statut, reunion_id FROM reunion_propositions WHERE id = $1`, [p.data.id]);
    expect(rows[0]).toEqual({ statut: 'proposee', reunion_id: null });
  });

  it("un animateur ne peut viser ni un brouillon ni une réunion passée, et ne retire que ses propres idées", async () => {
    const brouillon = await creerReunion();
    expect((await appel(propositions.POST, '/api/reunions/propositions', anim, 'POST', { titre: 'X', reunionId: brouillon.id })).status).toBe(400);
    const passee = await creerReunion({ date: dans(-3) });
    await appel(reunions.PATCH, '/api/reunions', admin, 'PATCH', { id: passee.id, action: 'partager', notifier: false });
    expect((await appel(propositions.POST, '/api/reunions/propositions', anim, 'POST', { titre: 'X', reunionId: passee.id })).status).toBe(400);

    const p = await appel(propositions.POST, '/api/reunions/propositions', anim, 'POST', { titre: 'À moi' });
    expect((await appel(propositions.DELETE, `/api/reunions/propositions?id=${p.data.id}`, anim2, 'DELETE')).status).toBe(404);
    expect((await appel(propositions.DELETE, `/api/reunions/propositions?id=${p.data.id}`, anim, 'DELETE')).status).toBe(200);
  });

  it("supprimer une réunion remet ses idées retenues en attente", async () => {
    const r = await creerReunion();
    const p = await appel(propositions.POST, '/api/reunions/propositions', anim, 'POST', { titre: 'Idée' });
    await appel(propositions.PATCH, '/api/reunions/propositions', admin, 'PATCH', { id: p.data.id, action: 'retenir', reunionId: r.id });
    expect((await appel(reunions.DELETE, `/api/reunions?id=${r.id}`, admin, 'DELETE')).status).toBe(200);
    const { rows } = await pool.query(`SELECT statut FROM reunion_propositions WHERE id = $1`, [p.data.id]);
    expect(rows[0].statut).toBe('proposee');
  });
});

describe('réunions : isolement entre structures', () => {
  it("une réunion d'une autre structure est introuvable", async () => {
    const r = await creerReunion();
    const autre = await cookieFor(await seedAnimateur({ role: 'admin', tenantId: 'autre' }));
    expect((await appel(reunions.GET, `/api/reunions?id=${r.id}`, autre)).status).toBe(404);
    expect((await appel(reunions.PATCH, '/api/reunions', autre, 'PATCH', { id: r.id, action: 'partager' })).status).toBe(404);
    expect((await appel(reunions.DELETE, `/api/reunions?id=${r.id}`, autre, 'DELETE')).status).toBe(404);
  });
});

describe('réunions : notification des idées et suivi des décisions', () => {
  it("une idée d'animateur prévient l'administration, sans être montrée aux animateurs", async () => {
    await appel(propositions.POST, '/api/reunions/propositions', anim, 'POST', { titre: 'Règle de prise de congés', details: 'Pendant les vacances' });
    const { rows } = await pool.query(`SELECT type, cible, titre, message, sortie_url FROM notifications`);
    expect(rows).toEqual([{
      type: 'idee-reunion', cible: 'admin', titre: '💡 Idée pour une réunion — Règle de prise de congés',
      message: 'Utilisateur Test : « Pendant les vacances »', sortie_url: '/admin/reunions?onglet=idees',
    }]);
    // Une idée proposée par l'admin lui-même ne le notifie pas.
    await appel(propositions.POST, '/api/reunions/propositions', admin, 'POST', { titre: 'Point admin' });
    expect((await pool.query(`SELECT count(*)::int AS n FROM notifications`)).rows[0].n).toBe(1);
  });

  it('modifie une décision champ par champ, sans toucher aux autres', async () => {
    const r = await creerReunion();
    const enr = await appel(reunions.POST, '/api/reunions', admin, 'POST', {
      id: r.id, titre: r.titre, date: r.date, points: [{ id: r.points[0].id, titre: r.points[0].titre }],
      decisions: [{ texte: 'Envoyer le planning', responsable: 'Sam', echeance: dans(10), statut: 'a_faire' }],
    });
    const dec = enr.data.reunion.decisions[0];
    const lire = async () => (await pool.query(`SELECT statut, responsable, echeance::text AS echeance FROM reunion_decisions WHERE id = $1`, [dec.id])).rows[0];

    expect((await appel(decisions.PATCH, '/api/reunions/decisions', admin, 'PATCH', { id: dec.id, responsable: 'Béatrice' })).status).toBe(200);
    expect(await lire()).toEqual({ statut: 'a_faire', responsable: 'Béatrice', echeance: dans(10) });
    expect((await appel(decisions.PATCH, '/api/reunions/decisions', admin, 'PATCH', { id: dec.id, echeance: null, statut: 'en_cours' })).status).toBe(200);
    expect(await lire()).toEqual({ statut: 'en_cours', responsable: 'Béatrice', echeance: null });

    expect((await appel(decisions.PATCH, '/api/reunions/decisions', admin, 'PATCH', { id: dec.id, echeance: '31/12/2026' })).status).toBe(400);
    expect((await appel(decisions.PATCH, '/api/reunions/decisions', admin, 'PATCH', { id: dec.id })).status).toBe(400);
    expect((await appel(decisions.PATCH, '/api/reunions/decisions', anim, 'PATCH', { id: dec.id, responsable: 'X' })).status).toBe(403);
    expect(await lire()).toEqual({ statut: 'en_cours', responsable: 'Béatrice', echeance: null });
  });
});
