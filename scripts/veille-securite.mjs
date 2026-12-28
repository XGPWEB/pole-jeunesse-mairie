#!/usr/bin/env node
// Veille de sécurité des briques du serveur : Node.js et PostgreSQL.
//
// Les dépendances npm sont surveillées par Dependabot (alertes de sécurité et
// PR de correctif) et par `npm audit` (CI et workflow veille-securite.yml).
// Ce script couvre ce que Dependabot ne voit pas : le runtime et la base
// installés sur le serveur, dont les versions connues sont dans
// scripts/veille-versions-serveur.json.
//
// Il compare ces versions aux sources officielles :
//   - https://nodejs.org/dist/index.json (versions publiées, drapeau « security ») ;
//   - https://raw.githubusercontent.com/nodejs/Release/main/schedule.json (fin de support) ;
//   - https://www.postgresql.org/versions.json (dernière mineure, fin de support).
//
// Usage :
//   node scripts/veille-securite.mjs [--sortie rapport.md]
// Sortie : rapport Markdown (stdout, et dans le fichier --sortie s'il est donné).
// Code de retour : 0 si rien à faire, 1 si une action est à mener (mise à jour
// de sécurité, fin de support proche, version inconnue), 2 si une source est
// injoignable.
//
// Banc d'essai : scripts/test-veille-securite.mjs (aucun accès réseau).

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FICHIER_VERSIONS = join(ROOT, 'scripts', 'veille-versions-serveur.json');

// Préavis avant la fin de support : de quoi planifier avec la DSI.
const PREAVIS_NODE_JOURS = 180;
const PREAVIS_PG_JOURS = 365;

const SOURCES = {
  nodeVersions: 'https://nodejs.org/dist/index.json',
  nodeCalendrier: 'https://raw.githubusercontent.com/nodejs/Release/main/schedule.json',
  pgVersions: 'https://www.postgresql.org/versions.json',
};

