import { notFound } from 'next/navigation';
import PageHeader from '@/components/PageHeader';
import { getTenantId } from '@/lib/auth';
import { lireReunion, listerPropositions } from '@/lib/reunions';
import ReunionEditeur from '../ReunionEditeur';

export const dynamic = 'force-dynamic';

export default async function ReunionAdminPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const tenant_id = await getTenantId();
  const [reunion, propositions] = await Promise.all([
    lireReunion(tenant_id, id, { brouillons: true }),
    listerPropositions(tenant_id),
  ]);
  if (!reunion) notFound();
  return (
    <div>
      <PageHeader titre={reunion.titre} sousTitre="Ordre du jour et relevé de décisions" />
      <ReunionEditeur key={reunion.id} initiale={reunion} propositions={propositions} />
    </div>
  );
}
