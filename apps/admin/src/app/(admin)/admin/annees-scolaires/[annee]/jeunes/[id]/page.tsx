export const dynamic = 'force-dynamic';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { exigerAdminPage } from '@/lib/session';
import { query } from '@/lib/db';
import PageHeader from '@/components/PageHeader';
import { clotureArchivee, jeuneArchive, type Donnees, journaliserConsultation } from '@/lib/archive-annee';

/**
 * Fiche d'un jeune archivé (lecture seule) : identité, autorisations,
 * renseignements sanitaires, contacts, inscriptions, présences, pointages et
 * sorties de l'année. Consultation inscrite au journal d'audit.
 */

const dateFr = (v: unknown) => {
  if (!v || typeof v !== 'string') return '—';
  const d = new Date(v.length === 10 ? `${v}T12:00:00` : v);
  return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleDateString('fr-FR');
};
const txt = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : String(v));
const ouiNon = (v: unknown) => (v === true ? 'Oui' : v === false ? 'Non' : '—');
const liste = (v: unknown) => {
  if (Array.isArray(v)) {
    const items = v.map(x => (typeof x === 'string' ? x : x && typeof x === 'object' ? Object.values(x).filter(Boolean).join(' — ') : String(x))).filter(Boolean);
    return items.length ? items.join(' ; ') : '—';
  }
  return txt(v);
};

function Bloc({ titre, champs }: { titre: string; champs: [string, React.ReactNode][] }) {
  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-5">
      <h2 className="text-sm font-bold text-[#1B3870] mb-3">{titre}</h2>
      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-sm">
        {champs.map(([l, v]) => (
          <div key={l}><dt className="text-gray-500">{l}</dt><dd className="text-gray-900">{v}</dd></div>
        ))}
      </dl>
    </section>
  );
}

function Liste({ titre, colonnes, lignes }: { titre: string; colonnes: string[]; lignes: React.ReactNode[][] }) {
  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-5">
      <h2 className="text-sm font-bold text-[#1B3870] mb-3">{titre} ({lignes.length})</h2>
      {lignes.length === 0 ? <p className="text-sm text-gray-500">Aucun.</p> : (
        <table className="w-full text-sm">
          <thead className="text-left text-gray-600"><tr>{colonnes.map(c => <th key={c} className="py-1.5 pr-4 font-semibold">{c}</th>)}</tr></thead>
          <tbody>{lignes.map((l, i) => <tr key={i} className="border-t border-gray-100">{l.map((c, j) => <td key={j} className="py-1.5 pr-4">{c}</td>)}</tr>)}</tbody>
        </table>
      )}
    </section>
  );
}

export default async function JeuneArchivePage({ params }: { params: Promise<{ annee: string; id: string }> }) {
  const session = await exigerAdminPage();
  if (!session.gereDroits) redirect('/admin/dashboard');
  const { annee, id: idBrut } = await params;
  const id = decodeURIComponent(idBrut);
  if (!(await clotureArchivee(session.tenant_id, annee))) notFound();
  const fiche = await jeuneArchive(session.tenant_id, annee, id);
  if (!fiche) notFound();

  await journaliserConsultation(session, annee, { jeune: id });

  const j: Donnees = fiche.jeune;
  const espaceNom = j.espace_id
    ? (await query<{ nom: string }>(`SELECT nom FROM espaces WHERE id = $1 AND tenant_id = $2`, [j.espace_id, session.tenant_id]))[0]?.nom ?? j.espace_id
    : '—';
  const piece = (champ: 'fiche_agora' | 'fiche_sante', libelle: string) => (j[`a_${champ}`]
    ? <a className="text-[#6B1A6E] underline" target="_blank" rel="noreferrer"
        href={`/api/archives/piece?annee=${annee}&categorie=jeunes&id=${encodeURIComponent(id)}&champ=${champ}`}>Ouvrir {libelle}</a>
    : '—');

  return (
    <div>
      <PageHeader titre={`${txt(j.prenom)} ${txt(j.nom)}`} sousTitre={`Fiche archivée · année ${annee} · lecture seule`} />
      <div className="p-8 space-y-5 max-w-5xl">
        <Link prefetch={false} href={`/admin/annees-scolaires/${annee}?onglet=jeunes`} className="text-sm text-[#6B1A6E] underline">← Jeunes de l&apos;archive {annee}</Link>

        <Bloc titre="Identité" champs={[
          ['Nom', txt(j.nom)], ['Prénom', txt(j.prenom)], ['Date de naissance', dateFr(j.date_naissance)],
          ['Lieu de naissance', txt(j.lieu_naissance)], ['Sexe', txt(j.sexe)], ['Adresse', txt(j.adresse)],
          ['Espace', espaceNom], ['Secteur', txt(j.secteur)], ['Établissement', txt(j.etablissement)], ['Classe', txt(j.classe)],
          ['Fiche créée le', dateFr(j.created_at)], ['Observations', txt(j.observations)],
        ]} />

        <Bloc titre="Autorisations" champs={[
          ['Sortie', ouiNon(j.autorisation_sortie)], ['Photo', ouiNon(j.autorisation_photo)],
          ['Soins bénins', ouiNon(j.autorisation_soins_benins)], ['Mesures d\'urgence', ouiNon(j.autorisation_mesures_urgence)],
          ['Sortir seul', ouiNon(j.autorisation_sortir_seul)], ['Sortir accompagné', ouiNon(j.autorisation_sortir_accompagne)],
        ]} />

        <Bloc titre="Renseignements sanitaires" champs={[
          ['Régimes', liste(j.regimes)], ['Maladies', liste(j.maladies)], ['Allergies', liste(j.allergies)],
          ['Vaccins', liste(j.vaccins)], ['Médecin', [j.medecin_nom, j.medecin_telephone].filter(Boolean).join(' — ') || '—'],
          ['Assurance', [j.assurance_compagnie, j.assurance_police].filter(Boolean).join(' — ') || '—'],
          ['Hospitalisation', [j.hospitalisation, j.lieu_hospitalisation].filter(Boolean).join(' — ') || '—'],
          ['Fiche AGORA', piece('fiche_agora', 'la fiche AGORA')], ['Fiche santé', piece('fiche_sante', 'la fiche santé')],
        ]} />

        <Liste titre="Contacts" colonnes={['Nom', 'Lien', 'Téléphone', 'E-mail']}
          lignes={fiche.contacts.map(c => [txt(c.nom), txt(c.lien), txt(c.telephone), txt(c.email)])} />
        <Liste titre="Inscriptions" colonnes={['Activité', 'Inscrit le', 'Statut']}
          lignes={fiche.inscriptions.map(i => [txt(i.activite_titre), dateFr(i.date_inscription), txt(i.statut)])} />
        <Liste titre="Présences" colonnes={['Date', 'Activité', 'Statut']}
          lignes={fiche.presences.map(p => [dateFr(p.date), txt(p.activite_titre), txt(p.statut)])} />
        <Liste titre="Pointages" colonnes={['Date', 'Arrivée', 'Sortie', 'Activité']}
          lignes={fiche.pointages.map(p => [dateFr(p.date), txt(p.heure_arrivee), txt(p.heure_sortie), txt(p.activite_titre)])} />
        <Liste titre="Sorties" colonnes={['Date', 'Sortie', 'Destination', 'Statut']}
          lignes={fiche.sorties.map(s => [dateFr(s.date), txt(s.titre), txt(s.destination), s.en_attente ? 'Liste d\'attente' : 'Inscrit'])} />
      </div>
    </div>
  );
}
