import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resetDb, kv } from './mocks/sdk.js';
import { OWNER_IDS_KV_KEY } from '../tgcloud/lib/config.js';
import { bootstrapCleanDatabase, verifyScheduleManifest } from '../tgcloud/lib/bootstrap.js';
import { BACKUP_TABLE_INVENTORY } from '../tgcloud/lib/backup.js';

const manifest = JSON.parse(readFileSync(new URL('../tgcloud.jsonc', import.meta.url), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, ''));

test.beforeEach(() => {
  resetDb();
});

test('clean isolated bootstrap verifies the complete schema and schedule manifest', async () => {
  await kv.set(OWNER_IDS_KV_KEY, [100001]);
  const result = await bootstrapCleanDatabase({ isolated: true, manifest });
  assert.equal(result.ok, true);
  assert.equal(result.report.tables, BACKUP_TABLE_INVENTORY.length);
  assert.deepEqual(result.report.missingTables, []);
  assert.deepEqual(result.report.missingIndexes, []);
  assert.equal(result.report.users, 0);
  assert.equal(result.report.schedules.ok, true);
  assert.equal(verifyScheduleManifest(manifest).ok, true);
});

test('bootstrap refuses a non-isolated database', async () => {
  const result = await bootstrapCleanDatabase({ isolated: false, manifest });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'ISOLATED_DATABASE_REQUIRED');
});
