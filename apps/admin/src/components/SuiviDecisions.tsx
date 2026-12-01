'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { todayLocal } from '@/lib/dates';
import { LIBELLES_STATUT_DECISION, STATUTS_DECISION, type DecisionSuivie, type StatutDecision } from '@/lib/reunions-regles';

/**
 * Suivi des décisions de réunion, à la manière d'une base Notion :
 *   - vue « Tableau » : une colonne par état, cartes à glisser d'une colonne à l'autre ;
 *   - vue « Liste » : tableau groupable (état, responsable, réunion), triable,
 *     modifiable cellule par cellule ;
 *   - filtres : recherche, responsable, réunion, échéance.
 * `modifiable` : l'admin modifie ; les animateurs consultent.
 */

type Vue = 'tableau' | 'liste';
type Groupe = 'aucun' | 'statut' | 'responsable' | 'reunion';
type FiltreEcheance = 'toutes' | 'retard' | 'semaine' | 'sans';
type Tri = 'echeance' | 'reunion' | 'responsable';

const COLONNES: { statut: StatutDecision; point: string; fond: string; texte: string }[] = [
  { statut: 'a_faire', point: 'bg-[#F5A623]', fond: 'bg-amber-50/60', texte: 'text-[#9A6200]' },
  { statut: 'en_cours', point: 'bg-[#4A90D9]', fond: 'bg-blue-50/60', texte: 'text-[#1B3A6B]' },
  { statut: 'fait', point: 'bg-[#27AE60]', fond: 'bg-green-50/60', texte: 'text-[#1e8449]' },
];
const PASTILLE: Record<StatutDecision, string> = {
  a_faire: 'bg-amber-100 text-[#9A6200]', en_cours: 'bg-blue-100 text-[#1B3A6B]', fait: 'bg-green-100 text-[#1e8449]',
};
const TEINTES = ['bg-violet-100 text-violet-800', 'bg-sky-100 text-sky-800', 'bg-emerald-100 text-emerald-800', 'bg-rose-100 text-rose-800', 'bg-amber-100 text-amber-800', 'bg-indigo-100 text-indigo-800'];

const dateCourte = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
const dateReunion = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
const plusJours = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const teinte = (nom: string) => TEINTES[[...nom].reduce((h, c) => h + c.charCodeAt(0), 0) % TEINTES.length];
const initiales = (nom: string) => nom.split(/\s+/).filter(Boolean).slice(0, 2).map(m => m[0]?.toUpperCase()).join('');

function Personne({ nom }: { nom: string }) {
  if (!nom) return <span className="text-gray-300">—</span>;
  return (
    <span className="inline-flex items-center gap-1.5 min-w-0">
      <span className={`w-5 h-5 shrink-0 rounded-full text-[10px] font-bold flex items-center justify-center ${teinte(nom)}`}>{initiales(nom)}</span>
      <span className="truncate">{nom}</span>
    </span>
  );
}

