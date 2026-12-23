// Restoring a backup: refused in production, and in staging complete, resumable
// and reversible.
import test from 'node:test';
import assert from 'node:assert/strict';
import { api, apiCalls, cache, db, enqueuedTasks, kv, resetDb, setApiHandler } from './mocks/sdk.js';
import { eq } from 'sdk/db';
import { auditLogs, backupRecords, broadcastCampaigns, chats, outboundMessages, restoreRuns, users } from '../tgcloud/schema.js';
import { OWNER_IDS_KV_KEY, getSetting, seedDefaults } from '../tgcloud/lib/config.js';
import { runLogicalBackup } from '../tgcloud/lib/backup.js';
import { startDeletion } from '../tgcloud/lib/deletion.js';
import { createChatAtomic } from '../tgcloud/lib/matching.js';
import { restoreInProgress, restoreStep } from '../tgcloud/lib/restore.js';
import { routeMessage } from '../tgcloud/lib/routers/messageRouter.js';
import restoreBackup from '../tgcloud/endpoints/restoreBackup.js';
import messageHandler from '../tgcloud/handlers/message.js';
import maintenanceTick from '../tgcloud/tasks/maintenanceTick.js';
import { newMember, nextId } from './helpers.mjs';

const OWNER = { initData: { user: { id: 100001 } } };
const refused = (code) => (error) => { assert.equal(error.code ?? error.parameters?.code, code, error.stack); return true; };
const call = (action, input = {}) => restoreBackup({ action, ...input }, OWNER);
const files = new Map();

// Telegram keeps what was sent and gives it back by its id.
function storage() {
  setApiHandler((method, params) => {
    if (method === 'sendDocument') {
      const id = `file-${files.size + 1}`;
      files.set(id, { bytes: params.document.bytes ?? params.document.data, name: params.document.name ?? params.document.filename });
      return { message_id: files.size, document: { file_id: id } };
    }
    if (method === 'getFileContent') return files.get(params)?.bytes;
    return undefined;
  });
}
async function work(limit = 60) {
  for (let i = 0; i < limit; i++) {
    const at = enqueuedTasks.findIndex((t) => t.name === 'restoreStep');
    if (at < 0) return;
    const [task] = enqueuedTasks.splice(at, 1);
    await restoreStep(task.input.runId);
  }
  assert.fail('the restore never ends');
}
const lastRun = async () => (await restoreBackup({}, OWNER)).runs[0];

test.beforeEach(async () => {
  resetDb();
  files.clear();
  await kv.set(OWNER_IDS_KV_KEY, [100001]);
  await seedDefaults();
  assert.ok(api);
});

// A live database with a backup, then the same bot with an empty one.
async function disaster() {
  const sara = await (await newMember(951, 'Sara')).row();
  const mina = await (await newMember(952, 'Mina')).row();
  const gone = await (await newMember(953, 'Gone')).row();
  await createChatAtomic(sara.id, mina.id);
  await db.insert(outboundMessages).values({ chatId: 951, params: { text: 'late' } }).run();
  await db.insert(broadcastCampaigns).values({ createdByTgId: 100001, textContent: 'x', status: 'queued' }).run();
  await db.insert(auditLogs).values({ action: 'users.banned', actorTgId: 100001 }).run();
  storage();
  const backup = await runLogicalBackup({ targetTgId: 100001 });
  assert.equal(backup.ok, true);
  const sent = [...files].map(([id, f]) => ({ id, ...f }));
  await startDeletion({ tgId: 100001, role: 'owner' }, gone);
  const people = await db.select().from(users).all();
  resetDb({ preserveKv: true });
  await cache.delete('x');
  storage();
  await seedDefaults();
  return { backup, sent, people, sara, gone };
}
async function forward(sent) {
  for (const f of sent) await routeMessage({ message_id: nextId(), from: { id: 100001, first_name: 'Boss' }, chat: { id: 100001, type: 'private' }, document: { file_id: f.id, file_name: f.name } });
}

test('production: a backup can be checked, never written; only the owner may', async () => {
  const user = await (await newMember(954, 'Sara')).row();
  storage();
  const backup = await runLogicalBackup({ targetTgId: 100001 });
  await assert.rejects(() => restoreBackup({ action: 'validate', backupId: backup.id }, { initData: { user: { id: 954 } } }));
  await assert.rejects(() => call('mark_staging'), refused('DATABASE_HAS_MEMBERS'));
  await call('validate', { backupId: backup.id });
  await assert.rejects(() => call('validate', { backupId: backup.id }), refused('RESTORE_IN_PROGRESS'));
  await work();
  const run = await lastRun();
  assert.equal(run.status, 'validated', run.lastError);
  assert.deepEqual(run.rows.users, [1, 1]);
  await assert.rejects(() => call('approve', { id: run.id, phrase: 'x' }), refused('PHRASE_MISMATCH'));
  await assert.rejects(() => call('approve', { id: run.id, phrase: run.phrase }), refused('NOT_STAGING'));
  await kv.set('config:environment', { stage: 'staging' }); // even with the mark
  await assert.rejects(() => call('approve', { id: run.id, phrase: run.phrase }), refused('DATABASE_HAS_MEMBERS'));
  await call('cancel', { id: run.id });
  assert.equal(await db.$count(users, eq(users.id, user.id)), 1);
});

