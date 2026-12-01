'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { LIBELLES_STATUT_PROPOSITION, type Proposition, type Reunion } from '@/lib/reunions-regles';

/**
 * Proposer un point pour l'ordre du jour d'une prochaine réunion, et suivre
 * ce que sont devenues ses propositions.
 */

const champ = 'w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#4A90D9]/40 focus:border-[#4A90D9]';
const dateCourte = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
const COULEURS: Record<Proposition['statut'], string> = {
  proposee: 'bg-amber-50 text-[#B7791F]', retenue: 'bg-green-50 text-[#27AE60]', ecartee: 'bg-gray-100 text-gray-500',
};

interface Props {
  reunionsOuvertes: Pick<Reunion, 'id' | 'titre' | 'date'>[];
  propositions: Proposition[];
  /** Réunion présélectionnée (page d'une réunion) ; la liste n'est alors pas affichée. */
  reunionFixe?: string;
}

export default function PropositionsAnimateur({ reunionsOuvertes, propositions: init, reunionFixe }: Props) {
  const router = useRouter();
  const [propositions, setPropositions] = useState(init);
  const [titre, setTitre] = useState('');
  const [details, setDetails] = useState('');
  const [reunionId, setReunionId] = useState(reunionFixe ?? '');
  const [envoi, setEnvoi] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'erreur'; texte: string } | null>(null);

  async function envoyer(e: React.FormEvent) {
    e.preventDefault();
    setEnvoi(true); setMessage(null);
    try {
      const res = await fetch('/api/reunions/propositions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ titre, details, reunionId: reunionId || null }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) { setMessage({ type: 'erreur', texte: data.error ?? 'Envoi impossible.' }); return; }
      setPropositions(data.propositions);
      setTitre(''); setDetails('');
      setMessage({ type: 'ok', texte: "Merci ! Votre idée a été transmise à l'administration." });
      router.refresh();
    } catch {
      setMessage({ type: 'erreur', texte: 'Le serveur ne répond pas. Réessayez.' });
    } finally {
      setEnvoi(false);
    }
  }

  async function retirer(p: Proposition) {
    if (!confirm(`Retirer votre proposition « ${p.titre} » ?`)) return;
    const res = await fetch(`/api/reunions/propositions?id=${encodeURIComponent(p.id)}`, { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.success) setPropositions(data.propositions);
    else setMessage({ type: 'erreur', texte: data.error ?? 'Retrait impossible.' });
  }

  const visibles = reunionFixe ? propositions.filter(p => p.reunionId === reunionFixe) : propositions;

  return (
    <div className="space-y-4">
      <form onSubmit={envoyer} className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6 space-y-3">
        <h2 className="text-base font-bold text-gray-800">Proposer un point à l&apos;ordre du jour</h2>
        <p className="text-xs text-gray-500">Un sujet à aborder, une question, un retour d&apos;expérience… L&apos;administration décide de l&apos;inscrire à l&apos;ordre du jour.</p>
        <div>
          <label htmlFor="prop-titre" className="block text-xs font-semibold text-gray-600 mb-1">Sujet *</label>
          <input id="prop-titre" required maxLength={200} className={champ} value={titre} onChange={e => setTitre(e.target.value)} />
        </div>
        <div>
          <label htmlFor="prop-details" className="block text-xs font-semibold text-gray-600 mb-1">Précisions</label>
          <textarea id="prop-details" rows={3} maxLength={4000} className={champ} value={details} onChange={e => setDetails(e.target.value)} />
        </div>
        {!reunionFixe && (
          <div>
            <label htmlFor="prop-reunion" className="block text-xs font-semibold text-gray-600 mb-1">Pour la réunion</label>
            <select id="prop-reunion" className={champ} value={reunionId} onChange={e => setReunionId(e.target.value)}>
              <option value="">La prochaine réunion (date à venir)</option>
              {reunionsOuvertes.map(r => <option key={r.id} value={r.id}>{dateCourte(r.date)} — {r.titre}</option>)}
            </select>
          </div>
        )}
        {message && (
          <p role={message.type === 'erreur' ? 'alert' : 'status'} className={`text-sm ${message.type === 'erreur' ? 'text-[#E74C3C]' : 'text-[#27AE60]'}`}>{message.texte}</p>
        )}
        <button type="submit" disabled={envoi || !titre.trim()} className="px-4 py-2 rounded-lg text-sm font-semibold bg-[#6B1A6E] text-white hover:bg-[#5a1660] disabled:opacity-50">
          {envoi ? 'Envoi…' : 'Envoyer ma proposition'}
        </button>
      </form>

      {visibles.length > 0 && (
        <section className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6">
          <h2 className="text-base font-bold text-gray-800 mb-3">Mes propositions</h2>
          <ul className="divide-y divide-gray-50">
            {visibles.map(p => (
              <li key={p.id} className="py-3 flex items-start gap-3">
                <span className={`shrink-0 px-2 py-0.5 rounded-full text-xs font-semibold ${COULEURS[p.statut]}`}>{LIBELLES_STATUT_PROPOSITION[p.statut]}</span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-gray-800">{p.titre}</p>
                  {p.statut === 'retenue' && p.reunionDate && <p className="text-xs text-gray-500">Inscrite à l&apos;ordre du jour du {dateCourte(p.reunionDate)}</p>}
                  {p.statut === 'proposee' && p.reunionDate && <p className="text-xs text-gray-500">Pour la réunion du {dateCourte(p.reunionDate)}</p>}
                  {p.reponse && <p className="text-xs text-gray-500 italic mt-0.5">Réponse : {p.reponse}</p>}
                </div>
                {p.statut === 'proposee' && (
                  <button onClick={() => retirer(p)} className="text-xs text-gray-400 hover:text-[#E74C3C]">Retirer</button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