function Echeance({ d, aujourdHui }: { d: DecisionSuivie; aujourdHui: string }) {
  if (!d.echeance) return <span className="text-gray-300">—</span>;
  const retard = d.statut !== 'fait' && d.echeance < aujourdHui;
  const proche = d.statut !== 'fait' && !retard && d.echeance <= plusJours(aujourdHui, 7);
  return (
    <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium ${retard ? 'bg-red-50 text-[#E74C3C]' : proche ? 'bg-amber-50 text-[#9A6200]' : 'text-gray-600'}`}>
      {retard ? '⚠' : '📅'} {dateCourte(d.echeance)}{retard && ' · en retard'}
    </span>
  );
}

interface Props {
  decisions: DecisionSuivie[];
  modifiable: boolean;
  /** Préfixe des liens vers une réunion : /admin/reunions ou /animateur/reunions. */
  lienReunion: string;
}

export default function SuiviDecisions({ decisions: initiales_, modifiable, lienReunion }: Props) {
  const [decisions, setDecisions] = useState(initiales_);
  const [vue, setVue] = useState<Vue>('tableau');
  const [groupe, setGroupe] = useState<Groupe>('statut');
  const [tri, setTri] = useState<Tri>('echeance');
  const [recherche, setRecherche] = useState('');
  const [responsable, setResponsable] = useState('');
  const [reunion, setReunion] = useState('');
  const [echeance, setEcheance] = useState<FiltreEcheance>('toutes');
  const [masquerFaites, setMasquerFaites] = useState(false);
  const [glissee, setGlissee] = useState<string | null>(null);
  const [survol, setSurvol] = useState<StatutDecision | null>(null);
  const [erreur, setErreur] = useState('');
  const aujourdHui = todayLocal();

  // Vue préférée gardée sur ce poste.
  useEffect(() => {
    const v = localStorage.getItem('pj-suivi-vue');
    if (v === 'tableau' || v === 'liste') setVue(v);
  }, []);
  const choisirVue = (v: Vue) => { setVue(v); localStorage.setItem('pj-suivi-vue', v); };

  const responsables = useMemo(() => [...new Set(decisions.map(d => d.responsable).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'fr')), [decisions]);
  const reunions = useMemo(() => {
    const m = new Map<string, string>();
    decisions.forEach(d => m.set(d.reunionId, `${dateReunion(d.reunionDate)} — ${d.reunionTitre}`));
    return [...m.entries()].sort((a, b) => b[1].localeCompare(a[1]));
  }, [decisions]);

  const q = recherche.trim().toLowerCase();
  const filtrees = decisions.filter(d =>
    (!q || d.texte.toLowerCase().includes(q) || d.responsable.toLowerCase().includes(q) || d.reunionTitre.toLowerCase().includes(q))
    && (!responsable || (responsable === '∅' ? !d.responsable : d.responsable === responsable))
    && (!reunion || d.reunionId === reunion)
    && (echeance === 'toutes'
      || (echeance === 'retard' && d.statut !== 'fait' && !!d.echeance && d.echeance < aujourdHui)
      || (echeance === 'semaine' && !!d.echeance && d.echeance >= aujourdHui && d.echeance <= plusJours(aujourdHui, 7))
      || (echeance === 'sans' && !d.echeance)));

  const trier = (liste: DecisionSuivie[]) => [...liste].sort((a, b) => {
    if (tri === 'reunion') return b.reunionDate.localeCompare(a.reunionDate) || a.ordre - b.ordre;
    if (tri === 'responsable') return (a.responsable || '￿').localeCompare(b.responsable || '￿', 'fr');
    return (a.echeance ?? '9999').localeCompare(b.echeance ?? '9999') || b.reunionDate.localeCompare(a.reunionDate);
  });

  const total = decisions.length;
  const faites = decisions.filter(d => d.statut === 'fait').length;
  const enRetard = decisions.filter(d => d.statut !== 'fait' && d.echeance && d.echeance < aujourdHui).length;

  async function modifier(d: DecisionSuivie, champs: Partial<Pick<DecisionSuivie, 'statut' | 'responsable' | 'echeance'>>) {
    if (!modifiable) return;
    setErreur('');
    const avant = decisions;
    setDecisions(ds => ds.map(x => (x.id === d.id ? { ...x, ...champs } : x)));
    try {
      const res = await fetch('/api/reunions/decisions', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: d.id, ...champs }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'Mise à jour impossible.');
    } catch (e) {
      setDecisions(avant);
      setErreur(e instanceof Error ? e.message : 'Mise à jour impossible.');
    }
  }

  const filtresActifs = !!(q || responsable || reunion || echeance !== 'toutes');
  const selecteur = 'rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-sm text-gray-700';

  // ── Carte (vue Tableau) ──────────────────────────────────────────────────
  function carte(d: DecisionSuivie) {
    return (
      <div key={d.id}
        draggable={modifiable}
        onDragStart={e => { setGlissee(d.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', d.id); }}
        onDragEnd={() => { setGlissee(null); setSurvol(null); }}
        className={`group rounded-lg border border-gray-200 bg-white p-3 shadow-sm transition ${modifiable ? 'cursor-grab active:cursor-grabbing hover:shadow-md' : ''} ${glissee === d.id ? 'opacity-40' : ''}`}>
        <p className={`text-sm text-gray-800 whitespace-pre-line ${d.statut === 'fait' ? 'line-through decoration-gray-300 text-gray-500' : ''}`}>{d.texte}</p>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-600">
          {d.responsable && <Personne nom={d.responsable} />}
          {d.echeance && <Echeance d={d} aujourdHui={aujourdHui} />}
        </div>
        <div className="mt-2 flex items-center justify-between gap-2">
          <Link href={`${lienReunion}/${d.reunionId}`} className="truncate text-xs text-[#4A90D9] hover:underline">↗ {dateReunion(d.reunionDate)} · {d.reunionTitre}</Link>
          {modifiable && (
            // Alternative au glisser-déposer (clavier, écran tactile).
            <select aria-label="Changer l'état" value={d.statut} onChange={e => modifier(d, { statut: e.target.value as StatutDecision })}
              className="opacity-0 group-hover:opacity-100 focus:opacity-100 rounded border border-gray-200 text-xs px-1 py-0.5">
              {STATUTS_DECISION.map(s => <option key={s} value={s}>{LIBELLES_STATUT_DECISION[s]}</option>)}
            </select>
          )}
        </div>
      </div>
    );
  }

  // ── Ligne (vue Liste) ────────────────────────────────────────────────────
  function ligne(d: DecisionSuivie) {
    return (
      <tr key={d.id} className="group hover:bg-gray-50/70">
        <td className="px-3 py-2 align-top">
          <p className={`text-sm text-gray-800 whitespace-pre-line ${d.statut === 'fait' ? 'line-through decoration-gray-300 text-gray-500' : ''}`}>{d.texte}</p>
        </td>
        <td className="px-3 py-2 align-top w-36">
          {modifiable ? (
            <select aria-label="État" value={d.statut} onChange={e => modifier(d, { statut: e.target.value as StatutDecision })}
              className={`rounded-full border-0 px-2.5 py-0.5 text-xs font-semibold cursor-pointer ${PASTILLE[d.statut]}`}>
              {STATUTS_DECISION.map(s => <option key={s} value={s}>{LIBELLES_STATUT_DECISION[s]}</option>)}
            </select>
          ) : <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${PASTILLE[d.statut]}`}>{LIBELLES_STATUT_DECISION[d.statut]}</span>}
        </td>
        <td className="px-3 py-2 align-top w-48 text-sm">
          {modifiable ? (
            <input aria-label="Responsable" defaultValue={d.responsable} key={`${d.id}-${d.responsable}`} list="pj-responsables" placeholder="—"
              onBlur={e => { if (e.target.value.trim() !== d.responsable) modifier(d, { responsable: e.target.value.trim() }); }}
              onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
              className="w-full rounded border border-transparent bg-transparent px-1.5 py-0.5 hover:border-gray-200 focus:border-[#4A90D9] focus:bg-white focus:outline-none" />
          ) : <Personne nom={d.responsable} />}
        </td>
        <td className="px-3 py-2 align-top w-40 text-sm">
          {modifiable ? (
            <div className="flex items-center gap-1">
              <input aria-label="Échéance" type="date" value={d.echeance ?? ''} onChange={e => modifier(d, { echeance: e.target.value || null })}
                className={`rounded border border-transparent bg-transparent px-1 py-0.5 text-sm hover:border-gray-200 focus:border-[#4A90D9] focus:outline-none ${d.statut !== 'fait' && d.echeance && d.echeance < aujourdHui ? 'text-[#E74C3C] font-semibold' : ''}`} />
            </div>
          ) : <Echeance d={d} aujourdHui={aujourdHui} />}
        </td>
        <td className="px-3 py-2 align-top w-52">
          <Link href={`${lienReunion}/${d.reunionId}`} className="text-xs text-[#4A90D9] hover:underline">{dateReunion(d.reunionDate)} · {d.reunionTitre}</Link>
        </td>
      </tr>
    );
  }

  const listeVisible = trier(filtrees.filter(d => !(masquerFaites && d.statut === 'fait')));
  const groupes: { cle: string; titre: React.ReactNode; items: DecisionSuivie[] }[] =
    groupe === 'aucun' ? [{ cle: 'tout', titre: null, items: listeVisible }]
    : groupe === 'statut' ? COLONNES.map(c => ({ cle: c.statut, titre: <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${PASTILLE[c.statut]}`}>{LIBELLES_STATUT_DECISION[c.statut]}</span>, items: listeVisible.filter(d => d.statut === c.statut) }))
    : groupe === 'responsable' ? [...new Set(listeVisible.map(d => d.responsable))].sort((a, b) => (a || '￿').localeCompare(b || '￿', 'fr'))
        .map(r => ({ cle: r || '∅', titre: r ? <Personne nom={r} /> : <span className="text-gray-400">Sans responsable</span>, items: listeVisible.filter(d => d.responsable === r) }))
    : [...new Set(listeVisible.map(d => d.reunionId))]
        .map(id => { const d0 = listeVisible.find(d => d.reunionId === id)!; return { cle: id, titre: <span className="text-gray-700">{dateReunion(d0.reunionDate)} · {d0.reunionTitre}</span>, items: listeVisible.filter(d => d.reunionId === id), date: d0.reunionDate }; })
        .sort((a, b) => b.date.localeCompare(a.date));

  return (
    <div className="space-y-4">
      {/* En-tête : avancement */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <div className="flex items-center gap-3 min-w-[240px] flex-1 max-w-md">
          <div className="h-2 flex-1 rounded-full bg-gray-100 overflow-hidden" role="progressbar" aria-valuenow={faites} aria-valuemin={0} aria-valuemax={total} aria-label="Décisions réalisées">
            <div className="h-full bg-[#27AE60] transition-all" style={{ width: `${total ? (faites / total) * 100 : 0}%` }} />
          </div>
          <span className="text-sm text-gray-600 whitespace-nowrap"><strong className="text-gray-900">{faites}</strong> / {total} réalisées</span>
        </div>
        {enRetard > 0 && (
          <button type="button" onClick={() => setEcheance(echeance === 'retard' ? 'toutes' : 'retard')}
            className="text-sm font-semibold text-[#E74C3C] hover:underline">⚠ {enRetard} en retard</button>
        )}
        <div className="ml-auto inline-flex rounded-lg border border-gray-200 bg-white p-0.5" role="tablist" aria-label="Vue">
          {(['tableau', 'liste'] as Vue[]).map(v => (
            <button key={v} type="button" role="tab" aria-selected={vue === v} onClick={() => choisirVue(v)}
              className={`px-3 py-1 text-sm font-semibold rounded-md ${vue === v ? 'bg-[#1B3A6B] text-white' : 'text-gray-600 hover:bg-gray-50'}`}>
              {v === 'tableau' ? '▦ Tableau' : '☰ Liste'}
            </button>
          ))}
        </div>
      </div>

      {/* Filtres */}
      <div className="flex flex-wrap items-center gap-2">
        <input type="search" aria-label="Rechercher" placeholder="🔍 Rechercher…" value={recherche} onChange={e => setRecherche(e.target.value)}
          className="w-56 rounded-lg border border-gray-200 px-3 py-1.5 text-sm" />
        <select aria-label="Responsable" value={responsable} onChange={e => setResponsable(e.target.value)} className={selecteur}>
          <option value="">Tous les responsables</option>
          {responsables.map(r => <option key={r} value={r}>{r}</option>)}
          <option value="∅">Sans responsable</option>
        </select>
        <select aria-label="Réunion" value={reunion} onChange={e => setReunion(e.target.value)} className={`${selecteur} max-w-[260px]`}>
          <option value="">Toutes les réunions</option>
          {reunions.map(([id, libelle]) => <option key={id} value={id}>{libelle}</option>)}
        </select>
        <select aria-label="Échéance" value={echeance} onChange={e => setEcheance(e.target.value as FiltreEcheance)} className={selecteur}>
          <option value="toutes">Toutes les échéances</option>
          <option value="retard">En retard</option>
          <option value="semaine">Dans les 7 jours</option>
          <option value="sans">Sans échéance</option>
        </select>
        {vue === 'liste' && (
          <>
            <select aria-label="Grouper par" value={groupe} onChange={e => setGroupe(e.target.value as Groupe)} className={selecteur}>
              <option value="statut">Grouper : état</option>
              <option value="responsable">Grouper : responsable</option>
              <option value="reunion">Grouper : réunion</option>
              <option value="aucun">Sans regroupement</option>
            </select>
            <select aria-label="Trier par" value={tri} onChange={e => setTri(e.target.value as Tri)} className={selecteur}>
              <option value="echeance">Trier : échéance</option>
              <option value="reunion">Trier : réunion récente</option>
              <option value="responsable">Trier : responsable</option>
            </select>
            <label className="flex items-center gap-1.5 text-sm text-gray-600">
              <input type="checkbox" checked={masquerFaites} onChange={e => setMasquerFaites(e.target.checked)} /> Masquer les réalisées
            </label>
          </>
        )}
        {filtresActifs && (
          <button type="button" onClick={() => { setRecherche(''); setResponsable(''); setReunion(''); setEcheance('toutes'); }}
            className="text-sm text-gray-500 hover:text-gray-800">✕ Effacer les filtres</button>
        )}
      </div>

      {erreur && <div role="alert" className="rounded-lg bg-red-50 px-4 py-2 text-sm text-[#E74C3C]">{erreur}</div>}
      {modifiable && <datalist id="pj-responsables">{responsables.map(r => <option key={r} value={r} />)}</datalist>}

      {total === 0 && (
        <div className="rounded-2xl border border-dashed border-gray-200 bg-white p-10 text-center text-sm text-gray-400">
          Aucune décision pour l&apos;instant. Elles apparaissent ici dès qu&apos;un relevé en contient.
        </div>
      )}

      {total > 0 && vue === 'tableau' && (
        <div className="grid gap-4 lg:grid-cols-3">
          {COLONNES.map(c => {
            const items = trier(filtrees.filter(d => d.statut === c.statut));
            return (
              <section key={c.statut}
                onDragOver={e => { if (modifiable && glissee) { e.preventDefault(); setSurvol(c.statut); } }}
                onDragLeave={() => setSurvol(s => (s === c.statut ? null : s))}
                onDrop={e => {
                  e.preventDefault();
                  const d = decisions.find(x => x.id === e.dataTransfer.getData('text/plain'));
                  if (d && d.statut !== c.statut) modifier(d, { statut: c.statut });
                  setGlissee(null); setSurvol(null);
                }}
                className={`rounded-2xl p-3 min-h-[160px] transition ${c.fond} ${survol === c.statut ? 'ring-2 ring-[#4A90D9] ring-offset-2' : ''}`}>
                <h3 className={`mb-3 flex items-center gap-2 px-1 text-sm font-bold ${c.texte}`}>
                  <span className={`h-2.5 w-2.5 rounded-full ${c.point}`} />
                  {LIBELLES_STATUT_DECISION[c.statut]}
                  <span className="font-normal text-gray-400">{items.length}</span>
                </h3>
                <div className="space-y-2">
                  {items.map(carte)}
                  {items.length === 0 && <p className="px-1 py-4 text-center text-xs text-gray-400">{modifiable ? 'Glissez une décision ici' : 'Aucune décision'}</p>}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {total > 0 && vue === 'liste' && (
        <div className="overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-sm">
          <table className="w-full">
            <thead className="border-b border-gray-100 text-left text-xs font-semibold uppercase tracking-wide text-gray-400">
              <tr>
                <th className="px-3 py-2 min-w-[260px]">Décision</th>
                <th className="px-3 py-2">◉ État</th>
                <th className="px-3 py-2">👤 Responsable</th>
                <th className="px-3 py-2">📅 Échéance</th>
                <th className="px-3 py-2">↗ Réunion</th>
              </tr>
            </thead>
            {groupes.filter(g => g.items.length > 0 || groupe === 'statut').map(g => (
              <tbody key={g.cle} className="divide-y divide-gray-50 border-b border-gray-100 last:border-0">
                {g.titre && (
                  <tr className="bg-gray-50/60">
                    <td colSpan={5} className="px-3 py-1.5 text-sm font-semibold">
                      <span className="inline-flex items-center gap-2">{g.titre}<span className="font-normal text-gray-400">{g.items.length}</span></span>
                    </td>
                  </tr>
                )}
                {g.items.map(ligne)}
                {g.items.length === 0 && <tr><td colSpan={5} className="px-3 py-2 text-xs text-gray-300">Aucune décision</td></tr>}
              </tbody>
            ))}
          </table>
          {listeVisible.length === 0 && <p className="px-3 py-6 text-center text-sm text-gray-400">Aucune décision ne correspond aux filtres.</p>}
        </div>
      )}
    </div>
  );
}