test('after losing the database: forwarded files bring everything back except the deleted', async () => {
  const { backup, sent, people, sara, gone } = await disaster();
  await forward([...sent].reverse());
  assert.match(apiCalls.at(-1).params.text, /پشتیبان دریافت شد/);
  await call('mark_staging');
  await call('validate');
  await work();
  let run = await lastRun();
  assert.equal(run.status, 'validated', run.lastError);
  assert.equal(run.deleted, 1);
  await call('approve', { id: run.id, phrase: run.phrase });
  await work();
  run = await lastRun();
  assert.equal(run.status, 'completed', run.lastError);
  assert.deepEqual((await db.select().from(users).all()).map((u) => u.tgId).filter((id) => id !== 100001), people.map((u) => u.tgId));
  assert.equal(await db.$count(users, eq(users.id, gone.id)), 0);
  const back = await db.select().from(users).where(eq(users.id, sara.id)).get();
  assert.deepEqual([back.displayName, back.birthDate, back.registeredAt.getTime()], [sara.displayName, sara.birthDate, sara.registeredAt.getTime()]);
  // Nothing old goes on by itself, and the bot stays closed until it was looked at.
  assert.equal((await db.select().from(chats).get()).status, 'ended');
  assert.equal((await db.select().from(outboundMessages).get()).status, 'dead_letter');
  assert.equal((await db.select().from(broadcastCampaigns).get()).status, 'cancelled');
  assert.equal((await getSetting('app')).maintenanceMode, true);
  const actions = (await db.select().from(auditLogs).all()).map((a) => a.action);
  assert.ok(actions.includes('users.banned') && actions.includes('backups.restore_approved'));
  apiCalls.length = 0;
  await maintenanceTick({}, {});
  assert.deepEqual(apiCalls.filter((c) => /^send/.test(c.method)), []);
  await call('accept', { id: run.id });
  assert.equal((await getSetting('app')).maintenanceMode, false);
  await assert.rejects(() => call('rollback', { id: run.id }), refused('NOT_STAGING'));
  // The forwarded backup has a record again, so its key will expire.
  const adopted = await db.select().from(backupRecords).where(eq(backupRecords.id, backup.id)).get();
  assert.ok(adopted.expiresAt.getTime() > Date.now());
});

test('a crash in the middle goes on; a wrong result and a wish of the owner go back', async () => {
  const { sent, people } = await disaster();
  await forward(sent);
  await call('mark_staging');
  await db.insert(users).values({ tgId: 777, publicId: 'before', displayName: 'Before' }).run();
  await call('validate');
  await work();
  let run = await lastRun();
  await call('approve', { id: run.id, phrase: run.phrase });
  await restoreStep(run.id); // prepare
  const insert = db.insert;
  let n = 0;
  db.insert = (...args) => { if (++n === 4) throw new Error('worker gone'); return insert.apply(db, args); };
  const nothing = await restoreStep(run.id).finally(() => { db.insert = insert; });
  assert.equal(nothing.ok, false);
  enqueuedTasks.length = 0; // the task that would have gone on is lost as well
  assert.equal(await restoreInProgress(), true);
  // Somebody who opens the bot now would change what is being compared.
  apiCalls.length = 0;
  const rows = await db.$count(users);
  await messageHandler({ message_id: nextId(), from: { id: 778, first_name: 'X', language_code: 'en' }, chat: { id: 778, type: 'private' }, text: '/start' }, {});
  assert.equal(await db.$count(users), rows);
  assert.match(apiCalls.at(-1).params.text, /being updated/);
  await db.update(restoreRuns).set({ updatedAt: new Date(Date.now() - 3600_000) }).run();
  await maintenanceTick({}, {});
  await work();
  run = await lastRun();
  assert.equal(run.status, 'rolled_back');
  assert.deepEqual((await db.select().from(users).all()).map((u) => u.displayName).includes('Before'), true);
  assert.equal(await db.$count(users), 1 + await db.$count(users, eq(users.tgId, 100001)));
  assert.equal((await getSetting('app')).maintenanceMode, false);

  await call('validate');
  await work();
  run = await lastRun();
  await call('approve', { id: run.id, phrase: run.phrase });
  await work();
  assert.equal((await lastRun()).status, 'completed');
  assert.equal(await db.$count(users, eq(users.tgId, people[0].tgId)), 1);
  await call('rollback', { id: run.id });
  await work();
  assert.equal((await lastRun()).status, 'rolled_back');
  assert.equal(await db.$count(users, eq(users.tgId, people[0].tgId)), 0);
  assert.equal(await db.$count(users, eq(users.tgId, 777)), 1);
});

test('damaged, incomplete and foreign files are refused before anything is touched', async () => {
  const { sent } = await disaster();
  await call('mark_staging');
  await assert.rejects(() => call('validate'), refused('BACKUP_FILES_MISSING'));
  const manifest = files.get(sent.at(-1).id);
  files.set(sent.at(-1).id, { ...manifest, bytes: manifest.bytes.slice(0, 200) });
  await forward(sent);
  await call('validate');
  await work();
  let run = await lastRun();
  assert.deepEqual([run.status, run.lastError], ['failed', 'MALFORMED_JSON']);
  files.set(sent.at(-1).id, manifest);
  await kv.delete(`backupkey:${JSON.parse(new TextDecoder().decode(manifest.bytes)).keyReference.slice(7)}`);
  await call('validate');
  await work();
  run = await lastRun();
  assert.deepEqual([run.status, run.lastError], ['failed', 'BACKUP_KEY_UNAVAILABLE']);
  // A stranger's file is an ordinary message.
  apiCalls.length = 0;
  await routeMessage({ message_id: nextId(), from: { id: 955, first_name: 'X' }, chat: { id: 955, type: 'private' }, document: { file_id: 'z', file_name: 'hamchat-backup-2026-01-01.json' } });
  assert.doesNotMatch(JSON.stringify(apiCalls), /پشتیبان دریافت/);
});
