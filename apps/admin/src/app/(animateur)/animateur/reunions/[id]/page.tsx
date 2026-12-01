import Link from 'next/link';
import { notFound } from 'next/navigation';
import PageHeader from '@/components/PageHeader';
import ReunionLecture from '@/components/ReunionLecture';
import { getTenantId } from '@/lib/auth';
import { todayLocal } from '@/lib/dates';
import { getSession } from '@/lib/session';
import { lireReunion, listerPropositions } from '@/lib/reunions';
import PropositionsAnimateur from '../PropositionsAnimateur';

export const dynamic = 'force-dynamic';

export default async function ReunionAnimateurPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const tenant_id = await getTenantId();
  const session = await getSession();
  const [reunion, propositions] = await Promise.all([
    lireReunion(tenant_id, id, { brouillons: false }),
    listerPropositions(tenant_id, { auteurId: session?.id ?? '' }),
  ]);
  if (!reunion) notFound();
  const ouverte = reunion.statut === 'partagee' && reunion.date >= todayLocal();

  return (
    <div>
      <PageHeader titre={reunion.titre} sousTitre={reunion.statut === 'cloturee' ? 'Relevé de décisions' : 'Ordre du jour'} />
      <div className="p-8 space-y-6">
        <Link href="/animateur/reunions" className="text-sm text-gray-500 hover:text-gray-800">← Toutes les réunions</Link>
        <div className={`grid gap-6 ${ouverte ? 'xl:grid-cols-[1fr_380px]' : ''}`}>
          <div className="min-w-0 max-w-4xl"><ReunionLecture reunion={reunion} /></div>
          {ouverte && (
            <PropositionsAnimateur reunionsOuvertes={[reunion]} propositions={propositions} reunionFixe={reunion.id} />
          )}
        </div>
      </div>
    </div>
  );
}
