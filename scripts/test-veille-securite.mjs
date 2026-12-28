#!/usr/bin/env node
// Banc d'essai de scripts/veille-securite.mjs, sans accès réseau : les
// réponses des sources officielles sont simulées.
//   node scripts/test-veille-securite.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyser, comparerVersions } from './veille-securite.mjs';

const AUJOURDHUI = '2026-12-06';

const nodeVersions = [
  { version: 'v26.14.0', date: '2026-11-30', security: false },
  { version: 'v24.23.0', date: '2026-11-30', security: false },
  { version: 'v24.22.3', date: '2026-11-10', security: true },
  { version: 'v24.22.0', date: '2026-10-01', security: false },
  { version: 'v22.23.5', date: '2026-11-11', security: true },
];
const nodeCalendrier = {
  v22: { end: '2027-04-30' },
  v24: { end: '2028-04-30' },
  v26: { end: '2029-04-30' },
};
const pgVersions = [
  { major: '15', latestMinor: '20', eolDate: '2027-11-11' },
  { major: '16', latestMinor: '16', eolDate: '2028-11-09' },
  { major: '17', latestMinor: '12', eolDate: '2029-11-08' },
];

const lancer = (installe) =>
  analyser({ installe, nodeVersions, nodeCalendrier, pgVersions, aujourdHui: AUJOURDHUI });

test('comparerVersions', () => {
  assert.equal(comparerVersions('v24.22.3', '24.22.0'), 1);
  assert.equal(comparerVersions('24.9.0', '24.10.0'), -1);
  assert.equal(comparerVersions('16.16', '16.16'), 0);
});

test('tout est à jour : aucune action', () => {
  const r = lancer({ node: '24.23.0', postgresql: '16.16' });
  assert.equal(r.action, false, r.rapport);
  assert.match(r.rapport, /Rien à faire/);
});

test('Node : une version de sécurité plus récente déclenche une action', () => {
  const r = lancer({ node: '24.22.0', postgresql: '16.16' });
  assert.equal(r.action, true);
  assert.match(r.rapport, /24\.22\.3 \(2026-11-10\)/);
  assert.match(r.rapport, /Installer la dernière, 24\.23\.0/);
});

test('Node : une version plus récente sans sécurité reste informative', () => {
  const r = lancer({ node: '24.22.3', postgresql: '16.16' });
  assert.equal(r.action, false, r.rapport);
  assert.match(r.rapport, /24\.23\.0 disponible/);
});

test('Node : les autres branches ne comptent pas', () => {
  const r = lancer({ node: '24.23.0', postgresql: '16.16' });
  assert.doesNotMatch(r.rapport, /22\.23\.5|26\.14\.0/);
});

test('Node : fin de support proche puis dépassée', () => {
  const proche = lancer({ node: '22.23.5', postgresql: '16.16' });
  assert.equal(proche.action, true);
  assert.match(proche.rapport, /fin de support de la branche 22 le 2027-04-30/);

  const passee = analyser({
    installe: { node: '22.23.5', postgresql: '16.16' },
    nodeVersions, nodeCalendrier, pgVersions, aujourdHui: '2027-05-01',
  });
  assert.match(passee.rapport, /n'est plus maintenue depuis le 2027-04-30/);
});

test('PostgreSQL : version inconnue ou mineure inconnue', () => {
  const inconnue = lancer({ node: '24.23.0', postgresql: null });
  assert.equal(inconnue.action, true);
  assert.match(inconnue.rapport, /PostgreSQL : version du serveur inconnue/);
  assert.match(inconnue.rapport, /16\.16 \(support jusqu'au 2028-11-09\)/);

  const majeureSeule = lancer({ node: '24.23.0', postgresql: '16' });
  assert.equal(majeureSeule.action, true);
  assert.match(majeureSeule.rapport, /version mineure du serveur inconnue\. La dernière est la 16\.16/);
});

test('PostgreSQL : mineure en retard', () => {
  const r = lancer({ node: '24.23.0', postgresql: '16.13' });
  assert.equal(r.action, true);
  assert.match(r.rapport, /le serveur est en 16\.13, la dernière version est la 16\.16/);
});

test('PostgreSQL : fin de support proche ou branche abandonnée', () => {
  const proche = lancer({ node: '24.23.0', postgresql: '15.20' });
  assert.equal(proche.action, true);
  assert.match(proche.rapport, /PostgreSQL 15 : fin de support le 2027-11-11/);

  const abandonnee = lancer({ node: '24.23.0', postgresql: '14.22' });
  assert.equal(abandonnee.action, true);
  assert.match(abandonnee.rapport, /PostgreSQL 14 n'est plus maintenu/);
});
