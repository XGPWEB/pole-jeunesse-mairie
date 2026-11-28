import { describe, it, expect } from 'vitest';
import {
  anneeScolaireDe, anneeACloturer, rappelCloture, lireAnnee, cloturePossible,
  clotureEnRetard, finConservation, datesRappel, etapeRappel,
} from '@/lib/annee-scolaire';

describe('année scolaire (1er septembre → 31 août)', () => {
  it('rattache un jour à son année', () => {
    expect(anneeScolaireDe('2025-09-01').annee).toBe('2025-2026');
    expect(anneeScolaireDe('2026-08-31').annee).toBe('2025-2026');
    expect(anneeScolaireDe('2026-09-01').annee).toBe('2026-2027');
    expect(anneeScolaireDe('2026-01-15')).toEqual({ annee: '2025-2026', debut: '2025-09-01', fin: '2026-08-31', limite: '2026-09-01' });
  });

  it('année à clôturer : dès le 15 août, et jusqu\'à ce que ce soit fait', () => {
    expect(anneeACloturer('2026-08-14').annee).toBe('2024-2025');
    expect(anneeACloturer('2026-08-15').annee).toBe('2025-2026');
    expect(anneeACloturer('2026-09-10').annee).toBe('2025-2026');
    expect(anneeACloturer('2027-03-01').annee).toBe('2025-2026');
    expect(anneeACloturer('2027-08-15').annee).toBe('2026-2027');
  });

  it('rappel : disparaît une fois l\'année clôturée', () => {
    expect(rappelCloture('2026-08-20', [])?.annee).toBe('2025-2026');
    expect(rappelCloture('2026-08-20', ['2025-2026'])).toBeNull();
    expect(rappelCloture('2026-10-01', ['2024-2025'])?.annee).toBe('2025-2026');
  });

  it('lit une année et refuse les formats faux', () => {
    expect(lireAnnee('2025-2026')?.limite).toBe('2026-09-01');
    expect(lireAnnee('2025-2027')).toBeNull();
    expect(lireAnnee('2025/2026')).toBeNull();
    expect(lireAnnee("2025-2026'; DROP TABLE jeunes")).toBeNull();
  });

  it('clôture possible à partir du 15 août de la fin, en retard à partir du 1er septembre', () => {
    const a = lireAnnee('2025-2026')!;
    expect(cloturePossible('2026-08-14', a)).toBe(false);
    expect(cloturePossible('2026-08-15', a)).toBe(true);
    expect(clotureEnRetard('2026-08-31', a)).toBe(false);
    expect(clotureEnRetard('2026-09-01', a)).toBe(true);
  });

  it('archive conservée 5 ans après la fin de l\'année', () => {
    expect(finConservation(lireAnnee('2025-2026')!)).toBe('2031-08-31');
  });

  it('rappels ponctuels : 15 et 25 août, 1er et 15 septembre, puis le 1er du mois', () => {
    const a = lireAnnee('2025-2026')!;
    expect(datesRappel(a).slice(0, 6)).toEqual(['2026-08-15', '2026-08-25', '2026-09-01', '2026-09-15', '2026-10-01', '2026-11-01']);
    expect(datesRappel(a).at(-1)).toBe('2027-07-01');
    expect(etapeRappel('2026-08-14', a)).toBeNull();
    expect(etapeRappel('2026-08-15', a)).toBe('2026-08-15');
    expect(etapeRappel('2026-08-30', a)).toBe('2026-08-25');
    expect(etapeRappel('2026-11-28', a)).toBe('2026-11-01');
  });
});
