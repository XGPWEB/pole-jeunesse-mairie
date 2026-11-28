import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { pieceArchivee, journaliserConsultation } from '@/lib/archive-annee';
import { nettoyerNomFicheAgora, preparerRestitutionFicheAgora } from '@/lib/fiche-agora';

/**
 * Pièce jointe d'une année archivée : fiche AGORA ou fiche santé d'un jeune,
 * bon de commande d'une sortie. Réservée au compte qui gère les droits (comme
 * la consultation de l'archive), dans sa structure ; chaque ouverture est
 * inscrite au journal d'audit.
 *
 * Même protection que les pièces en service : le type servi est établi par le
 * contenu (PDF, PNG, JPEG, WEBP), jamais par le type enregistré.
 */
export async function GET(req: NextRequest) {
  const session = await requireAuth(req);
  if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
  if (session.role !== 'admin' || !session.gereDroits) {
    return NextResponse.json({ error: 'Réservé à l\'administrateur qui gère les droits.' }, { status: 403 });
  }
  const sp = new URL(req.url).searchParams;
  const annee = sp.get('annee') ?? '';
  const categorie = sp.get('categorie') ?? '';
  const id = sp.get('id') ?? '';
  const champ = sp.get('champ') ?? '';
  if (!annee || !categorie || !id || !champ) return NextResponse.json({ error: 'Paramètres manquants' }, { status: 400 });

  try {
    const trouvee = await pieceArchivee(session.tenant_id, annee, categorie, id, champ);
    if (!trouvee) return NextResponse.json({ error: 'Aucune pièce archivée.' }, { status: 404 });
    const piece = preparerRestitutionFicheAgora(trouvee.valeur);
    if (!piece) return NextResponse.json({ error: 'Fichier illisible.' }, { status: 422 });

    await journaliserConsultation(session, annee, { piece: champ, categorie, id });

    const nom = nettoyerNomFicheAgora(trouvee.nom) || `${champ.replace('_', '-')}-${id}`;
    const asciiNom = nom.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '');
    return new NextResponse(new Uint8Array(piece.octets), {
      headers: {
        ...piece.enTetes,
        'Content-Type': piece.type,
        'Content-Disposition': `${piece.disposition}; filename="${asciiNom}"; filename*=UTF-8''${encodeURIComponent(nom)}`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (err) {
    console.error('[api/archives/piece]', err);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}
