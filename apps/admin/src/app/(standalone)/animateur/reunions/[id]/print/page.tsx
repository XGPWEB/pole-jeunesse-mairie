export const dynamic = 'force-dynamic';
import { notFound } from 'next/navigation';
import { getTenantId } from '@/lib/auth';
import { getSession } from '@/lib/session';
import { lireReunion } from '@/lib/reunions';
import { dateLongue, LIBELLES_STATUT_DECISION, type Decision } from '@/lib/reunions-regles';
import PrintButton from '../../../projets/[id]/print/PrintButton';

/**
 * Mise en page imprimable d'une réunion (« Imprimer / Enregistrer en PDF ») :
 *   ?doc=odj    → ordre du jour ;
 *   ?doc=releve → relevé de décisions.
 * Même présentation que les fiches projet et sortie. Partagée par l'admin
 * (le proxy laisse passer les pages /print) et les animateurs, qui ne voient
 * ni les brouillons ni un relevé non encore diffusé.
 */

const VIOLET = '#6B1A6E';
const MARINE = '#1B3870';

const printCss = `
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: Arial, sans-serif; font-size: 11pt; color: #1a1a1a; background: white; }
  .page { max-width: 210mm; margin: 0 auto; padding: 15mm; }

  .header { display: flex; align-items: center; justify-content: space-between; border-bottom: 3px solid ${VIOLET}; padding-bottom: 12px; margin-bottom: 16px; }
  .header-logo .mairie { font-size: 9pt; color: #666; letter-spacing: 1px; text-transform: uppercase; }
  .header-logo .pole { font-size: 18pt; font-weight: 900; color: ${VIOLET}; }
  .header-logo .pole span { color: #A8D8EA; }
  .header-meta { text-align: right; font-size: 9pt; color: #666; }
  .header-meta strong { color: ${MARINE}; font-size: 10pt; letter-spacing: 1px; }

  .tricolore { height: 4px; display: flex; margin-bottom: 20px; border-radius: 2px; overflow: hidden; }
  .tricolore .b { background: ${MARINE}; flex: 3; }
  .tricolore .g { background: #8DC63F; flex: 1; }
  .tricolore .c { background: #29B5E8; flex: 1; }

  h1 { font-size: 16pt; font-weight: 900; color: #1a1a1a; margin-bottom: 4px; }
  .subtitle { font-size: 10pt; color: #666; margin-bottom: 18px; }
  .subtitle::first-letter { text-transform: uppercase; }
  .bandeau { border: 1px dashed #F5A623; background: #FFF8EC; color: #9A6200; font-size: 9pt; padding: 6px 10px; border-radius: 4px; margin-bottom: 14px; }

  .section { margin-bottom: 16px; }
  .section-title { font-size: 9pt; font-weight: 700; text-transform: uppercase; letter-spacing: 1px; color: ${VIOLET}; border-bottom: 1px solid #e5e7eb; padding-bottom: 4px; margin-bottom: 8px; break-after: avoid; }

  table { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
  td, th { padding: 5px 8px; font-size: 10pt; vertical-align: top; border: 1px solid #e5e7eb; text-align: left; }
  td.label { background: #f9f7ff; font-weight: 600; width: 30%; color: ${VIOLET}; }
  th { background: ${VIOLET}; color: #fff; font-size: 9pt; font-weight: 700; }
  tr { break-inside: avoid; }

  .point { display: flex; gap: 10px; margin-bottom: 12px; break-inside: avoid; }
  .num { width: 24px; height: 24px; border-radius: 50%; background: ${MARINE}; color: #fff; font-weight: 700; font-size: 10pt; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
  .point-corps { flex: 1; min-width: 0; }
  .point-titre { font-weight: 700; font-size: 11pt; }
  .point-meta { font-size: 9pt; color: #666; margin-top: 2px; }
  .point-details { font-size: 10pt; color: #333; margin-top: 4px; white-space: pre-wrap; line-height: 1.45; }
  .sous-titre { font-size: 8.5pt; font-weight: 700; text-transform: uppercase; letter-spacing: .5px; color: #4A90D9; margin: 8px 0 3px; }
  .content-block { background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 4px; padding: 7px 10px; font-size: 10pt; line-height: 1.5; white-space: pre-wrap; }
  .notes { border: 1px solid #e5e7eb; border-radius: 4px; height: 22mm; margin-top: 6px;
           background-image: repeating-linear-gradient(white 0 6.6mm, #eef0f3 6.6mm 6.8mm); }
  .vide { font-size: 10pt; color: #999; font-style: italic; }
  .statut { font-size: 8.5pt; font-weight: 700; white-space: nowrap; }

  .footer { margin-top: 20px; padding-top: 10px; border-top: 1px solid #e5e7eb; display: flex; justify-content: space-between; font-size: 8pt; color: #999; }

  @media print {
    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .no-print { display: none !important; }
    @page { margin: 15mm; size: A4; }
    .page { padding: 0; }
  }
`;

