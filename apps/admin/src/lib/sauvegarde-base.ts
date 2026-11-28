import { execFile } from 'child_process';
import { promisify } from 'util';
import { chmod, mkdir, stat, unlink } from 'fs/promises';
import path from 'path';

const execFileP = promisify(execFile);

/**
 * Sauvegarde complète de la base (pg_dump, format personnalisé), faite juste
 * avant une opération irréversible (clôture de l'année scolaire). Même
 * emplacement que les sauvegardes du serveur : /opt/backups/pj-db
 * (PJ_BACKUP_DIR pour les tests). Le fichier est vérifié avec
 * pg_restore --list ; en cas d'échec, une erreur est levée et l'opération
 * qui la demandait ne doit pas avoir lieu.
 *
 * DATABASE_URL n'apparaît jamais dans les messages d'erreur.
 */
export async function sauvegarderBase(prefixe: string): Promise<string> {
  if (!/^[a-z0-9-]+$/.test(prefixe)) throw new Error('Préfixe de sauvegarde invalide');
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Sauvegarde impossible : DATABASE_URL absente');
  const dossier = process.env.PJ_BACKUP_DIR || '/opt/backups/pj-db';
  const horodatage = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const fichier = path.join(dossier, `${prefixe}-${horodatage}.dump`);
  const masquer = (m: string) => m.replace(/[a-z]+:\/\/\S*/gi, '<url masquée>').slice(0, 300);
  try {
    await mkdir(dossier, { recursive: true, mode: 0o700 });
    await execFileP(process.env.PJ_PG_DUMP || 'pg_dump',
      ['--format=custom', '--no-owner', `--file=${fichier}`, url],
      { timeout: 10 * 60_000, env: { ...process.env, PGCONNECT_TIMEOUT: '10' } });
    await chmod(fichier, 0o600);
    const { size } = await stat(fichier);
    if (size < 1000) throw new Error(`sauvegarde anormalement petite (${size} octets)`);
    await execFileP(process.env.PJ_PG_RESTORE || 'pg_restore', ['--list', fichier], { timeout: 60_000 });
    return fichier;
  } catch (e) {
    await unlink(fichier).catch(() => undefined);
    throw new Error(`Sauvegarde de la base impossible : ${masquer(e instanceof Error ? e.message : String(e))}`);
  }
}
