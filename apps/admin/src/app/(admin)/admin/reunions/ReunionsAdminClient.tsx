'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { todayLocal } from '@/lib/dates';
import { BadgeStatutDecision, BadgeStatutReunion } from '@/components/ReunionLecture';
import {
  LIBELLES_STATUT_DECISION, LIBELLES_STATUT_PROPOSITION, STATUTS_DECISION,
  type DecisionSuivie, type Proposition, type Reunion, type StatutDecision,
} from '@/lib/reunions-regles';

type Onglet = 'reunions' | 'idees' | 'suivi';

const dateCourte = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const carte = 'bg-white rounded-2xl border border-gray-100 shadow-sm';

function LigneReunion({ r }: { r: Reunion }) {
  return (
    <Link href={`/admin/reunions/${r.id}`} className="flex items-center gap-4 px-6 py-4 hover:bg-gray-50">
      <div className="w-36 text-sm text-gray-500">{dateCourte(r.date)}</div>
      <div className="flex-1 min-w-0">
        <p className="font-semibold text-gray-800 truncate">{r.titre}</p>
        <p className="text-xs text-gray-400">{r.nbPoints ?? 0} point(s) · {r.nbDecisions ?? 0} décision(s){r.lieu && ` · ${r.lieu}`}</p>
      </div>
      <BadgeStatutReunion statut={r.statut} />
    </Link>
  );
}

interface Props { reunions: Reunion[]; propositions: Proposition[]; decisions: DecisionSuivie[] }

