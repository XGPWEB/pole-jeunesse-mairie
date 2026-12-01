import Link from 'next/link';
import PageHeader from '@/components/PageHeader';
import { getTenantId } from '@/lib/auth';
import { listerDecisionsSuivies, listerPropositions, listerReunions } from '@/lib/reunions';
import ReunionsAdminClient from './ReunionsAdminClient';

export const dynamic = 'force-dynamic';

export default async function AdminReunionsPage({ searchParams }: { searchParams: Promise<{ onglet?: string }> }) {
  const { onglet } = await searchParams;
  const tenant_id = await getTenantId();
  const [reunions, propositions, decisions] = await Promise.all([
    listerReunions(tenant_id, { brouillons: true }),
    listerPropositions(tenant_id),
    listerDecisionsSuivies(tenant_id, { brouillons: true }),
  ]);
  const enAttente = propositions.filter(p => p.statut === 'proposee').length;
  const ouvertes = decisions.filter(d => d.statut !== 'fait').length;

  return (
    <div>
      <PageHeader
        titre="Réunions"
        sousTitre={`${reunions.length} réunion(s) · ${enAttente} idée(s) de l'équipe en attente · ${ouvertes} décision(s) à suivre`}
        action={
          <Link href="/admin/reunions/nouvelle" className="px-4 py-2 rounded-lg text-sm font-semibold bg-[#1B3A6B] text-white hover:bg-[#15305a]">
            + Nouvelle réunion
          </Link>
        }
      />
      <ReunionsAdminClient ongletInitial={onglet === 'idees' || onglet === 'suivi' ? onglet : 'reunions'} reunions={reunions} propositions={propositions} decisions={decisions} />
    </div>
  );
}
