import Link from 'next/link';
import PageHeader from '@/components/PageHeader';
import { BadgeStatutDecision, BadgeStatutReunion } from '@/components/ReunionLecture';
import { getTenantId } from '@/lib/auth';
import { todayLocal } from '@/lib/dates';
import { getSession } from '@/lib/session';
import {
  dateLongue, listerDecisionsSuivies, listerPropositions, listerReunions, reunionsOuvertesAuxPropositions,
  type Reunion,
} from '@/lib/reunions';
import PropositionsAnimateur from './PropositionsAnimateur';

export const dynamic = 'force-dynamic';

function CarteReunion({ r }: { r: Reunion }) {
  const horaire = [r.heureDebut, r.heureFin].filter(Boolean).join(' – ');
  return (
    <Link href={`/animateur/reunions/${r.id}`} className="flex items-center gap-4 px-6 py-4 hover:bg-gray-50">
      <div className="flex-1 min-w-0">
        <p className="font-semibold text-gray-800 truncate">{r.titre}</p>
        <p className="text-xs text-gray-500 first-letter:uppercase">{dateLongue(r.date)}{horaire && ` · ${horaire}`}{r.lieu && ` · ${r.lieu}`}</p>
        <p className="text-xs text-gray-400">{r.nbPoints ?? 0} point(s) à l&apos;ordre du jour{r.statut === 'cloturee' && ` · ${r.nbDecisions ?? 0} décision(s)`}</p>
      </div>
      <BadgeStatutReunion statut={r.statut} />
    </Link>
  );
}

export default async function ReunionsAnimateurPage() {
  const tenant_id = await getTenantId();
  const session = await getSession();
  const today = todayLocal();
  const [reunions, propositions, ouvertes, decisions] = await Promise.all([
    listerReunions(tenant_id, { brouillons: false }),
    listerPropositions(tenant_id, { auteurId: session?.id ?? '' }),
    reunionsOuvertesAuxPropositions(tenant_id, today, { brouillons: false }),
    listerDecisionsSuivies(tenant_id, { brouillons: false, seulementOuvertes: true }),
  ]);
  const prochaines = reunions.filter(r => r.date >= today && r.statut === 'partagee').sort((a, b) => a.date.localeCompare(b.date));
  const archives = reunions.filter(r => !prochaines.includes(r));

  return (
    <div>
      <PageHeader titre="Réunions" sousTitre="Ordres du jour, relevés de décisions et propositions de points" />
      <div className="p-8 grid gap-6 xl:grid-cols-[1fr_380px]">
        <div className="space-y-6 min-w-0">
          <section>
            <h2 className="text-base font-bold text-gray-700 mb-3">Prochaines réunions ({prochaines.length})</h2>
            <div className="bg-white rounded-2xl border border-gray-100 shadow-sm divide-y divide-gray-50 overflow-hidden">
              {prochaines.map(r => <CarteReunion key={r.id} r={r} />)}
              {prochaines.length === 0 && <p className="px-6 py-8 text-center text-sm text-gray-400">Aucun ordre du jour diffusé pour le moment.</p>}
            </div>
          </section>

          {decisions.length > 0 && (
            <section>
              <h2 className="text-base font-bold text-gray-700 mb-3">Décisions en cours de suivi ({decisions.length})</h2>
              <div className="bg-white rounded-2xl border border-gray-100 shadow-sm divide-y divide-gray-50">
                {decisions.map(d => (
                  <div key={d.id} className="px-6 py-3 flex items-start gap-3 text-sm">
                    <div className="flex-1 min-w-0">
                      <p className="text-gray-800 whitespace-pre-line">{d.texte}</p>
                      <p className="text-xs text-gray-400 mt-0.5">
                        {d.responsable && `${d.responsable} · `}
                        {d.echeance && `échéance ${new Date(`${d.echeance}T12:00:00`).toLocaleDateString('fr-FR')} · `}
                        <Link href={`/animateur/reunions/${d.reunionId}`} className="text-[#4A90D9] hover:underline">réunion du {new Date(`${d.reunionDate}T12:00:00`).toLocaleDateString('fr-FR')}</Link>
                      </p>
                    </div>
                    <BadgeStatutDecision statut={d.statut} />
                  </div>
                ))}
              </div>
            </section>
          )}

          <section>
            <h2 className="text-base font-bold text-gray-700 mb-3">Réunions passées ({archives.length})</h2>
            <div className="bg-white rounded-2xl border border-gray-100 shadow-sm divide-y divide-gray-50 overflow-hidden">
              {archives.map(r => <CarteReunion key={r.id} r={r} />)}
              {archives.length === 0 && <p className="px-6 py-8 text-center text-sm text-gray-400">Aucune réunion archivée.</p>}
            </div>
          </section>
        </div>

        <PropositionsAnimateur reunionsOuvertes={ouvertes} propositions={propositions} />
      </div>
    </div>
  );
}
