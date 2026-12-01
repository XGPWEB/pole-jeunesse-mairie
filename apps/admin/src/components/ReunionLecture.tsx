import {
  dateLongue, LIBELLES_STATUT_DECISION, LIBELLES_STATUT_REUNION,
  type Decision, type ReunionComplete, type StatutDecision, type StatutReunion,
} from '@/lib/reunions-regles';

/**
 * Lecture d'une réunion : ordre du jour, puis (une fois le relevé diffusé)
 * ce qui s'est dit et les décisions, point par point.
 */

export const COULEUR_STATUT_REUNION: Record<StatutReunion, string> = {
  brouillon: 'bg-gray-100 text-gray-600',
  partagee: 'bg-blue-50 text-[#1B3A6B]',
  cloturee: 'bg-green-50 text-[#27AE60]',
};
export const COULEUR_STATUT_DECISION: Record<StatutDecision, string> = {
  a_faire: 'bg-amber-50 text-[#B7791F]',
  en_cours: 'bg-blue-50 text-[#1B3A6B]',
  fait: 'bg-green-50 text-[#27AE60]',
};

export function BadgeStatutReunion({ statut }: { statut: StatutReunion }) {
  return <span className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-semibold ${COULEUR_STATUT_REUNION[statut]}`}>{LIBELLES_STATUT_REUNION[statut]}</span>;
}
export function BadgeStatutDecision({ statut }: { statut: StatutDecision }) {
  return <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-semibold ${COULEUR_STATUT_DECISION[statut]}`}>{LIBELLES_STATUT_DECISION[statut]}</span>;
}

function Paragraphes({ texte, className = '' }: { texte: string; className?: string }) {
  if (!texte) return null;
  return <p className={`whitespace-pre-line ${className}`}>{texte}</p>;
}

function ListeDecisions({ decisions }: { decisions: Decision[] }) {
  if (decisions.length === 0) return null;
  return (
    <ul className="mt-2 space-y-2">
      {decisions.map(d => (
        <li key={d.id} className="flex items-start gap-3 rounded-lg border border-gray-100 bg-gray-50 px-3 py-2">
          <span className="mt-0.5 text-[#27AE60] font-bold" aria-hidden="true">✓</span>
          <div className="flex-1 text-sm">
            <Paragraphes texte={d.texte} className="text-gray-800 font-medium" />
            <p className="text-xs text-gray-500 mt-1 flex flex-wrap gap-x-3">
              {d.responsable && <span>Responsable : {d.responsable}</span>}
              {d.echeance && <span>Échéance : {new Date(`${d.echeance}T12:00:00`).toLocaleDateString('fr-FR')}</span>}
            </p>
          </div>
          <BadgeStatutDecision statut={d.statut} />
        </li>
      ))}
    </ul>
  );
}

export default function ReunionLecture({ reunion }: { reunion: ReunionComplete }) {
  const releve = reunion.statut === 'cloturee';
  const horaire = [reunion.heureDebut, reunion.heureFin].filter(Boolean).join(' – ');
  const decisionsGenerales = reunion.decisions.filter(d => !d.pointId || !reunion.points.some(p => p.id === d.pointId));
  const dureeTotale = reunion.points.reduce((t, p) => t + (p.dureeMinutes ?? 0), 0);

  return (
    <div className="space-y-6">
      <section className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-extrabold text-gray-900">{reunion.titre}</h2>
            <p className="text-sm text-gray-500 mt-1 first-letter:uppercase">
              {dateLongue(reunion.date)}{horaire && ` · ${horaire}`}{reunion.lieu && ` · ${reunion.lieu}`}
            </p>
          </div>
          <BadgeStatutReunion statut={reunion.statut} />
        </div>
        {releve && (reunion.presents || reunion.excuses) && (
          <dl className="mt-4 grid gap-3 sm:grid-cols-2 text-sm">
            {reunion.presents && <div><dt className="font-semibold text-gray-700">Présents</dt><dd className="text-gray-600 whitespace-pre-line">{reunion.presents}</dd></div>}
            {reunion.excuses && <div><dt className="font-semibold text-gray-700">Excusés</dt><dd className="text-gray-600 whitespace-pre-line">{reunion.excuses}</dd></div>}
          </dl>
        )}
      </section>

      <section className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6">
        <div className="flex items-baseline justify-between gap-3 mb-4">
          <h3 className="text-base font-bold text-gray-800">{releve ? 'Relevé de décisions' : 'Ordre du jour'}</h3>
          {!releve && dureeTotale > 0 && <span className="text-xs text-gray-400">Durée prévue : {dureeTotale} min</span>}
        </div>
        {reunion.points.length === 0 && <p className="text-sm text-gray-400">Aucun point à l&apos;ordre du jour.</p>}
        <ol className="space-y-5">
          {reunion.points.map((p, i) => (
            <li key={p.id} className="flex gap-4">
              <span className="w-7 h-7 shrink-0 rounded-full bg-[#1B3A6B] text-white text-sm font-bold flex items-center justify-center">{i + 1}</span>
              <div className="flex-1 min-w-0">
                <p className="font-semibold text-gray-900">{p.titre}</p>
                <p className="text-xs text-gray-400 mt-0.5 flex flex-wrap gap-x-3">
                  {p.porteur && <span>Porté par {p.porteur}</span>}
                  {p.dureeMinutes && <span>{p.dureeMinutes} min</span>}
                  {p.propositionId && <span>Proposé par l&apos;équipe</span>}
                </p>
                <Paragraphes texte={p.details} className="text-sm text-gray-600 mt-1" />
                {releve && p.compteRendu && (
                  <div className="mt-2 border-l-2 border-[#4A90D9] pl-3">
                    <p className="text-xs font-semibold uppercase tracking-wide text-[#4A90D9]">Ce qui s&apos;est dit</p>
                    <Paragraphes texte={p.compteRendu} className="text-sm text-gray-700 mt-0.5" />
                  </div>
                )}
                {releve && <ListeDecisions decisions={reunion.decisions.filter(d => d.pointId === p.id)} />}
              </div>
            </li>
          ))}
        </ol>
      </section>

      {releve && (decisionsGenerales.length > 0 || reunion.notes) && (
        <section className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6">
          <h3 className="text-base font-bold text-gray-800">Autres décisions et remarques</h3>
          <Paragraphes texte={reunion.notes} className="text-sm text-gray-700 mt-2" />
          <ListeDecisions decisions={decisionsGenerales} />
        </section>
      )}
    </div>
  );
}
