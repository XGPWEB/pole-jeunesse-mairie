/**
 * Espace « Réunions » : ordre du jour, relevé de décisions, suivi des
 * décisions et idées de points proposées par les animateurs.
 *
 * Cycle d'une réunion :
 *   brouillon → l'admin prépare l'ordre du jour (invisible des animateurs) ;
 *   partagee  → l'ordre du jour est diffusé ; les animateurs le consultent ;
 *   cloturee  → le relevé de décisions est diffusé ; la réunion rejoint les archives.
 * L'admin peut corriger une réunion à tout moment, et rouvrir une réunion clôturée.
 *
 * Ce module ne touche pas à la base : types, libellés et validation, lus
 * aussi par les écrans (navigateur). Les lectures en base sont dans
 * lib/reunions.ts.
 */
import { estDateCivile } from '@/lib/dates';

export type StatutReunion = 'brouillon' | 'partagee' | 'cloturee';
export type StatutDecision = 'a_faire' | 'en_cours' | 'fait';
export type StatutProposition = 'proposee' | 'retenue' | 'ecartee';

export const STATUTS_DECISION: readonly StatutDecision[] = ['a_faire', 'en_cours', 'fait'];

export const LIBELLES_STATUT_REUNION: Record<StatutReunion, string> = {
  brouillon: 'Ordre du jour en préparation',
  partagee: 'Ordre du jour diffusé',
  cloturee: 'Relevé de décisions diffusé',
};
export const LIBELLES_STATUT_DECISION: Record<StatutDecision, string> = {
  a_faire: 'À faire', en_cours: 'En cours', fait: 'Fait',
};
export const LIBELLES_STATUT_PROPOSITION: Record<StatutProposition, string> = {
  proposee: 'En attente', retenue: 'Retenue', ecartee: 'Non retenue',
};

export interface Reunion {
  id: string;
  titre: string;
  date: string;
  heureDebut: string;
  heureFin: string;
  lieu: string;
  statut: StatutReunion;
  presents: string;
  excuses: string;
  notes: string;
  partageeLe: string | null;
  clotureeLe: string | null;
  nbPoints?: number;
  nbDecisions?: number;
}

export interface PointOdj {
  id: string;
  ordre: number;
  titre: string;
  details: string;
  porteur: string;
  dureeMinutes: number | null;
  propositionId: string | null;
  compteRendu: string;
}

export interface Decision {
  id: string;
  pointId: string | null;
  ordre: number;
  texte: string;
  responsable: string;
  echeance: string | null;
  statut: StatutDecision;
}

export interface DecisionSuivie extends Decision {
  reunionId: string;
  reunionTitre: string;
  reunionDate: string;
}

export interface Proposition {
  id: string;
  auteurId: string | null;
  auteurNom: string;
  titre: string;
  details: string;
  statut: StatutProposition;
  reunionId: string | null;
  reunionTitre: string | null;
  reunionDate: string | null;
  reponse: string;
  createdAt: string;
}

export interface ReunionComplete extends Reunion {
  points: PointOdj[];
  decisions: Decision[];
}

// ── Validation ───────────────────────────────────────────────────────────────

const LIMITES = { titre: 200, court: 200, texte: 10000, points: 50, decisions: 100 };
const HEURE = /^([01]\d|2[0-3]):[0-5]\d$/;
const ID_POINT = /^pt-[0-9a-f-]{36}$/;
const ID_DECISION = /^dec-[0-9a-f-]{36}$/;

const texte = (v: unknown, max: number): string | null => {
  if (v == null) return '';
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length > max ? null : t;
};

export interface PointSaisi {
  id: string | null;
  titre: string;
  details: string;
  porteur: string;
  dureeMinutes: number | null;
  propositionId: string | null;
  compteRendu: string;
}

export interface DecisionSaisie {
  id: string | null;
  /** Rang du point concerné dans `points` (0…), ou null pour une décision générale. */
  pointIndex: number | null;
  texte: string;
  responsable: string;
  echeance: string | null;
  statut: StatutDecision;
}

export interface ReunionSaisie {
  id: string | null;
  titre: string;
  date: string;
  heureDebut: string;
  heureFin: string;
  lieu: string;
  presents: string;
  excuses: string;
  notes: string;
  points: PointSaisi[];
  decisions: DecisionSaisie[];
}

type Resultat<T> = { ok: true; valeur: T } | { ok: false; erreur: string };