const dateCourte = (iso: string | null) => (iso ? new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR') : '—');
const COULEUR_STATUT: Record<Decision['statut'], string> = { a_faire: '#B7791F', en_cours: MARINE, fait: '#27AE60' };

function TableDecisions({ decisions, avecPoint }: { decisions: (Decision & { point?: string })[]; avecPoint?: boolean }) {
  if (decisions.length === 0) return null;
  return (
    <table>
      <thead>
        <tr>
          {avecPoint && <th style={{ width: '18%' }}>Point</th>}
          <th>Décision</th>
          <th style={{ width: '20%' }}>Responsable</th>
          <th style={{ width: '13%' }}>Échéance</th>
          <th style={{ width: '11%' }}>Suivi</th>
        </tr>
      </thead>
      <tbody>
        {decisions.map(d => (
          <tr key={d.id}>
            {avecPoint && <td>{d.point ?? 'Général'}</td>}
            <td style={{ whiteSpace: 'pre-wrap' }}>{d.texte}</td>
            <td>{d.responsable || '—'}</td>
            <td>{dateCourte(d.echeance)}</td>
            <td><span className="statut" style={{ color: COULEUR_STATUT[d.statut] }}>{LIBELLES_STATUT_DECISION[d.statut]}</span></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default async function ReunionPrintPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ doc?: string }>;
}) {
  const [{ id }, { doc }] = await Promise.all([params, searchParams]);
  const tenant_id = await getTenantId();
  const session = await getSession();
  const admin = session?.role === 'admin';
  const r = await lireReunion(tenant_id, id, { brouillons: admin });
  if (!r) notFound();

  // Un animateur n'imprime le relevé qu'une fois diffusé ; sinon l'ordre du jour.
  const releve = doc === 'releve' && (admin || r.statut === 'cloturee');
  const horaire = [r.heureDebut, r.heureFin].filter(Boolean).join(' – ');
  const dureeTotale = r.points.reduce((t, p) => t + (p.dureeMinutes ?? 0), 0);
  const titrePoint = new Map(r.points.map((p, i) => [p.id, `${i + 1}. ${p.titre}`]));
  const decisionsGenerales = r.decisions.filter(d => !d.pointId || !titrePoint.has(d.pointId));
  const toutes = r.decisions.map(d => ({ ...d, point: d.pointId ? titrePoint.get(d.pointId) : undefined }));
  const bandeau = r.statut === 'brouillon'
    ? 'Document de travail : ordre du jour pas encore diffusé à l’équipe.'
    : releve && r.statut !== 'cloturee' ? 'Projet de relevé : pas encore diffusé à l’équipe.' : null;

  return (
    <>
      <title>{`${releve ? 'Relevé de décisions' : 'Ordre du jour'} — ${r.titre} — ${dateCourte(r.date)}`}</title>
      <style dangerouslySetInnerHTML={{ __html: printCss }} />
      <PrintButton color={VIOLET} />

      <div className="page">
        <div className="header">
          <div className="header-logo">
            <div className="mairie">Mairie de Nogent-sur-Marne</div>
            <div className="pole"><span>PÔLE</span> JEUNESSE</div>
          </div>
          <div className="header-meta">
            <strong>{releve ? 'RELEVÉ DE DÉCISIONS' : 'ORDRE DU JOUR'}</strong><br />
            Réunion du {dateCourte(r.date)}<br />
            {releve && r.clotureeLe ? `Diffusé le ${new Date(r.clotureeLe).toLocaleDateString('fr-FR')}`
              : !releve && r.partageeLe ? `Diffusé le ${new Date(r.partageeLe).toLocaleDateString('fr-FR')}` : null}
          </div>
        </div>

        <div className="tricolore"><div className="b" /><div className="g" /><div className="c" /></div>

        <h1>{r.titre}</h1>
        <p className="subtitle">{dateLongue(r.date)}{horaire && ` · ${horaire}`}{r.lieu && ` · ${r.lieu}`}</p>
        {bandeau && <p className="bandeau">{bandeau}</p>}

        <div className="section">
          <div className="section-title">Informations</div>
          <table>
            <tbody>
              <tr><td className="label">Date</td><td>{dateLongue(r.date)}</td></tr>
              {horaire && <tr><td className="label">Horaire</td><td>{horaire}</td></tr>}
              {r.lieu && <tr><td className="label">Lieu</td><td>{r.lieu}</td></tr>}
              {!releve && dureeTotale > 0 && <tr><td className="label">Durée prévue</td><td>{dureeTotale} min</td></tr>}
              {releve && <tr><td className="label">Présents</td><td style={{ whiteSpace: 'pre-wrap' }}>{r.presents || '—'}</td></tr>}
              {releve && r.excuses && <tr><td className="label">Excusés</td><td style={{ whiteSpace: 'pre-wrap' }}>{r.excuses}</td></tr>}
            </tbody>
          </table>
        </div>

        {!releve && (
          <div className="section">
            <div className="section-title">Points à l&apos;ordre du jour</div>
            {r.points.length === 0 && <p className="vide">Aucun point.</p>}
            {r.points.map((p, i) => (
              <div key={p.id} className="point">
                <div className="num">{i + 1}</div>
                <div className="point-corps">
                  <div className="point-titre">{p.titre}</div>
                  {(p.porteur || p.dureeMinutes) && (
                    <div className="point-meta">{[p.porteur && `Porté par ${p.porteur}`, p.dureeMinutes && `${p.dureeMinutes} min`].filter(Boolean).join(' · ')}</div>
                  )}
                  {p.details && <div className="point-details">{p.details}</div>}
                  <div className="notes" />
                </div>
              </div>
            ))}
            <div className="point">
              <div className="num" style={{ background: '#999' }}>+</div>
              <div className="point-corps">
                <div className="point-titre">Questions diverses</div>
                <div className="notes" />
              </div>
            </div>
          </div>
        )}

        {releve && (
          <>
            <div className="section">
              <div className="section-title">Échanges et décisions, point par point</div>
              {r.points.length === 0 && <p className="vide">Aucun point.</p>}
              {r.points.map((p, i) => {
                const decisions = r.decisions.filter(d => d.pointId === p.id);
                return (
                  <div key={p.id} className="point">
                    <div className="num">{i + 1}</div>
                    <div className="point-corps">
                      <div className="point-titre">{p.titre}</div>
                      {p.porteur && <div className="point-meta">Porté par {p.porteur}</div>}
                      {p.compteRendu && (<><div className="sous-titre">Ce qui s&apos;est dit</div><div className="content-block">{p.compteRendu}</div></>)}
                      {decisions.length > 0 && (<><div className="sous-titre">Décisions</div><TableDecisions decisions={decisions} /></>)}
                      {!p.compteRendu && decisions.length === 0 && <p className="vide" style={{ marginTop: 4 }}>Pas de compte rendu pour ce point.</p>}
                    </div>
                  </div>
                );
              })}
            </div>

            {(decisionsGenerales.length > 0 || r.notes) && (
              <div className="section">
                <div className="section-title">Autres décisions et remarques</div>
                {r.notes && <div className="content-block" style={{ marginBottom: 8 }}>{r.notes}</div>}
                <TableDecisions decisions={decisionsGenerales} />
              </div>
            )}

            {toutes.length > 0 && (
              <div className="section" style={{ breakBefore: toutes.length > 6 ? 'page' : 'auto' }}>
                <div className="section-title">Récapitulatif des décisions ({toutes.length})</div>
                <TableDecisions decisions={toutes} avecPoint />
              </div>
            )}
          </>
        )}

        <div className="footer">
          <span>Pôle Jeunesse — Mairie de Nogent-sur-Marne</span>
          <span>Imprimé le {new Date().toLocaleDateString('fr-FR')}</span>
        </div>
      </div>
    </>
  );
}
