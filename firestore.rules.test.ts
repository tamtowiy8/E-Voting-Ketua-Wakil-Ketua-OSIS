import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const blueprint = JSON.parse(fs.readFileSync(path.resolve('firebase-blueprint.json'), 'utf8'));
const rulesText = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');

test('rules use rules_version 2 and default-deny catch-all', () => {
  assert.match(rulesText, /rules_version\s*=\s*'2'/);
  assert.match(rulesText, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
});

test('Firestore restricts read/write strictly to sync_signals/global and hardened cloud relay collections', () => {
  assert.ok(blueprint.firestore['/sync_signals/{signalId}']);
  assert.ok(blueprint.firestore['/cloud_relay/{docId}']);
  assert.ok(blueprint.firestore['/cloud_relay_workspaces/{schoolId}']);
  assert.equal(Object.keys(blueprint.firestore).length, 3);

  assert.match(rulesText, /match \/sync_signals\/\{signalId\}/);
  assert.match(rulesText, /allow get: if isValidId\(signalId\) && signalId == 'global'/);
  assert.match(rulesText, /match \/cloud_relay\/\{docId\}/);
  assert.match(rulesText, /allow get: if isValidId\(docId\) && docId == 'platform'/);
  assert.match(rulesText, /match \/cloud_relay_workspaces\/\{schoolId\}/);
  assert.match(rulesText, /allow get: if isValidId\(schoolId\)/);
  assert.equal((rulesText.match(/allow list: if false;/g) || []).length, 3);
  assert.equal((rulesText.match(/allow delete: if false;/g) || []).length, 3);

  const disallowedCollections = [
    'elections',
    'voters',
    'candidates',
    'schools',
    'staffAccounts',
    'admins',
    'users',
    'sheetLinks',
    'masterSettings',
    'auditLogs',
  ];
  for (const col of disallowedCollections) {
    assert.ok(!rulesText.includes(`match /${col}/`), `Unexpected legacy match block for ${col}`);
  }
});

test('sync_signals/global enforces strict schema validation and server timestamps', () => {
  assert.match(rulesText, /data\.keys\(\)\.hasAll\(\['last_updated', 'updated_by'\]\)/);
  assert.match(rulesText, /data\.keys\(\)\.hasOnly\(\['last_updated', 'updated_by'\]\)/);
  assert.match(rulesText, /data\.last_updated is timestamp/);
  assert.match(rulesText, /data\.last_updated == request\.time/);
  assert.match(rulesText, /data\.updated_by is string/);
  assert.match(rulesText, /data\.updated_by\.size\(\) >= 1/);
  assert.match(rulesText, /data\.updated_by\.size\(\) <= 128/);
});

test('cloud relay collections enforce strict schemas, bounded arrays, and server timestamps', () => {
  assert.match(rulesText, /isValidCloudRelayPlatform\(data\)/);
  assert.match(rulesText, /isValidCloudRelayWorkspace\(data, schoolId\)/);
  assert.match(rulesText, /data\.schoolId == schoolId/);
  assert.match(rulesText, /data\.updated_at is timestamp/);
  assert.match(rulesText, /data\.updated_at == request\.time/);
  assert.match(rulesText, /isValidListOfMaps\(data\.schools, 500\)/);
  assert.match(rulesText, /isValidListOfMaps\(data\.voters, 5000\)/);
  assert.match(rulesText, /arr\.size\(\) == 0 \|\| arr\[0\] is map/);
});
