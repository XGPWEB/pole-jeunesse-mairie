export const dynamic = 'force-dynamic';
import { redirect } from 'next/navigation';
import { exigerAdminPage } from '@/lib/session';
import { query } from '@/lib/db';
import { todayLocal } from '@/lib/dates';
import PageHeader from '@/components/PageHeader';
import { anneeACloturer, cloturePossible, clotureEnRetard, finConservation, lireAnnee } from '@/lib/annee-scolaire';
import { apercuCloture, purgerArchivesExpirees, CATEGORIES } from '@/lib/cloture-annee';
import AnneesScolairesClient, { type AnneeCloturee } from './AnneesScolairesClient';

/**
 * Administration › Années scolaires : clôture annuelle (archivage puis remise
 * à zéro au 1er septembre) et liste des années archivées. Réservée au compte
 * qui gère les droits.
 */
export default async function AnneesScolairesPage() {
  const session = await exigerAdminPage();
  if (!session.gereDroits) redirect('/admin/dashboard');
  const aujourdhui = todayLocal();
  // Durée de conservation écoulée (registre RGPD) : suppression à la consultation.
  await purgerArchivesExpirees(session.tenant_id, aujourdhui);

  const clotures = await query<any>(`
    SELECT annee, cloturee_le AS "clotureeLe", cloturee_par_nom AS "clotureeParNom", comptes
      FROM annees_scolaires_clotures WHERE tenant_id = $1 ORDER BY annee DESC`, [session.tenant_id]);
  const cloturees: AnneeCloturee[] = clotures.map(c => ({
    annee: c.annee,
    clotureeLe: new Date(c.clotureeLe).toISOString(),
    clotureeParNom: c.clotureeParNom ?? '',
    total: Object.values(c.comptes ?? {}).reduce((s: number, v: any) => s + Number(v), 0),
    suppressionLe: finConservation(lireAnnee(c.annee)!),
  }));

  const candidate = anneeACloturer(aujourdhui);
  const dejaCloturee = cloturees.some(c => c.annee === candidate.annee);
  const apercu = dejaCloturee ? null : await apercuCloture(session.tenant_id, candidate.annee);

  return (
    <div>
      <PageHeader titre="Années scolaires" sousTitre="Du 1er septembre au 31 août · clôture annuelle et archives" />
      <AnneesScolairesClient
        candidate={{
          ...candidate,
          possible: cloturePossible(aujourdhui, candidate),
          enRetard: clotureEnRetard(aujourdhui, candidate),
          dejaCloturee,
        }}
        apercu={apercu ? CATEGORIES.map(c => ({ ...c, nombre: apercu[c.categorie] ?? 0 })) : null}
        cloturees={cloturees}
      />
    </div>
  );
}
