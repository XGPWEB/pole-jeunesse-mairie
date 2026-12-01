import { describe, it, expect } from 'vitest';
import { validerProposition, validerReunion } from '@/lib/reunions-regles';

const base = { titre: 'Réunion d’équipe', date: '2026-12-08', heureDebut: '09:30', heureFin: '11:00' };

describe('validerReunion', () => {
  it('accepte une réunion minimale et nettoie les champs', () => {
    const r = validerReunion({ ...base, titre: '  Réunion  ', lieu: undefined });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.valeur).toMatchObject({ id: null, titre: 'Réunion', lieu: '', points: [], decisions: [] });
    }
  });

  it.each([
    [{ ...base, titre: '' }, /titre/],
    [{ ...base, date: '2026-02-30' }, /date/],
    [{ ...base, heureDebut: '25:00' }, /début/],
    [{ ...base, heureFin: '09:00' }, /fin/],
    [{ ...base, points: [{ titre: '' }] }, /Point 1/],
    [{ ...base, points: [{ titre: 'A', dureeMinutes: 0 }] }, /durée/],
    [{ ...base, points: [{ titre: 'A', id: 'reu-1' }] }, /identifiant/],
    [{ ...base, decisions: [{ texte: 'X', pointIndex: 0 }] }, /point/],
    [{ ...base, decisions: [{ texte: 'X', statut: 'abandonne' }] }, /suivi/],
    [{ ...base, decisions: [{ texte: 'X', echeance: 'demain' }] }, /échéance/],
    [{ ...base, points: Array.from({ length: 51 }, () => ({ titre: 'A' })) }, /50 points/],
  ])('refuse %#', (corps, attendu) => {
    const r = validerReunion(corps);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.erreur).toMatch(attendu);
  });

  it('relie une décision à un point par son rang', () => {
    const r = validerReunion({
      ...base,
      points: [{ titre: 'Planning des vacances', dureeMinutes: '20' }, { titre: 'Budget' }],
      decisions: [{ texte: 'Valider le planning', pointIndex: 0, echeance: '2026-12-15', statut: 'en_cours' }, { texte: 'Générale' }],
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.valeur.points[0].dureeMinutes).toBe(20);
      expect(r.valeur.decisions).toMatchObject([
        { pointIndex: 0, echeance: '2026-12-15', statut: 'en_cours' },
        { pointIndex: null, echeance: null, statut: 'a_faire' },
      ]);
    }
  });
});

describe('validerProposition', () => {
  it('exige un intitulé', () => {
    expect(validerProposition({ titre: '   ' }).ok).toBe(false);
    expect(validerProposition(null).ok).toBe(false);
  });
  it('accepte une proposition sans réunion précise', () => {
    expect(validerProposition({ titre: 'Sortie ski', details: 'Février' })).toEqual({
      ok: true, valeur: { titre: 'Sortie ski', details: 'Février', reunionId: null },
    });
  });
});
