'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { cloturerAnneeAction, type ResultatCloture } from './actions';

export interface AnneeCloturee {
  annee: string;
  clotureeLe: string;
  clotureeParNom: string;
  total: number;
  suppressionLe: string;
}

interface Props {
  candidate: { annee: string; debut: string; fin: string; limite: string; possible: boolean; enRetard: boolean; dejaCloturee: boolean };
  apercu: { categorie: string; libelle: string; nombre: number }[] | null;
  cloturees: AnneeCloturee[];
}

const dateFr = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });

export default function AnneesScolairesClient({ candidate, apercu, cloturees }: Props) {
  const [confirmation, setConfirmation] = useState('');
  const [motDePasse, setMotDePasse] = useState('');
  const [resultat, setResultat] = useState<ResultatCloture | null>(null);
  const [enCours, demarrer] = useTransition();
  const total = (apercu ?? []).reduce((s, c) => s + c.nombre, 0);
  const pret = confirmation.trim() === candidate.annee && motDePasse !== '' && !enCours;

  const cloturer = () => demarrer(async () => {
    setResultat(await cloturerAnneeAction({ annee: candidate.annee, confirmation, motDePasse }));
    setMotDePasse('');
  });

  return (
    <div className="p-8 space-y-8 max-w-4xl">
      {resultat?.success && (
        <div role="status" className="rounded-2xl border border-green-200 bg-green-50 p-5 text-sm text-green-900">
          <p className="font-bold">Année {resultat.annee} clôturée.</p>
          <p className="mt-1">
            {Object.values(resultat.comptes).reduce((s, v) => s + v, 0)} élément(s) archivé(s) puis retiré(s) de l&apos;application.
            Sauvegarde faite juste avant : <span className="font-mono">{resultat.sauvegarde}</span>
          </p>
        </div>
      )}

      {!candidate.dejaCloturee && !resultat?.success && (
        <section className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm space-y-5">
          <div>
            <h2 className="text-lg font-bold text-[#1B3870]">Clôturer l&apos;année {candidate.annee}</h2>
            <p className="text-sm text-gray-600 mt-1">
              Du {dateFr(candidate.debut)} au {dateFr(candidate.fin)}. Tout ce qui est daté avant le {dateFr(candidate.limite)} est
              <strong> copié dans l&apos;archive de l&apos;année</strong>, puis <strong>retiré de l&apos;application</strong>.
              Ce qui est déjà prévu pour la rentrée (daté à partir du {dateFr(candidate.limite)}) reste en place.
            </p>
          </div>

          {!candidate.possible && (
            <p className="rounded-xl bg-gray-50 border border-gray-200 p-4 text-sm text-gray-700">
              La clôture de {candidate.annee} sera possible à partir du 15 août.
            </p>
          )}
          {candidate.enRetard && (
            <p className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-900">
              ⚠️ La rentrée a commencé : les fiches jeunes créées avant le {dateFr(candidate.limite)} seront archivées,
              y compris leurs inscriptions et pointages de septembre. Les jeunes inscrits depuis la rentrée restent en place.
            </p>
          )}

          {apercu && (
            <div>
              <h3 className="text-sm font-semibold text-gray-700 mb-2">Ce qui sera archivé puis retiré ({total} élément(s))</h3>
              <table className="w-full text-sm">
                <tbody>
                  {apercu.map(c => (
                    <tr key={c.categorie} className="border-t border-gray-100">
                      <td className="py-1.5 text-gray-700">{c.libelle}</td>
                      <td className="py-1.5 text-right font-mono text-gray-900">{c.nombre}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-xs text-gray-500 mt-2">
                Jamais touchés : comptes de l&apos;équipe, espaces, paramètres, thème, textes RGPD, congés et récupérations.
              </p>
            </div>
          )}

          <div className="rounded-xl bg-blue-50 border border-blue-200 p-4 text-sm text-blue-900 space-y-1">
            <p className="font-semibold">Avant de clôturer</p>
            <p>1. Exporter le bilan CAF de l&apos;année : les statistiques repartent ensuite de zéro. <Link prefetch={false} href="/admin/statistiques" className="underline">Statistiques</Link></p>
            <p>2. Une sauvegarde complète de la base est faite automatiquement juste avant la clôture.</p>
          </div>

          {candidate.possible && (
            <div className="space-y-3">
              <label className="block text-sm">
                <span className="text-gray-700">Tapez <strong className="font-mono">{candidate.annee}</strong> pour confirmer</span>
                <input value={confirmation} onChange={e => setConfirmation(e.target.value)} autoComplete="off"
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-mono" />
              </label>
              <label className="block text-sm">
                <span className="text-gray-700">Votre mot de passe</span>
                <input type="password" value={motDePasse} onChange={e => setMotDePasse(e.target.value)} autoComplete="current-password"
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
              </label>
              {resultat && !resultat.success && (
                <p role="alert" className="text-sm text-red-700">{resultat.error}</p>
              )}
              <button type="button" onClick={cloturer} disabled={!pret}
                className="rounded-xl bg-[#E74C3C] px-5 py-2.5 text-sm font-bold text-white disabled:opacity-40">
                {enCours ? 'Clôture en cours…' : `Clôturer l'année ${candidate.annee}`}
              </button>
            </div>
          )}
        </section>
      )}

      {candidate.dejaCloturee && !resultat?.success && (
        <p className="rounded-2xl border border-gray-200 bg-white p-5 text-sm text-gray-700">
          L&apos;année {candidate.annee} est clôturée. La prochaine clôture sera proposée à partir du 15 août.
        </p>
      )}

      <section>
        <h2 className="text-lg font-bold text-[#1B3870] mb-3">Années archivées</h2>
        {cloturees.length === 0 ? (
          <p className="text-sm text-gray-500">Aucune année clôturée pour l&apos;instant.</p>
        ) : (
          <table className="w-full text-sm bg-white rounded-2xl border border-gray-200 overflow-hidden">
            <thead className="bg-gray-50 text-left text-gray-600">
              <tr><th className="px-4 py-2">Année</th><th className="px-4 py-2">Clôturée le</th><th className="px-4 py-2">Par</th>
                <th className="px-4 py-2 text-right">Éléments</th><th className="px-4 py-2">Supprimée le</th></tr>
            </thead>
            <tbody>
              {cloturees.map(c => (
                <tr key={c.annee} className="border-t border-gray-100">
                  <td className="px-4 py-2 font-semibold">
                    <Link prefetch={false} href={`/admin/annees-scolaires/${c.annee}`} className="text-[#6B1A6E] underline">{c.annee}</Link>
                  </td>
                  <td className="px-4 py-2">{dateFr(c.clotureeLe)}</td>
                  <td className="px-4 py-2">{c.clotureeParNom}</td>
                  <td className="px-4 py-2 text-right font-mono">{c.total}</td>
                  <td className="px-4 py-2 text-gray-500">{dateFr(c.suppressionLe)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="text-xs text-gray-500 mt-2">
          Chaque archive est supprimée automatiquement 5 ans après la fin de son année (registre RGPD : 3 ans, puis 2 ans d&apos;archive intermédiaire).
        </p>
      </section>
    </div>
  );
}
