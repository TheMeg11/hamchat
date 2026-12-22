import test from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, db } from './mocks/sdk.js';
import { eq } from 'sdk/db';
import * as schema from '../tgcloud/schema.js';
import { users } from '../tgcloud/schema.js';
import { ensureUser } from '../tgcloud/lib/users.js';
import {
  BACKUP_TABLE_INVENTORY,
  createBackupSnapshot,
  createEncryptedBackupDocument,
  decryptBackupDocument,
  restoreBackup,
  validateBackupDocument,
} from '../tgcloud/lib/backup.js';

test.beforeEach(() => resetDb());

test('backup inventory covers every exported schema table exactly once', () => {
  const actual = Object.values(schema).filter((value) => value?.__table).map((table) => table._name);
  const inventoried = BACKUP_TABLE_INVENTORY.map((item) => item.tableName);
  assert.ok(BACKUP_TABLE_INVENTORY.every((item) => item.tableName === schema[item.name]?._name));
  assert.equal(new Set(inventoried).size, inventoried.length);
  assert.deepEqual([...inventoried].sort(), [...actual].sort());
});

test('encrypted chunk envelopes detect tampering and restore only into an empty isolated DB', async () => {
  const { user } = await ensureUser({ id: 9301, first_name: 'Backup' });
  // Cross the inline threshold without creating a multi-gigabyte fixture. This
  // specifically covers the formerly invalid one-chunk envelope case.
  await db.update(users).set({
    displayName: 'x'.repeat(1100000), birthDate: '2000-01-01',
  }).where(eq(users.id, user.id)).run();
  const snapshot = await createBackupSnapshot();
  const { document, chunks } = await createEncryptedBackupDocument(snapshot);
  assert.equal(document.encrypted, true);
  assert.equal(document.algorithm, 'AES-256-GCM');
  assert.ok(document.parts >= 2);
  assert.equal(chunks.length, document.parts);
  assert.equal((await validateBackupDocument(document)).ok, true);

  const decrypted = await decryptBackupDocument(document, { chunks });
  assert.equal(decrypted.ok, true);
  assert.equal(decrypted.snapshot.tables.users.length, 1);
  const tampered = chunks.map((chunk) => new Uint8Array(chunk));
  tampered[0][0] ^= 1;
  assert.equal((await decryptBackupDocument(document, { chunks: tampered })).reason, 'CHUNK_CHECKSUM_MISMATCH');
  assert.equal((await validateBackupDocument({ ...document, schemaVersion: 'incompatible' })).ok, false);

  assert.equal((await restoreBackup(document, { chunks })).reason, 'RESTORE_ISOLATED_ONLY');
  assert.equal((await restoreBackup(document, { isolatedDatabase: true, allowRestore: true, chunks })).reason, 'RESTORE_REQUIRES_EMPTY_DATABASE');

  resetDb({ preserveKv: true });
  const restored = await restoreBackup(document, { isolatedDatabase: true, allowRestore: true, chunks });
  assert.equal(restored.ok, true);
  const saved = await db.select().from(users).where(eq(users.tgId, 9301)).get();
  assert.equal(saved.displayName.length, 1100000);
  assert.equal(saved.birthDate, '2000-01-01');
  assert.ok(saved.registeredAt instanceof Date);
});