export default function ReunionsAdminClient({ reunions, propositions: propsInit, decisions: decInit }: Props) {
  const router = useRouter();
  const [onglet, setOnglet] = useState<Onglet>('reunions');
  const [propositions, setPropositions] = useState(propsInit);
  const [decisions, setDecisions] = useState(decInit);
  const [voirFaites, setVoirFaites] = useState(false);
  const [recherche, setRecherche] = useState('');
  const [cible, setCible] = useState<Record<string, string>>({});
  const [erreur, setErreur] = useState('');

  const today = todayLocal();
  // « À venir » : tout ce qui n'est pas clôturé et pas trop ancien, plus les réunions futures.
  const aVenir = reunions.filter(r => r.statut !== 'cloturee' || r.date >= today).sort((a, b) => a.date.localeCompare(b.date));
  const q = recherche.trim().toLowerCase();
  const archives = reunions.filter(r => r.statut === 'cloturee' && r.date < today && (!q || r.titre.toLowerCase().includes(q) || r.date.includes(q)));
  const ouvertes = reunions.filter(r => r.statut !== 'cloturee');
  const enAttente = propositions.filter(p => p.statut === 'proposee');
  const traitees = propositions.filter(p => p.statut !== 'proposee');
  const decisionsAffichees = decisions.filter(d => voirFaites || d.statut !== 'fait');

  async function traiter(p: Proposition, action: 'retenir' | 'ecarter') {
    setErreur('');
    let corps: Record<string, string> = { id: p.id, action };
    if (action === 'retenir') {
      const reunionId = cible[p.id] ?? p.reunionId ?? ouvertes[0]?.id;
      if (!reunionId) { setErreur("Créez d'abord une réunion pour y ajouter cette idée."); return; }
      corps = { ...corps, reunionId };
    } else {
      const reponse = prompt(`Ne pas retenir « ${p.titre} ». Un mot pour ${p.auteurNom} (facultatif) :`, '');
      if (reponse === null) return;
      corps = { ...corps, reponse };
    }
    const res = await fetch('/api/reunions/propositions', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) { setErreur(data.error ?? 'Action impossible.'); return; }
    setPropositions(data.propositions);
    router.refresh();
  }

  async function changerSuivi(d: DecisionSuivie, statut: StatutDecision) {
    setErreur('');
    const avant = decisions;
    setDecisions(ds => ds.map(x => (x.id === d.id ? { ...x, statut } : x)));
    const res = await fetch('/api/reunions/decisions', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: d.id, statut }) });
    if (!res.ok) { setDecisions(avant); setErreur('Mise à jour impossible.'); }
  }

  const ONGLETS: [Onglet, string][] = [
    ['reunions', 'Réunions'],
    ['idees', `Idées de l'équipe${enAttente.length ? ` (${enAttente.length})` : ''}`],
    ['suivi', 'Suivi des décisions'],
  ];

  return (
    <div className="p-8 space-y-6">
      <div role="tablist" className="flex gap-1 border-b border-gray-200">
        {ONGLETS.map(([id, label]) => (
          <button key={id} role="tab" aria-selected={onglet === id} onClick={() => setOnglet(id)}
            className={`px-4 py-2 text-sm font-semibold -mb-px border-b-2 ${onglet === id ? 'border-[#1B3A6B] text-[#1B3A6B]' : 'border-transparent text-gray-500 hover:text-gray-800'}`}>
            {label}
          </button>
        ))}
      </div>

      {erreur && <div role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-[#E74C3C]">{erreur}</div>}

      {onglet === 'reunions' && (
        <>
          <section>
            <h2 className="text-base font-bold text-gray-700 mb-3">En préparation et à venir ({aVenir.length})</h2>
            <div className={`${carte} divide-y divide-gray-50 overflow-hidden`}>
              {aVenir.map(r => <LigneReunion key={r.id} r={r} />)}
              {aVenir.length === 0 && <p className="px-6 py-8 text-center text-sm text-gray-400">Aucune réunion prévue. Créez-en une avec « Nouvelle réunion ».</p>}
            </div>
          </section>
          <section>
            <div className="flex items-center justify-between gap-4 mb-3">
              <h2 className="text-base font-bold text-gray-700">Archives ({archives.length})</h2>
              <input type="search" aria-label="Rechercher dans les archives" placeholder="Rechercher (intitulé, 2026-11…)" value={recherche} onChange={e => setRecherche(e.target.value)}
                className="w-64 rounded-lg border border-gray-200 px-3 py-1.5 text-sm" />
            </div>
            <div className={`${carte} divide-y divide-gray-50 overflow-hidden`}>
              {archives.map(r => <LigneReunion key={r.id} r={r} />)}
              {archives.length === 0 && <p className="px-6 py-8 text-center text-sm text-gray-400">Aucune réunion archivée.</p>}
            </div>
          </section>
        </>
      )}

      {onglet === 'idees' && (
        <>
          <section>
            <h2 className="text-base font-bold text-gray-700 mb-3">En attente ({enAttente.length})</h2>
            <div className="space-y-3">
              {enAttente.map(p => (
                <div key={p.id} className={`${carte} p-5`}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-gray-800">{p.titre}</p>
                      {p.details && <p className="text-sm text-gray-600 mt-1 whitespace-pre-line">{p.details}</p>}
                      <p className="text-xs text-gray-400 mt-1">Proposé par {p.auteurNom} le {new Date(p.createdAt).toLocaleDateString('fr-FR')}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <select aria-label="Réunion" className="rounded-lg border border-gray-200 px-2 py-1.5 text-sm"
                        value={cible[p.id] ?? p.reunionId ?? ouvertes[0]?.id ?? ''}
                        onChange={e => setCible(c => ({ ...c, [p.id]: e.target.value }))}>
                        {ouvertes.length === 0 && <option value="">Aucune réunion ouverte</option>}
                        {ouvertes.map(r => <option key={r.id} value={r.id}>{dateCourte(r.date)} — {r.titre}</option>)}
                      </select>
                      <button onClick={() => traiter(p, 'retenir')} disabled={ouvertes.length === 0} className="px-3 py-1.5 rounded-lg bg-[#27AE60] text-white text-sm font-semibold disabled:opacity-40">Ajouter à l&apos;ordre du jour</button>
                      <button onClick={() => traiter(p, 'ecarter')} className="px-3 py-1.5 rounded-lg border border-gray-200 text-sm font-semibold text-gray-600">Ne pas retenir</button>
                    </div>
                  </div>
                </div>
              ))}
              {enAttente.length === 0 && <div className={`${carte} p-8 text-center text-sm text-gray-400`}>Aucune idée en attente.</div>}
            </div>
          </section>
          {traitees.length > 0 && (
            <section>
              <h2 className="text-base font-bold text-gray-700 mb-3">Déjà traitées ({traitees.length})</h2>
              <div className={`${carte} divide-y divide-gray-50`}>
                {traitees.map(p => (
                  <div key={p.id} className="px-6 py-3 flex items-center gap-4 text-sm">
                    <span className={`w-24 shrink-0 text-xs font-semibold ${p.statut === 'retenue' ? 'text-[#27AE60]' : 'text-gray-400'}`}>{LIBELLES_STATUT_PROPOSITION[p.statut]}</span>
                    <span className="flex-1 min-w-0 truncate text-gray-700">{p.titre} <span className="text-gray-400">· {p.auteurNom}</span></span>
                    {p.reunionId && p.reunionDate && <Link href={`/admin/reunions/${p.reunionId}`} className="text-xs text-[#4A90D9] hover:underline">Réunion du {dateCourte(p.reunionDate)}</Link>}
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}

      {onglet === 'suivi' && (
        <section>
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-base font-bold text-gray-700">Décisions {voirFaites ? '' : 'à suivre '}({decisionsAffichees.length})</h2>
            <label className="text-sm text-gray-600 flex items-center gap-2">
              <input type="checkbox" checked={voirFaites} onChange={e => setVoirFaites(e.target.checked)} /> Afficher aussi les décisions réalisées
            </label>
          </div>
          <div className={`${carte} overflow-hidden`}>
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left text-xs uppercase tracking-wide text-gray-500">
                <tr><th className="px-4 py-2">Décision</th><th className="px-4 py-2">Responsable</th><th className="px-4 py-2">Échéance</th><th className="px-4 py-2">Réunion</th><th className="px-4 py-2">Suivi</th></tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {decisionsAffichees.map(d => {
                  const enRetard = d.statut !== 'fait' && d.echeance && d.echeance < today;
                  return (
                    <tr key={d.id}>
                      <td className="px-4 py-3 text-gray-800 whitespace-pre-line">{d.texte}</td>
                      <td className="px-4 py-3 text-gray-600">{d.responsable || '—'}</td>
                      <td className={`px-4 py-3 ${enRetard ? 'text-[#E74C3C] font-semibold' : 'text-gray-600'}`}>{d.echeance ? new Date(`${d.echeance}T12:00:00`).toLocaleDateString('fr-FR') : '—'}{enRetard && ' (dépassée)'}</td>
                      <td className="px-4 py-3"><Link href={`/admin/reunions/${d.reunionId}`} className="text-[#4A90D9] hover:underline">{dateCourte(d.reunionDate)}</Link></td>
                      <td className="px-4 py-3">
                        <select aria-label="État de suivi" value={d.statut} onChange={e => changerSuivi(d, e.target.value as StatutDecision)} className="rounded-lg border border-gray-200 px-2 py-1 text-sm">
                          {STATUTS_DECISION.map(s => <option key={s} value={s}>{LIBELLES_STATUT_DECISION[s]}</option>)}
                        </select>
                      </td>
                    </tr>
                  );
                })}
                {decisionsAffichees.length === 0 && <tr><td colSpan={5} className="px-4 py-8 text-center text-gray-400">Aucune décision à suivre.</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-gray-400 mt-2 flex items-center gap-2">Légende : {STATUTS_DECISION.map(s => <BadgeStatutDecision key={s} statut={s} />)}</p>
        </section>
      )}
    </div>
  );
}
