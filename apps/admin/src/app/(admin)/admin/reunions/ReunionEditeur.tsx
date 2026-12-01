'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { BadgeStatutReunion } from '@/components/ReunionLecture';
import {
  dateLongue, LIBELLES_STATUT_DECISION, STATUTS_DECISION,
  type Decision, type PointOdj, type Proposition, type ReunionComplete, type StatutDecision,
} from '@/lib/reunions-regles';

/**
 * Éditeur d'une réunion (admin) : informations, ordre du jour, idées de
 * l'équipe, puis relevé (ce qui s'est dit, décisions) et diffusion.
 * Tout est enregistré d'un bloc par POST /api/reunions.
 */

let compteur = 0;
const nouvelleCle = () => `local-${++compteur}`;

interface PointLocal { cle: string; id: string | null; titre: string; details: string; porteur: string; dureeMinutes: string; propositionId: string | null; compteRendu: string }
interface DecisionLocale { cle: string; id: string | null; pointCle: string | null; texte: string; responsable: string; echeance: string; statut: StatutDecision }

const versPointLocal = (p: PointOdj): PointLocal => ({
  cle: p.id, id: p.id, titre: p.titre, details: p.details, porteur: p.porteur,
  dureeMinutes: p.dureeMinutes ? String(p.dureeMinutes) : '', propositionId: p.propositionId, compteRendu: p.compteRendu,
});
const versDecisionLocale = (d: Decision): DecisionLocale => ({
  cle: d.id, id: d.id, pointCle: d.pointId, texte: d.texte, responsable: d.responsable, echeance: d.echeance ?? '', statut: d.statut,
});

const champ = 'w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#4A90D9]/40 focus:border-[#4A90D9]';
const libelle = 'block text-xs font-semibold text-gray-600 mb-1';
const carte = 'bg-white rounded-2xl border border-gray-100 shadow-sm p-6';
const bouton = 'px-4 py-2 rounded-lg text-sm font-semibold transition-colors disabled:opacity-50';

interface Props {
  initiale: ReunionComplete | null;
  propositions: Proposition[];
}

