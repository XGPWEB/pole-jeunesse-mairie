import PageHeader from '@/components/PageHeader';
import { getTenantId } from '@/lib/auth';
import { listerPropositions } from '@/lib/reunions';
import ReunionEditeur from '../ReunionEditeur';

export const dynamic = 'force-dynamic';

export default async function NouvelleReunionPage() {
  const tenant_id = await getTenantId();
  const propositions = await listerPropositions(tenant_id);
  return (
    <div>
      <PageHeader titre="Nouvelle réunion" sousTitre="Préparez l'ordre du jour, puis diffusez-le à l'équipe." />
      <ReunionEditeur initiale={null} propositions={propositions} />
    </div>
  );
}
