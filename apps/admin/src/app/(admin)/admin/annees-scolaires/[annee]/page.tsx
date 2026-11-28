export const dynamic = 'force-dynamic';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { exigerAdminPage } from '@/lib/session';
import { query } from '@/lib/db';
import PageHeader from '@/components/PageHeader';
import { clotureArchivee, lireCategorie, syntheseArchive, type Donnees, journaliserConsultation } from '@/lib/archive-annee';
import { CATEGORIES } from '@/lib/cloture-annee';

/**
 * Consultation (lecture seule) d'une année scolaire archivée. Réservée au
 * compte qui gère les droits ; chaque consultation est inscrite au journal
 * d'audit (données de mineurs, archive intermédiaire du registre RGPD).
 */

const ONGLETS = [
  { id: 'synthese', label: 'Synthèse' },
  { id: 'jeunes', label: 'Jeunes' },
  { id: 'activites', label: 'Activités' },
  { id: 'sorties', label: 'Sorties' },
  { id: 'pij', label: 'PIJ' },
  { id: 'projets', label: 'Projets' },
  { id: 'evenements', label: 'Événements et actualités' },
  { id: 'vehicule', label: 'Véhicule' },
] as const;
type Onglet = (typeof ONGLETS)[number]['id'];

const dateFr = (v: unknown) => {
  if (!v || typeof v !== 'string') return '—';
  const d = new Date(v.length === 10 ? `${v}T12:00:00` : v);
  return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleDateString('fr-FR');
};
const txt = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : String(v));