export default function ReunionEditeur({ initiale, propositions: propositionsInitiales }: Props) {
  const router = useRouter();
  const [reunion, setReunion] = useState(initiale);
  const [infos, setInfos] = useState({
    titre: initiale?.titre ?? 'Réunion d’équipe',
    date: initiale?.date ?? '',
    heureDebut: initiale?.heureDebut ?? '',
    heureFin: initiale?.heureFin ?? '',
    lieu: initiale?.lieu ?? '',
    presents: initiale?.presents ?? '',
    excuses: initiale?.excuses ?? '',
    notes: initiale?.notes ?? '',
  });
  const [points, setPoints] = useState<PointLocal[]>(initiale?.points.map(versPointLocal) ?? []);
  const [decisions, setDecisions] = useState<DecisionLocale[]>(initiale?.decisions.map(versDecisionLocale) ?? []);
  const [propositions, setPropositions] = useState(propositionsInitiales);
  const [modifie, setModifie] = useState(false);
  const [occupe, setOccupe] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'erreur'; texte: string } | null>(null);
  const [releveOuvert, setReleveOuvert] = useState(initiale ? initiale.statut !== 'brouillon' : false);

  // Les confirmations s'effacent seules ; les erreurs restent jusqu'à fermeture.
  useEffect(() => {
    if (message?.type !== 'ok') return;
    const t = setTimeout(() => setMessage(null), 5000);
    return () => clearTimeout(t);
  }, [message]);

  const statut = reunion?.statut ?? 'brouillon';
  const enAttente = propositions.filter(p => p.statut === 'proposee');

  function maj<T>(set: React.Dispatch<React.SetStateAction<T>>, valeur: React.SetStateAction<T>) {
    set(valeur);
    setModifie(true);
    setMessage(null);
  }
  const majInfo = (k: keyof typeof infos, v: string) => maj(setInfos, i => ({ ...i, [k]: v }));
  const majPoint = (cle: string, k: keyof PointLocal, v: string) => maj(setPoints, ps => ps.map(p => (p.cle === cle ? { ...p, [k]: v } : p)));
  const majDecision = (cle: string, k: keyof DecisionLocale, v: string | null) => maj(setDecisions, ds => ds.map(d => (d.cle === cle ? { ...d, [k]: v } : d)));

  function ajouterPoint() {
    maj(setPoints, ps => [...ps, { cle: nouvelleCle(), id: null, titre: '', details: '', porteur: '', dureeMinutes: '', propositionId: null, compteRendu: '' }]);
  }
  function retirerPoint(cle: string) {
    const p = points.find(x => x.cle === cle);
    if (p?.titre && !confirm(`Retirer « ${p.titre} » de l'ordre du jour ?`)) return;
    maj(setPoints, ps => ps.filter(x => x.cle !== cle));
    // Les décisions rattachées deviennent des décisions générales.
    setDecisions(ds => ds.map(d => (d.pointCle === cle ? { ...d, pointCle: null } : d)));
  }
  function deplacerPoint(cle: string, sens: -1 | 1) {
    maj(setPoints, ps => {
      const i = ps.findIndex(p => p.cle === cle);
      const j = i + sens;
      if (i < 0 || j < 0 || j >= ps.length) return ps;
      const copie = [...ps];
      [copie[i], copie[j]] = [copie[j], copie[i]];
      return copie;
    });
  }
  function ajouterDecision(pointCle: string | null) {
    maj(setDecisions, ds => [...ds, { cle: nouvelleCle(), id: null, pointCle, texte: '', responsable: '', echeance: '', statut: 'a_faire' as StatutDecision }]);
  }
  const retirerDecision = (cle: string) => maj(setDecisions, ds => ds.filter(d => d.cle !== cle));

  /** Enregistre tout ; renvoie la réunion enregistrée, ou null en cas d'erreur. */
  async function enregistrer(): Promise<ReunionComplete | null> {
    // Un point ajouté puis laissé entièrement vide est ignoré (sinon
    // l'enregistrement est refusé pour un intitulé manquant).
    const aDesDecisions = new Set(decisions.map(d => d.pointCle));
    const pointsGardes = points.filter(p => p.id || aDesDecisions.has(p.cle)
      || [p.titre, p.details, p.porteur, p.dureeMinutes, p.compteRendu].some(v => v.trim()));
    if (!infos.date) {
      setMessage({ type: 'erreur', texte: 'Indiquez la date de la réunion avant de l’enregistrer.' });
      return null;
    }
    const index = new Map(pointsGardes.map((p, i) => [p.cle, i]));
    const corps = {
      id: reunion?.id ?? null,
      ...infos,
      points: pointsGardes.map(p => ({
        id: p.id, titre: p.titre, details: p.details, porteur: p.porteur,
        dureeMinutes: p.dureeMinutes || null, propositionId: p.propositionId, compteRendu: p.compteRendu,
      })),
      decisions: decisions.map(d => ({
        id: d.id, pointIndex: d.pointCle != null && index.has(d.pointCle) ? index.get(d.pointCle) : null,
        texte: d.texte, responsable: d.responsable, echeance: d.echeance || null, statut: d.statut,
      })),
    };
    const res = await fetch('/api/reunions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      setMessage({ type: 'erreur', texte: data.error ?? 'Enregistrement impossible.' });
      return null;
    }
    const r: ReunionComplete = data.reunion;
    setReunion(r);
    setPoints(r.points.map(versPointLocal));
    setDecisions(r.decisions.map(versDecisionLocale));
    setModifie(false);
    // Nouvelle réunion : l'adresse devient celle de la réunion, sans recharger
    // la page (l'action en cours — ajout d'une idée, diffusion — se poursuit).
    if (!reunion) window.history.replaceState(null, '', `/admin/reunions/${r.id}`);
    return r;
  }

  async function action(fn: () => Promise<void>) {
    setOccupe(true);
    setMessage(null);
    try { await fn(); } catch { setMessage({ type: 'erreur', texte: 'Le serveur ne répond pas. Réessayez.' }); } finally { setOccupe(false); }
  }

  const surEnregistrer = () => action(async () => {
    if (await enregistrer()) setMessage({ type: 'ok', texte: 'Réunion enregistrée.' });
  });

  const changerStatut = (act: 'partager' | 'cloturer' | 'rouvrir', confirmation: string) => action(async () => {
    if (!confirm(confirmation)) return;
    const r = modifie || !reunion ? await enregistrer() : reunion;
    if (!r) return;
    const res = await fetch('/api/reunions', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: r.id, action: act }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) { setMessage({ type: 'erreur', texte: data.error ?? 'Action impossible.' }); return; }
    setReunion(data.reunion);
    if (act !== 'rouvrir') setReleveOuvert(true);
    setMessage({ type: 'ok', texte: act === 'partager' ? "Ordre du jour diffusé à l'équipe." : act === 'cloturer' ? "Relevé de décisions diffusé à l'équipe." : 'Réunion rouverte.' });
    router.refresh();
  });

  /** Ouvre la mise en page imprimable (PDF) ; enregistre d'abord si besoin. */
  const imprimer = (doc: 'odj' | 'releve') => action(async () => {
    // Fenêtre ouverte tout de suite (sinon bloquée par le navigateur après l'attente).
    const fenetre = window.open('', '_blank');
    const r = modifie || !reunion ? await enregistrer() : reunion;
    if (!r) { fenetre?.close(); return; }
    const adresse = `/animateur/reunions/${r.id}/print?doc=${doc}`;
    if (fenetre) fenetre.location.href = adresse; else window.location.href = adresse;
  });

  const supprimer = () => action(async () => {
    if (!reunion || !confirm(`Supprimer définitivement la réunion « ${reunion.titre} », son ordre du jour et son relevé ?`)) return;
    const res = await fetch(`/api/reunions?id=${encodeURIComponent(reunion.id)}`, { method: 'DELETE' });
    if (!res.ok) { setMessage({ type: 'erreur', texte: 'Suppression impossible.' }); return; }
    router.push('/admin/reunions');
    router.refresh();
  });

  const retenir = (p: Proposition) => action(async () => {
    // Réunion pas encore enregistrée (ou modifiée) : on l'enregistre d'abord.
    const r = modifie || !reunion ? await enregistrer() : reunion;
    if (!r) return;
    const res = await fetch('/api/reunions/propositions', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: p.id, action: 'retenir', reunionId: r.id }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) { setMessage({ type: 'erreur', texte: data.error ?? 'Action impossible.' }); return; }
    setPropositions(data.propositions);
    setPoints(ps => [...ps, versPointLocal(data.point)]);
    setMessage({ type: 'ok', texte: `« ${p.titre} » ajouté à l'ordre du jour.` });
  });

  const ecarter = (p: Proposition) => action(async () => {
    const reponse = prompt(`Ne pas retenir « ${p.titre} ». Un mot pour ${p.auteurNom} (facultatif) :`, '');
    if (reponse === null) return;
    const res = await fetch('/api/reunions/propositions', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: p.id, action: 'ecarter', reponse }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) { setMessage({ type: 'erreur', texte: data.error ?? 'Action impossible.' }); return; }
    setPropositions(data.propositions);
  });

  const dureeTotale = points.reduce((t, p) => t + (Number(p.dureeMinutes) || 0), 0);
  const decisionsGenerales = decisions.filter(d => !d.pointCle || !points.some(p => p.cle === d.pointCle));

  // Fonction de rendu (et non composant) : un composant déclaré ici serait
  // recréé à chaque frappe et ferait perdre le focus du champ en cours.
  function blocDecisions(liste: DecisionLocale[], pointCle: string | null) {
    return (
      <div className="mt-3 space-y-2">
        {liste.map(d => (
          <div key={d.cle} className="rounded-lg border border-green-100 bg-green-50/40 p-3 space-y-2">
            <div className="flex gap-2">
              <textarea aria-label="Décision" rows={2} className={champ} placeholder="Décision prise…" value={d.texte} onChange={e => majDecision(d.cle, 'texte', e.target.value)} />
              <button type="button" onClick={() => retirerDecision(d.cle)} className="text-gray-400 hover:text-[#E74C3C] px-2" aria-label="Retirer la décision">✕</button>
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              <input aria-label="Responsable" className={champ} placeholder="Responsable" value={d.responsable} onChange={e => majDecision(d.cle, 'responsable', e.target.value)} />
              <input aria-label="Échéance" type="date" className={champ} value={d.echeance} onChange={e => majDecision(d.cle, 'echeance', e.target.value)} />
              <select aria-label="Suivi" className={champ} value={d.statut} onChange={e => majDecision(d.cle, 'statut', e.target.value)}>
                {STATUTS_DECISION.map(s => <option key={s} value={s}>{LIBELLES_STATUT_DECISION[s]}</option>)}
              </select>
            </div>
          </div>
        ))}
        <button type="button" onClick={() => ajouterDecision(pointCle)} className="text-sm font-semibold text-[#27AE60] hover:underline">+ Ajouter une décision</button>
      </div>
    );
  }

  return (
    <div className="p-8 space-y-6 max-w-6xl">
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/admin/reunions" className="text-sm text-gray-500 hover:text-gray-800">← Toutes les réunions</Link>
        <BadgeStatutReunion statut={statut} />
        {reunion && <span className="text-xs text-gray-400">{dateLongue(reunion.date)}</span>}
        {modifie && <span className="text-xs font-semibold text-[#F5A623]">Modifications non enregistrées</span>}
      </div>

      {message && (
        // Affiché en bas d'écran : visible quel que soit l'endroit de la page où l'on a cliqué.
        <div role={message.type === 'erreur' ? 'alert' : 'status'} className={`fixed bottom-6 right-6 z-50 max-w-md flex items-start gap-3 rounded-xl px-4 py-3 text-sm font-medium shadow-lg border ${message.type === 'erreur' ? 'bg-red-50 text-[#E74C3C] border-red-200' : 'bg-green-50 text-[#1e8449] border-green-200'}`}>
          <span className="flex-1">{message.texte}</span>
          <button type="button" onClick={() => setMessage(null)} aria-label="Fermer le message" className="opacity-60 hover:opacity-100">✕</button>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <div className="space-y-6 min-w-0">
          <section className={carte}>
            <h2 className="text-base font-bold text-gray-800 mb-4">Informations</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className={libelle} htmlFor="reu-titre">Intitulé *</label>
                <input id="reu-titre" className={champ} value={infos.titre} onChange={e => majInfo('titre', e.target.value)} />
              </div>
              <div>
                <label className={libelle} htmlFor="reu-date">Date *</label>
                <input id="reu-date" type="date" className={champ} value={infos.date} onChange={e => majInfo('date', e.target.value)} />
              </div>
              <div>
                <label className={libelle} htmlFor="reu-lieu">Lieu</label>
                <input id="reu-lieu" className={champ} value={infos.lieu} onChange={e => majInfo('lieu', e.target.value)} placeholder="Salle de réunion, visio…" />
              </div>
              <div>
                <label className={libelle} htmlFor="reu-debut">Début</label>
                <input id="reu-debut" type="time" className={champ} value={infos.heureDebut} onChange={e => majInfo('heureDebut', e.target.value)} />
              </div>
              <div>
                <label className={libelle} htmlFor="reu-fin">Fin</label>
                <input id="reu-fin" type="time" className={champ} value={infos.heureFin} onChange={e => majInfo('heureFin', e.target.value)} />
              </div>
            </div>
          </section>

          <section className={carte}>
            <div className="flex items-baseline justify-between mb-4">
              <h2 className="text-base font-bold text-gray-800">Ordre du jour</h2>
              {dureeTotale > 0 && <span className="text-xs text-gray-400">Durée prévue : {dureeTotale} min</span>}
            </div>
            {points.length === 0 && <p className="text-sm text-gray-400 mb-3">Aucun point pour l&apos;instant.</p>}
            <ol className="space-y-4">
              {points.map((p, i) => (
                <li key={p.cle} className="rounded-xl border border-gray-100 p-4">
                  <div className="flex items-start gap-3">
                    <span className="w-7 h-7 shrink-0 rounded-full bg-[#1B3A6B] text-white text-sm font-bold flex items-center justify-center">{i + 1}</span>
                    <div className="flex-1 space-y-2 min-w-0">
                      <input aria-label={`Intitulé du point ${i + 1}`} className={`${champ} font-semibold`} placeholder="Intitulé du point *" value={p.titre} onChange={e => majPoint(p.cle, 'titre', e.target.value)} />
                      <div className="grid gap-2 sm:grid-cols-[1fr_140px]">
                        <input aria-label="Porté par" className={champ} placeholder="Porté par" value={p.porteur} onChange={e => majPoint(p.cle, 'porteur', e.target.value)} />
                        <input aria-label="Durée en minutes" type="number" min={1} max={600} className={champ} placeholder="Durée (min)" value={p.dureeMinutes} onChange={e => majPoint(p.cle, 'dureeMinutes', e.target.value)} />
                      </div>
                      <textarea aria-label="Détails" rows={2} className={champ} placeholder="Détails, documents à lire…" value={p.details} onChange={e => majPoint(p.cle, 'details', e.target.value)} />
                      {p.propositionId && <p className="text-xs text-[#4A90D9]">Idée proposée par l&apos;équipe</p>}
                      {releveOuvert && (
                        <div className="pt-2 border-t border-gray-100">
                          <label className={libelle}>Ce qui s&apos;est dit</label>
                          <textarea aria-label={`Ce qui s'est dit au point ${i + 1}`} rows={3} className={champ} value={p.compteRendu} onChange={e => majPoint(p.cle, 'compteRendu', e.target.value)} />
                          {blocDecisions(decisions.filter(d => d.pointCle === p.cle), p.cle)}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-col gap-1 text-gray-400">
                      <button type="button" disabled={i === 0} onClick={() => deplacerPoint(p.cle, -1)} className="hover:text-gray-700 disabled:opacity-30" aria-label="Monter">▲</button>
                      <button type="button" disabled={i === points.length - 1} onClick={() => deplacerPoint(p.cle, 1)} className="hover:text-gray-700 disabled:opacity-30" aria-label="Descendre">▼</button>
                      <button type="button" onClick={() => retirerPoint(p.cle)} className="hover:text-[#E74C3C]" aria-label="Retirer le point">✕</button>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
            <button type="button" onClick={ajouterPoint} className="mt-4 text-sm font-semibold text-[#1B3A6B] hover:underline">+ Ajouter un point</button>
          </section>

          {!releveOuvert ? (
            <button type="button" onClick={() => setReleveOuvert(true)} className={`${bouton} border border-gray-200 bg-white text-gray-700 hover:bg-gray-50`}>
              Rédiger le relevé de décisions
            </button>
          ) : (
            <section className={carte}>
              <h2 className="text-base font-bold text-gray-800 mb-1">Relevé de décisions</h2>
              <p className="text-xs text-gray-500 mb-4">Ce qui s&apos;est dit et les décisions se saisissent sous chaque point ci-dessus. Ici : participants, décisions générales et remarques.</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className={libelle} htmlFor="reu-presents">Présents</label>
                  <textarea id="reu-presents" rows={3} className={champ} value={infos.presents} onChange={e => majInfo('presents', e.target.value)} />
                </div>
                <div>
                  <label className={libelle} htmlFor="reu-excuses">Excusés</label>
                  <textarea id="reu-excuses" rows={3} className={champ} value={infos.excuses} onChange={e => majInfo('excuses', e.target.value)} />
                </div>
                <div className="sm:col-span-2">
                  <label className={libelle} htmlFor="reu-notes">Remarques et questions diverses</label>
                  <textarea id="reu-notes" rows={3} className={champ} value={infos.notes} onChange={e => majInfo('notes', e.target.value)} />
                </div>
              </div>
              <h3 className="text-sm font-bold text-gray-700 mt-5">Décisions générales</h3>
              {blocDecisions(decisionsGenerales, null)}
            </section>
          )}
        </div>

        <aside className="space-y-6">
          <section className={`${carte} space-y-3`}>
            <h2 className="text-base font-bold text-gray-800">Actions</h2>
            <button type="button" disabled={occupe} onClick={surEnregistrer} className={`${bouton} w-full bg-[#1B3A6B] text-white hover:bg-[#15305a]`}>
              {occupe ? 'Patientez…' : 'Enregistrer'}
            </button>
            {statut === 'brouillon' && (
              <button type="button" disabled={occupe} onClick={() => changerStatut('partager', "Diffuser l'ordre du jour à toute l'équipe ? Une notification sera envoyée aux animateurs.")} className={`${bouton} w-full bg-[#4A90D9] text-white hover:bg-[#3a7cc2]`}>
                Diffuser l&apos;ordre du jour
              </button>
            )}
            {statut !== 'cloturee' && reunion && (
              <button type="button" disabled={occupe} onClick={() => changerStatut('cloturer', "Diffuser le relevé de décisions à toute l'équipe ? La réunion passera dans les archives.")} className={`${bouton} w-full bg-[#27AE60] text-white hover:bg-[#21944f]`}>
                Diffuser le relevé de décisions
              </button>
            )}
            {statut === 'cloturee' && (
              <button type="button" disabled={occupe} onClick={() => changerStatut('rouvrir', 'Rouvrir la réunion ? Le relevé reste visible ; vous pourrez le rediffuser.')} className={`${bouton} w-full border border-gray-200 text-gray-700 hover:bg-gray-50`}>
                Rouvrir la réunion
              </button>
            )}
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button type="button" disabled={occupe} onClick={() => imprimer('odj')} className={`${bouton} border border-gray-200 text-gray-700 hover:bg-gray-50 text-xs`}>
                🖨 Ordre du jour
              </button>
              <button type="button" disabled={occupe || (!releveOuvert && statut === 'brouillon')} onClick={() => imprimer('releve')} className={`${bouton} border border-gray-200 text-gray-700 hover:bg-gray-50 text-xs`}>
                🖨 Relevé
              </button>
            </div>
            {reunion && (
              <button type="button" disabled={occupe} onClick={supprimer} className={`${bouton} w-full text-[#E74C3C] hover:bg-red-50`}>
                Supprimer la réunion
              </button>
            )}
            <p className="text-xs text-gray-400">
              {statut === 'brouillon' ? "Tant que l'ordre du jour n'est pas diffusé, l'équipe ne voit pas cette réunion." : statut === 'partagee' ? "L'équipe voit l'ordre du jour ; le relevé lui sera visible une fois diffusé." : "L'équipe consulte cette réunion dans ses archives."}
            </p>
          </section>

          {statut !== 'cloturee' && (
            <section className={carte}>
              <h2 className="text-base font-bold text-gray-800 mb-1">Idées de l&apos;équipe</h2>
              <p className="text-xs text-gray-500 mb-3">Points proposés par les animateurs, en attente.</p>
              {!reunion && enAttente.length > 0 && <p className="text-xs text-gray-400 mb-2">Ajouter une idée enregistre d&apos;abord la réunion (la date est nécessaire).</p>}
              {enAttente.length === 0 && <p className="text-sm text-gray-400">Aucune proposition en attente.</p>}
              <ul className="space-y-3">
                {enAttente.map(p => (
                  <li key={p.id} className="rounded-lg border border-gray-100 p-3">
                    <p className="text-sm font-semibold text-gray-800">{p.titre}</p>
                    {p.details && <p className="text-xs text-gray-600 mt-1 whitespace-pre-line">{p.details}</p>}
                    <p className="text-xs text-gray-400 mt-1">
                      {p.auteurNom}
                      {p.reunionId && p.reunionId === reunion?.id && ' · pour cette réunion'}
                      {p.reunionId && p.reunionId !== reunion?.id && p.reunionDate && ` · pour la réunion du ${new Date(`${p.reunionDate}T12:00:00`).toLocaleDateString('fr-FR')}`}
                    </p>
                    <div className="flex gap-3 mt-2">
                      <button type="button" disabled={occupe} onClick={() => retenir(p)} className="text-xs font-semibold text-[#27AE60] hover:underline disabled:opacity-40">Ajouter à l&apos;ordre du jour</button>
                      <button type="button" disabled={occupe} onClick={() => ecarter(p)} className="text-xs font-semibold text-gray-500 hover:underline disabled:opacity-40">Ne pas retenir</button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
