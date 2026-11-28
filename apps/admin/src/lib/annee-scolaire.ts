/**
 * Année scolaire du Pôle Jeunesse : du 1er septembre au 31 août.
 * Fonctions pures (dates au format AAAA-MM-JJ), sans accès à la base.
 */

export interface AnneeScolaire {
  /** « 2025-2026 » */
  annee: string;
  /** Premier jour, « 2025-09-01 » */
  debut: string;
  /** Dernier jour, « 2026-08-31 » */
  fin: string;
  /**
   * Premier jour de l'année suivante (« 2026-09-01 ») : à la clôture, ce qui
   * est daté AVANT ce jour est archivé ; ce qui est daté à partir de ce jour
   * (rentrée déjà préparée) reste en place.
   */
  limite: string;
}

/** Jour à partir duquel le rappel de clôture s'affiche (15 août). */
export const RAPPEL_MOIS = 8;
export const RAPPEL_JOUR = 15;
/** Durée de conservation des archives après la fin de l'année (registre RGPD : 3 + 2 ans). */
export const CONSERVATION_ANS = 5;

const FORMAT_ANNEE = /^(\d{4})-(\d{4})$/;

export function anneeDepuisDebut(anneeCivileDebut: number): AnneeScolaire {
  const y = anneeCivileDebut;
  return {
    annee: `${y}-${y + 1}`,
    debut: `${y}-09-01`,
    fin: `${y + 1}-08-31`,
    limite: `${y + 1}-09-01`,
  };
}

/** Lit « 2025-2026 » ; null si le format ou la suite des deux années est faux. */
export function lireAnnee(annee: string): AnneeScolaire | null {
  const m = FORMAT_ANNEE.exec(annee);
  if (!m) return null;
  const a = Number(m[1]);
  if (Number(m[2]) !== a + 1) return null;
  return anneeDepuisDebut(a);
}

function decouper(jour: string): [number, number, number] {
  const [y, m, d] = jour.split('-').map(Number);
  return [y, m, d];
}

/** Année scolaire qui contient ce jour. */
export function anneeScolaireDe(jour: string): AnneeScolaire {
  const [y, m] = decouper(jour);
  return anneeDepuisDebut(m >= 9 ? y : y - 1);
}

function avantRappel(m: number, d: number): boolean {
  return m < RAPPEL_MOIS || (m === RAPPEL_MOIS && d < RAPPEL_JOUR);
}

/**
 * Année scolaire à clôturer à cette date : celle dont le 31 août de fin est le
 * plus récent, à compter du 15 août qui le précède. Exemples : 20/08/2026 →
 * 2025-2026 ; 10/09/2026 (clôture en retard) → 2025-2026 ; 01/03/2027 →
 * 2025-2026 tant qu'elle n'est pas faite ; 01/06/2026 → 2024-2025.
 */
export function anneeACloturer(jour: string): AnneeScolaire {
  const [y, m, d] = decouper(jour);
  const anneeFin = avantRappel(m, d) ? y - 1 : y;
  return anneeDepuisDebut(anneeFin - 1);
}

/**
 * Rappel de clôture : l'année à clôturer, si elle ne l'est pas encore. Le
 * tableau de bord ne l'affiche que s'il y a des données à archiver (une
 * installation récente ne réclame pas la clôture d'une année vide).
 */
export function rappelCloture(jour: string, anneesCloturees: string[]): AnneeScolaire | null {
  const candidate = anneeACloturer(jour);
  return anneesCloturees.includes(candidate.annee) ? null : candidate;
}

/**
 * Dates des rappels de clôture d'une année (notifications ponctuelles, pas
 * d'affichage permanent) : 15 et 25 août, 1er et 15 septembre, puis le 1er
 * de chaque mois jusqu'en juillet suivant (au 15 août suivant, c'est l'année
 * d'après qui devient à clôturer).
 */
export function datesRappel(a: AnneeScolaire): string[] {
  const [yFin] = decouper(a.fin);
  const dates = [`${yFin}-08-15`, `${yFin}-08-25`, `${yFin}-09-01`, `${yFin}-09-15`];
  for (let m = 10; m <= 12; m++) dates.push(`${yFin}-${String(m).padStart(2, '0')}-01`);
  for (let m = 1; m <= 7; m++) dates.push(`${yFin + 1}-${String(m).padStart(2, '0')}-01`);
  return dates;
}

/** Dernière date de rappel atteinte à ce jour (null avant le 15 août). */
export function etapeRappel(jour: string, a: AnneeScolaire): string | null {
  const passees = datesRappel(a).filter(d => d <= jour);
  return passees.length ? passees[passees.length - 1] : null;
}

/** La clôture est-elle faite après le 1er septembre (rentrée entamée) ? */
export function clotureEnRetard(jour: string, a: AnneeScolaire): boolean {
  return jour >= a.limite;
}

/** Une année peut-elle être clôturée ce jour-là ? (pas avant le 15 août de sa fin) */
export function cloturePossible(jour: string, a: AnneeScolaire): boolean {
  const [yFin] = decouper(a.fin);
  const ouverture = `${yFin}-${String(RAPPEL_MOIS).padStart(2, '0')}-${String(RAPPEL_JOUR).padStart(2, '0')}`;
  return jour >= ouverture;
}

/** Date à partir de laquelle l'archive d'une année est supprimée. */
export function finConservation(a: AnneeScolaire): string {
  const [yFin, m, d] = decouper(a.fin);
  return `${yFin + CONSERVATION_ANS}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