function Tableau({ colonnes, lignes, vide }: { colonnes: string[]; lignes: React.ReactNode[][]; vide: string }) {
  if (lignes.length === 0) return <p className="text-sm text-gray-500">{vide}</p>;
  return (
    <div className="overflow-x-auto rounded-2xl border border-gray-200 bg-white">
      <table className="w-full text-sm">
        <thead className="bg-gray-50 text-left text-gray-600">
          <tr>{colonnes.map(c => <th key={c} className="px-4 py-2 font-semibold whitespace-nowrap">{c}</th>)}</tr>
        </thead>
        <tbody>
          {lignes.map((l, i) => (
            <tr key={i} className="border-t border-gray-100 align-top">
              {l.map((c, j) => <td key={j} className="px-4 py-2">{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function ArchiveAnneePage({ params, searchParams }: {
  params: Promise<{ annee: string }>;
  searchParams: Promise<{ onglet?: string; q?: string }>;
}) {
  const session = await exigerAdminPage();
  if (!session.gereDroits) redirect('/admin/dashboard');
  const { annee } = await params;
  const sp = await searchParams;
  const cloture = await clotureArchivee(session.tenant_id, annee);
  if (!cloture) notFound();
  const onglet: Onglet = (ONGLETS.find(o => o.id === sp.onglet)?.id ?? 'synthese');
  const recherche = (sp.q ?? '').slice(0, 100);

  await journaliserConsultation(session, annee, { onglet, recherche });

  const espaces = new Map((await query<{ id: string; nom: string }>(
    `SELECT id, nom FROM espaces WHERE tenant_id = $1`, [session.tenant_id])).map(e => [e.id, e.nom]));
  const espace = (id: unknown) => (typeof id === 'string' && id ? espaces.get(id) ?? id : '—');
  const lien = (o: Onglet) => `/admin/annees-scolaires/${annee}?onglet=${o}`;
  const lire = (categorie: string) => lireCategorie(session.tenant_id, annee, categorie, { recherche: onglet === 'jeunes' ? recherche : undefined });

  let contenu: React.ReactNode;
  if (onglet === 'synthese') {
    const s = await syntheseArchive(session.tenant_id, annee);
    contenu = (
      <div className="space-y-6">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[
            ['Jeunes', cloture.comptes.jeunes], ['Activités', cloture.comptes.activites],
            ['Sorties', cloture.comptes.sorties], ['Présences « présent »', s.presencesPresent],
            ['Jeunes pointés', s.pointagesJeunes], ['Inscriptions', cloture.comptes.inscriptions],
            ['Accueils PIJ', cloture.comptes.pij_accueils], ['Projets', cloture.comptes.projets],
          ].map(([l, n]) => (
            <div key={String(l)} className="rounded-2xl border border-gray-200 bg-white p-4">
              <p className="text-2xl font-bold text-[#1B3870]">{Number(n ?? 0)}</p>
              <p className="text-xs text-gray-600 mt-1">{l}</p>
            </div>
          ))}
        </div>
        <div>
          <h3 className="text-sm font-semibold text-gray-700 mb-2">Jeunes par espace</h3>
          <Tableau colonnes={['Espace', 'Jeunes']} vide="Aucun jeune dans cette archive."
            lignes={s.jeunesParEspace.map(e => [espace(e.espaceId), <span key="n" className="font-mono">{e.nombre}</span>])} />
        </div>
        <div>
          <h3 className="text-sm font-semibold text-gray-700 mb-2">Contenu de l&apos;archive</h3>
          <Tableau colonnes={['Catégorie', 'Éléments']} vide=""
            lignes={CATEGORIES.map(c => [c.libelle, <span key="n" className="font-mono">{cloture.comptes[c.categorie] ?? 0}</span>])} />
        </div>
      </div>
    );
  } else if (onglet === 'jeunes') {
    const { elements, total } = await lire('jeunes');
    contenu = (
      <div className="space-y-4">
        <form className="flex gap-2" action={`/admin/annees-scolaires/${annee}`}>
          <input type="hidden" name="onglet" value="jeunes" />
          <input name="q" defaultValue={recherche} placeholder="Rechercher un nom ou un prénom" aria-label="Rechercher un jeune"
            className="flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm" />
          <button type="submit" className="rounded-lg bg-[#1B3870] px-4 py-2 text-sm font-semibold text-white">Rechercher</button>
        </form>
        <p className="text-xs text-gray-500">{total} jeune(s){recherche ? ` pour « ${recherche} »` : ''}{total > elements.length ? ` — ${elements.length} affichés, affiner la recherche` : ''}</p>
        <Tableau colonnes={['Nom', 'Prénom', 'Naissance', 'Espace', 'Établissement', 'Classe']} vide="Aucun jeune."
          lignes={elements.map((j: Donnees) => [
            <Link prefetch={false} key="n" href={`/admin/annees-scolaires/${annee}/jeunes/${encodeURIComponent(j.id)}`} className="font-semibold text-[#6B1A6E] underline">{txt(j.nom)}</Link>,
            txt(j.prenom), dateFr(j.date_naissance), espace(j.espace_id), txt(j.etablissement), txt(j.classe),
          ])} />
      </div>
    );
  } else if (onglet === 'activites') {
    const { elements } = await lire('activites');
    contenu = <Tableau colonnes={['Date', 'Activité', 'Espace', 'Horaires', 'Lieu', 'Places']} vide="Aucune activité."
      lignes={elements.map(a => [dateFr(a.date), <strong key="t">{txt(a.titre)}</strong>, espace(a.espace_id),
        a.heure_debut ? `${a.heure_debut}–${txt(a.heure_fin)}` : '—', txt(a.lieu), txt(a.places_total)])} />;
  } else if (onglet === 'sorties') {
    const { elements } = await lire('sorties');
    contenu = <Tableau colonnes={['Date', 'Sortie', 'Destination', 'Transport', 'Animateur', 'Bon de commande']} vide="Aucune sortie."
      lignes={elements.map(s => [dateFr(s.date), <strong key="t">{txt(s.titre)}</strong>, txt(s.lieu_destination), txt(s.transport), txt(s.animateur_nom),
        s.a_bon_commande
          ? <a key="b" className="text-[#6B1A6E] underline" href={`/api/archives/piece?annee=${annee}&categorie=sorties&id=${encodeURIComponent(s.id)}&champ=bon_commande`} target="_blank" rel="noreferrer">Ouvrir</a>
          : '—'])} />;
  } else if (onglet === 'pij') {
    const [acc, dos, rdv] = await Promise.all([lire('pij_accueils'), lire('pij_dossiers'), lire('pij_rdv')]);
    contenu = (
      <div className="space-y-6">
        <section><h3 className="text-sm font-semibold text-gray-700 mb-2">Accueils ({acc.total})</h3>
          <Tableau colonnes={['Date', 'Nom', 'Prénom', 'Commune', 'Objet', 'Suivi']} vide="Aucun accueil."
            lignes={acc.elements.map(a => [dateFr(a.date_visite), txt(a.nom), txt(a.prenom), txt(a.commune),
              Array.isArray(a.objets) ? a.objets.join(', ') : txt(a.objets), txt(a.suivi)])} /></section>
        <section><h3 className="text-sm font-semibold text-gray-700 mb-2">Dossiers ({dos.total})</h3>
          <Tableau colonnes={['Type', 'Nom', 'Prénom', 'Objet', 'Organisme', 'Heures', 'État']} vide="Aucun dossier."
            lignes={dos.elements.map(d => [txt(d.type), txt(d.nom), txt(d.prenom), txt(d.objet), txt(d.organisme),
              d.heures_a_realiser ? `${txt(d.heures_realisees)} / ${d.heures_a_realiser}` : '—', txt(d.etat)])} /></section>
        <section><h3 className="text-sm font-semibold text-gray-700 mb-2">Rendez-vous ({rdv.total})</h3>
          <Tableau colonnes={['Date', 'Heure', 'Nom', 'Prénom', 'Objet', 'Statut']} vide="Aucun rendez-vous."
            lignes={rdv.elements.map(r => [dateFr(r.date), txt(r.heure), txt(r.nom), txt(r.prenom), txt(r.objet), txt(r.statut)])} /></section>
      </div>
    );
  } else if (onglet === 'projets') {
    const { elements } = await lire('projets');
    contenu = <Tableau colonnes={['Projet', 'Animateur', 'Espace', 'Statut', 'Dépôt', 'Objectifs']} vide="Aucun projet."
      lignes={elements.map(p => [<strong key="t">{txt(p.titre)}</strong>, txt(p.animateur_nom), espace(p.espace_id), txt(p.statut),
        dateFr(p.date_depot), <span key="o" className="text-xs text-gray-600">{txt(p.objectifs_synthetiques)}</span>])} />;
  } else if (onglet === 'evenements') {
    const [ev, ac] = await Promise.all([lire('evenements'), lire('actualites')]);
    contenu = (
      <div className="space-y-6">
        <section><h3 className="text-sm font-semibold text-gray-700 mb-2">Événements ({ev.total})</h3>
          <Tableau colonnes={['Date', 'Événement', 'Lieu', 'Horaires']} vide="Aucun événement."
            lignes={ev.elements.map(e => [dateFr(e.date), <strong key="t">{txt(e.titre)}</strong>, txt(e.lieu),
              e.heure_debut ? `${e.heure_debut}–${txt(e.heure_fin)}` : '—'])} /></section>
        <section><h3 className="text-sm font-semibold text-gray-700 mb-2">Actualités ({ac.total})</h3>
          <Tableau colonnes={['Date', 'Titre', 'Catégorie', 'Auteur']} vide="Aucune actualité."
            lignes={ac.elements.map(a => [dateFr(a.date), <strong key="t">{txt(a.titre)}</strong>, txt(a.categorie), txt(a.auteur)])} /></section>
      </div>
    );
  } else {
    const { elements } = await lire('reservations_vehicules');
    contenu = <Tableau colonnes={['Du', 'Au', 'Animateur', 'Motif', 'Destination', 'Statut']} vide="Aucune réservation."
      lignes={elements.map(r => [dateFr(r.date_debut), dateFr(r.date_fin), txt(r.animateur_nom), txt(r.motif), txt(r.destination), txt(r.statut)])} />;
  }

  return (
    <div>
      <PageHeader titre={`Archive ${annee}`}
        sousTitre={`Lecture seule · clôturée le ${dateFr(cloture.clotureeLe)}${cloture.clotureeParNom ? ` par ${cloture.clotureeParNom}` : ''}`} />
      <div className="p-8 space-y-6 max-w-6xl">
        <Link prefetch={false} href="/admin/annees-scolaires" className="text-sm text-[#6B1A6E] underline">← Années scolaires</Link>
        <nav aria-label="Rubriques de l'archive" className="flex flex-wrap gap-2">
          {ONGLETS.map(o => (
            <Link prefetch={false} key={o.id} href={lien(o.id)} aria-current={o.id === onglet ? 'page' : undefined}
              className={`rounded-full px-4 py-1.5 text-sm font-semibold border ${o.id === onglet ? 'bg-[#1B3870] text-white border-[#1B3870]' : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'}`}>
              {o.label}
            </Link>
          ))}
        </nav>
        {contenu}
      </div>
    </div>
  );
}
