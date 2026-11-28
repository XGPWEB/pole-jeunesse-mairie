'use server';

import { revalidatePath } from 'next/cache';
import bcrypt from 'bcryptjs';
import pool from '@/lib/db';
import { requireActionAdmin } from '@/lib/auth';
import { todayLocal } from '@/lib/dates';
import { anneeACloturer, cloturePossible } from '@/lib/annee-scolaire';
import { cloturerAnnee, purgerArchivesExpirees, ClotureRefuseeError, type Comptes } from '@/lib/cloture-annee';
import { sauvegarderBase } from '@/lib/sauvegarde-base';
import {
  FENETRE_15_MIN_MS, REAUTH_MAX_TENTATIVES, cleReauth, consommerTentative, reinitialiserTentatives,
} from '@/lib/rate-limit';

export type ResultatCloture =
  | { success: true; annee: string; comptes: Comptes; sauvegarde: string }
  | { success: false; error: string };

/**
 * Clôture de l'année scolaire, réservée au compte qui gère les droits.
 * Triple garde : l'année proposée ce jour-là (pas une autre), l'année
 * retapée à l'identique, et le mot de passe du compte ressaisi (une session
 * laissée ouverte ne suffit pas pour effacer l'année).
 */
export async function cloturerAnneeAction(data: { annee: string; confirmation: string; motDePasse: string }): Promise<ResultatCloture> {
  const admin = await requireActionAdmin();
  if (!admin || !admin.gereDroits) {
    return { success: false, error: 'Réservé à l\'administrateur qui gère les droits.' };
  }
  const aujourdhui = todayLocal();
  const attendue = anneeACloturer(aujourdhui);
  if (data.annee !== attendue.annee) {
    return { success: false, error: `Seule l'année ${attendue.annee} peut être clôturée aujourd'hui.` };
  }
  if (!cloturePossible(aujourdhui, attendue)) {
    return { success: false, error: `La clôture de ${attendue.annee} est possible à partir du 15 août.` };
  }
  if ((data.confirmation ?? '').trim() !== attendue.annee) {
    return { success: false, error: `Tapez exactement « ${attendue.annee} » pour confirmer.` };
  }

  const cle = cleReauth(admin.id);
  if (!await consommerTentative(cle, REAUTH_MAX_TENTATIVES, FENETRE_15_MIN_MS)) {
    return { success: false, error: 'Trop de tentatives. Réessayez dans 15 minutes.' };
  }
  const { rows } = await pool.query<{ password_hash: string | null; prenom: string; nom: string; username: string | null }>(
    `SELECT password_hash, prenom, nom, username FROM animateurs WHERE id = $1 AND tenant_id = $2`,
    [admin.id, admin.tenant_id]);
  const compte = rows[0];
  const valide = compte?.password_hash && typeof data.motDePasse === 'string' && data.motDePasse !== ''
    ? await bcrypt.compare(data.motDePasse, compte.password_hash)
    : false;
  if (!valide) return { success: false, error: 'Mot de passe incorrect.' };
  await reinitialiserTentatives(cle);

  try {
    const { comptes, sauvegarde } = await cloturerAnnee({
      tenantId: admin.tenant_id,
      annee: attendue.annee,
      auteur: { id: admin.id, nom: `${compte.prenom} ${compte.nom}`.trim(), username: compte.username ?? undefined },
      sauvegarder: () => sauvegarderBase(`avant-cloture-${attendue.annee}`),
    });
    await purgerArchivesExpirees(admin.tenant_id, aujourdhui).catch(() => undefined);
    revalidatePath('/admin', 'layout');
    return { success: true, annee: attendue.annee, comptes, sauvegarde };
  } catch (e) {
    if (e instanceof ClotureRefuseeError) return { success: false, error: e.message };
    const message = e instanceof Error ? e.message : String(e);
    // Sauvegarde impossible ou incident pendant la transaction : rien n'a été modifié.
    return { success: false, error: `Clôture non effectuée, aucune donnée modifiée. ${message.startsWith('Sauvegarde') ? message : 'Incident technique : réessayer, ou contacter le développeur.'}` };
  }
}