export function comparerVersions(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map(Number);
  const pb = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

function joursEntre(debut, fin) {
  return Math.floor((Date.parse(fin) - Date.parse(debut)) / 86_400_000);
}

function analyserNode(installe, versions, calendrier, aujourdHui) {
  const constats = [];
  if (!installe) {
    constats.push({ action: true, texte: 'Node.js : version du serveur inconnue. La demander à la DSI (`node --version`) et la noter dans `scripts/veille-versions-serveur.json`.' });
    return constats;
  }
  const majeure = String(installe).split('.')[0];
  const plusRecentes = versions
    .filter((r) => r.version.startsWith(`v${majeure}.`) && comparerVersions(r.version, installe) > 0)
    .sort((x, y) => comparerVersions(y.version, x.version));
  const securite = plusRecentes.filter((r) => r.security);

  if (securite.length > 0) {
    const liste = securite.map((r) => `${r.version.slice(1)} (${r.date})`).join(', ');
    constats.push({
      action: true,
      texte: `Node.js : le serveur est en ${installe} ; des versions corrigeant des failles de sécurité sont sorties depuis : ${liste}. Installer la dernière, ${plusRecentes[0].version.slice(1)} (PROCEDURE-NODE.md).`,
    });
  } else if (plusRecentes.length > 0) {
    constats.push({ action: false, texte: `Node.js : ${plusRecentes[0].version.slice(1)} disponible (serveur en ${installe}), sans correctif de sécurité depuis : à faire à la prochaine intervention.` });
  } else {
    constats.push({ action: false, texte: `Node.js : ${installe} est la dernière version de la branche ${majeure}.` });
  }

  const branche = calendrier[`v${majeure}`];
  if (!branche) {
    constats.push({ action: true, texte: `Node.js : la branche ${majeure} est absente du calendrier officiel. Vérifier qu'elle est encore maintenue.` });
  } else {
    const reste = joursEntre(aujourdHui, branche.end);
    if (reste < 0) {
      constats.push({ action: true, texte: `Node.js : la branche ${majeure} n'est plus maintenue depuis le ${branche.end} et ne reçoit plus de correctifs de sécurité. Changer de branche (PROCEDURE-NODE.md).` });
    } else if (reste <= PREAVIS_NODE_JOURS) {
      constats.push({ action: true, texte: `Node.js : fin de support de la branche ${majeure} le ${branche.end} (dans ${reste} jours). Préparer le passage à la branche LTS suivante.` });
    } else {
      constats.push({ action: false, texte: `Node.js : branche ${majeure} maintenue jusqu'au ${branche.end}.` });
    }
  }
  return constats;
}

function analyserPostgres(installe, versions, aujourdHui) {
  const constats = [];
  const maintenues = versions.filter((v) => joursEntre(aujourdHui, v.eolDate) >= 0);
  const resume = maintenues
    .map((v) => `${v.major}.${v.latestMinor} (support jusqu'au ${v.eolDate})`)
    .join(', ');

  if (!installe) {
    constats.push({
      action: true,
      texte: `PostgreSQL : version du serveur inconnue. La demander à la DSI (\`psql --version\`) et la noter dans \`scripts/veille-versions-serveur.json\`. Versions maintenues : ${resume}.`,
    });
    return constats;
  }

  const [majeure, mineure] = String(installe).split('.');
  const branche = versions.find((v) => v.major === majeure);
  if (!branche) {
    constats.push({ action: true, texte: `PostgreSQL ${majeure} n'est plus maintenu. Versions maintenues : ${resume}.` });
    return constats;
  }

  const reste = joursEntre(aujourdHui, branche.eolDate);
  if (reste < 0) {
    constats.push({ action: true, texte: `PostgreSQL ${majeure} n'est plus maintenu depuis le ${branche.eolDate}. Prévoir une montée de version avec la DSI.` });
  } else if (reste <= PREAVIS_PG_JOURS) {
    constats.push({ action: true, texte: `PostgreSQL ${majeure} : fin de support le ${branche.eolDate} (dans ${reste} jours). Prévoir la montée de version avec la DSI.` });
  }

  const derniere = `${majeure}.${branche.latestMinor}`;
  if (mineure === undefined) {
    constats.push({ action: true, texte: `PostgreSQL ${majeure} : version mineure du serveur inconnue. La dernière est la ${derniere} ; la demander à la DSI.` });
  } else if (Number(mineure) < Number(branche.latestMinor)) {
    constats.push({
      action: true,
      texte: `PostgreSQL : le serveur est en ${installe}, la dernière version est la ${derniere}. Les versions mineures de PostgreSQL corrigent régulièrement des failles : demander la mise à jour à la DSI.`,
    });
  } else {
    constats.push({ action: false, texte: `PostgreSQL : ${installe} est la dernière version de la branche ${majeure} (support jusqu'au ${branche.eolDate}).` });
  }
  return constats;
}

export function analyser({ installe, nodeVersions, nodeCalendrier, pgVersions, aujourdHui }) {
  const constats = [
    ...analyserNode(installe.node, nodeVersions, nodeCalendrier, aujourdHui),
    ...analyserPostgres(installe.postgresql, pgVersions, aujourdHui),
  ];
  const action = constats.some((c) => c.action);
  const lignes = [
    `# Veille de sécurité du serveur — ${aujourdHui}`,
    '',
    action
      ? 'Une ou plusieurs actions sont à mener (marquées ⚠️). Les mises à jour du serveur passent par la DSI (ticket GLPI).'
      : 'Rien à faire : Node.js et PostgreSQL sont à jour et maintenus.',
    '',
    ...constats.map((c) => `- ${c.action ? '⚠️' : '✅'} ${c.texte}`),
    '',
    'Versions de référence : `scripts/veille-versions-serveur.json` (à corriger après chaque intervention sur le serveur).',
    'Dépendances npm : surveillées par les alertes Dependabot et `npm audit`.',
    '',
  ];
  return { action, constats, rapport: lignes.join('\n') };
}

async function lireJson(url) {
  const reponse = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!reponse.ok) throw new Error(`${url} : HTTP ${reponse.status}`);
  return reponse.json();
}

async function principal() {
  const args = process.argv.slice(2);
  const iSortie = args.indexOf('--sortie');
  const sortie = iSortie >= 0 ? args[iSortie + 1] : null;

  const installe = JSON.parse(readFileSync(FICHIER_VERSIONS, 'utf8'));
  let donnees;
  try {
    const [nodeVersions, nodeCalendrier, pgVersions] = await Promise.all([
      lireJson(SOURCES.nodeVersions),
      lireJson(SOURCES.nodeCalendrier),
      lireJson(SOURCES.pgVersions),
    ]);
    donnees = { nodeVersions, nodeCalendrier, pgVersions };
  } catch (erreur) {
    console.error(`❌ Source officielle injoignable : ${erreur.message}`);
    process.exit(2);
  }

  const aujourdHui = new Date().toISOString().slice(0, 10);
  const { action, rapport } = analyser({ installe, aujourdHui, ...donnees });
  process.stdout.write(rapport);
  if (sortie) writeFileSync(sortie, rapport);
  process.exit(action ? 1 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  principal();
}