/** Contrôle complet d'une réunion envoyée par l'éditeur (avant toute écriture). */
export function validerReunion(body: unknown): Resultat<ReunionSaisie> {
  if (!body || typeof body !== 'object') return { ok: false, erreur: 'Requête invalide' };
  const b = body as Record<string, unknown>;

  const id = b.id == null || b.id === '' ? null : typeof b.id === 'string' ? b.id : undefined;
  if (id === undefined) return { ok: false, erreur: 'Identifiant invalide' };

  const titre = texte(b.titre, LIMITES.titre);
  if (!titre) return { ok: false, erreur: 'Le titre est obligatoire (200 caractères au plus).' };
  if (!estDateCivile(b.date)) return { ok: false, erreur: 'La date de la réunion est invalide.' };

  const heureDebut = texte(b.heureDebut, 5);
  const heureFin = texte(b.heureFin, 5);
  if (heureDebut === null || (heureDebut && !HEURE.test(heureDebut))) return { ok: false, erreur: 'Heure de début invalide.' };
  if (heureFin === null || (heureFin && !HEURE.test(heureFin))) return { ok: false, erreur: 'Heure de fin invalide.' };
  if (heureDebut && heureFin && heureFin <= heureDebut) return { ok: false, erreur: "L'heure de fin doit suivre l'heure de début." };

  const lieu = texte(b.lieu, LIMITES.court);
  const presents = texte(b.presents, LIMITES.texte);
  const excuses = texte(b.excuses, LIMITES.texte);
  const notes = texte(b.notes, LIMITES.texte);
  if (lieu === null || presents === null || excuses === null || notes === null) {
    return { ok: false, erreur: 'Un des champs de la réunion est trop long.' };
  }

  const pointsBruts = b.points ?? [];
  if (!Array.isArray(pointsBruts) || pointsBruts.length > LIMITES.points) {
    return { ok: false, erreur: `L'ordre du jour compte ${LIMITES.points} points au plus.` };
  }
  const points: PointSaisi[] = [];
  const idsPoints = new Set<string>();
  for (const [i, brut] of pointsBruts.entries()) {
    if (!brut || typeof brut !== 'object') return { ok: false, erreur: `Point ${i + 1} invalide.` };
    const p = brut as Record<string, unknown>;
    const pid = p.id == null || p.id === '' ? null : p.id;
    if (pid !== null && (typeof pid !== 'string' || !ID_POINT.test(pid) || idsPoints.has(pid))) {
      return { ok: false, erreur: `Point ${i + 1} : identifiant invalide.` };
    }
    if (pid) idsPoints.add(pid);
    const pt = texte(p.titre, LIMITES.titre);
    if (!pt) return { ok: false, erreur: `Point ${i + 1} : l'intitulé est obligatoire.` };
    const details = texte(p.details, LIMITES.texte);
    const porteur = texte(p.porteur, LIMITES.court);
    const compteRendu = texte(p.compteRendu, LIMITES.texte);
    if (details === null || porteur === null || compteRendu === null) {
      return { ok: false, erreur: `Point ${i + 1} : un champ est trop long.` };
    }
    let dureeMinutes: number | null = null;
    if (p.dureeMinutes != null && p.dureeMinutes !== '') {
      const d = Number(p.dureeMinutes);
      if (!Number.isInteger(d) || d < 1 || d > 600) return { ok: false, erreur: `Point ${i + 1} : durée invalide (1 à 600 minutes).` };
      dureeMinutes = d;
    }
    const propositionId = typeof p.propositionId === 'string' && p.propositionId ? p.propositionId : null;
    points.push({ id: pid as string | null, titre: pt, details, porteur, dureeMinutes, propositionId, compteRendu });
  }

  const decisionsBrutes = b.decisions ?? [];
  if (!Array.isArray(decisionsBrutes) || decisionsBrutes.length > LIMITES.decisions) {
    return { ok: false, erreur: `Le relevé compte ${LIMITES.decisions} décisions au plus.` };
  }
  const decisions: DecisionSaisie[] = [];
  const idsDecisions = new Set<string>();
  for (const [i, brut] of decisionsBrutes.entries()) {
    if (!brut || typeof brut !== 'object') return { ok: false, erreur: `Décision ${i + 1} invalide.` };
    const d = brut as Record<string, unknown>;
    const did = d.id == null || d.id === '' ? null : d.id;
    if (did !== null && (typeof did !== 'string' || !ID_DECISION.test(did) || idsDecisions.has(did))) {
      return { ok: false, erreur: `Décision ${i + 1} : identifiant invalide.` };
    }
    if (did) idsDecisions.add(did);
    const dt = texte(d.texte, LIMITES.texte);
    if (!dt) return { ok: false, erreur: `Décision ${i + 1} : le texte est obligatoire.` };
    const responsable = texte(d.responsable, LIMITES.court);
    if (responsable === null) return { ok: false, erreur: `Décision ${i + 1} : responsable trop long.` };
    let echeance: string | null = null;
    if (d.echeance != null && d.echeance !== '') {
      if (!estDateCivile(d.echeance)) return { ok: false, erreur: `Décision ${i + 1} : échéance invalide.` };
      echeance = d.echeance;
    }
    const statut = (d.statut ?? 'a_faire') as StatutDecision;
    if (!STATUTS_DECISION.includes(statut)) return { ok: false, erreur: `Décision ${i + 1} : état de suivi invalide.` };
    let pointIndex: number | null = null;
    if (d.pointIndex != null && d.pointIndex !== '') {
      const n = Number(d.pointIndex);
      if (!Number.isInteger(n) || n < 0 || n >= points.length) return { ok: false, erreur: `Décision ${i + 1} : point de l'ordre du jour inconnu.` };
      pointIndex = n;
    }
    decisions.push({ id: did as string | null, pointIndex, texte: dt, responsable, echeance, statut });
  }

  return {
    ok: true,
    valeur: {
      id, titre, date: b.date as string, heureDebut, heureFin, lieu, presents, excuses, notes, points, decisions,
    },
  };
}

/** Idée de point envoyée par un animateur. */
export function validerProposition(body: unknown): Resultat<{ titre: string; details: string; reunionId: string | null }> {
  if (!body || typeof body !== 'object') return { ok: false, erreur: 'Requête invalide' };
  const b = body as Record<string, unknown>;
  const titre = texte(b.titre, LIMITES.titre);
  if (!titre) return { ok: false, erreur: "L'intitulé de la proposition est obligatoire (200 caractères au plus)." };
  const details = texte(b.details, 4000);
  if (details === null) return { ok: false, erreur: 'Le détail est trop long (4 000 caractères au plus).' };
  const reunionId = typeof b.reunionId === 'string' && b.reunionId ? b.reunionId : null;
  return { ok: true, valeur: { titre, details, reunionId } };
}

/** Libellé court d'une date de réunion : « mardi 8 décembre 2026 ». */
export function dateLongue(iso: string): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}
