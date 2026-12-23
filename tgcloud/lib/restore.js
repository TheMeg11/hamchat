// Bringing a backup back, step by step:
//   validating -> validated -> approved -> running -> completed (or rolled_back / failed)
//
// Production can only validate. Everything that writes needs two things at once:
// the database is marked as staging by the owner, and nobody has signed up in it.
// There are no transactions, so the data is loaded in small repeatable steps, the
// result is read back and compared with the file, and a failure loads the backup
// that was taken right before.
import { api, cache, db, kv, tasks } from 'sdk';
import { and, desc, eq } from 'sdk/db';
import { backupRecords, restoreRuns, users } from '../schema.js';
import { CLOSED_KEY, getOwnerIds, getSetting, invalidateModerationDictionary, setSetting } from './config.js';
import { BACKUP_TABLE_INVENTORY, decryptBackupDocument, getBackupTable, readTable, rowForInsert, runLogicalBackup, validateSnapshotRows } from './backup.js';
import { applyDeletions, rememberedDeletions } from './deletion.js';
import { addSeconds, nowDate } from './text.js';

const STAGING_KEY = 'config:environment';
const FILE_NAME = /^hamchat-backup-(\d{4}-\d{2}-\d{2})(?:-part-(\d{1,3})\.bin|\.json)$/;
const BATCH = 25;
const RUN_MS = 20_000;
// These are written while a restore runs, so they are not replaced: the logs of
// both sides are put together at the end. Settings come last.
const LOGS = ['auditLogs', 'securityEvents', 'backupRecords'];
const KEPT = new Set(['restoreRuns', 'taskRuns', ...LOGS]);
const TABLES = [...BACKUP_TABLE_INVENTORY.filter((t) => !KEPT.has(t.name) && t.name !== 'appSettings'), BACKUP_TABLE_INVENTORY.find((t) => t.name === 'appSettings')];

export const isStaging = async () => (await kv.get(STAGING_KEY))?.stage === 'staging';
const close = () => cache.set(CLOSED_KEY, 1, { ttl: 1800 });
export const restorePhrase = (run) => `بازگردانی ${run.id}`;

async function hasMembers() {
  const admins = await getOwnerIds();
  const rows = await db.all(`SELECT tg_id AS id FROM users WHERE registration_completed_at IS NOT NULL LIMIT ${admins.length + 1}`);
  if (rows.some((row) => !admins.includes(Number(row.id)))) return true;
  return Number((await db.get('SELECT COUNT(*) AS n FROM payments'))?.n) > 0;
}

export async function markStaging(admin, on) {
  if (!on) return await kv.delete(STAGING_KEY);
  if (await hasMembers()) return { ok: false, reason: 'DATABASE_HAS_MEMBERS' };
  await kv.set(STAGING_KEY, { stage: 'staging', byTgId: admin.tgId, at: nowDate().toISOString() });
  return { ok: true };
}

async function writeRefusal() {
  if (!(await isStaging())) return 'NOT_STAGING';
  return await hasMembers() ? 'DATABASE_HAS_MEMBERS' : null;
}

// ---- files ----
// The owner may forward the files of a backup to the bot; that is the only way
// when the database that knew them is gone. Kept for an hour.
const inbox = (tgId) => `restorefiles:${tgId}`;

export async function collectBackupFile(tgId, document) {
  const match = FILE_NAME.exec(String(document?.file_name ?? ''));
  if (!match || !(await getOwnerIds()).includes(Number(tgId))) return null;
  const files = (await cache.get(inbox(tgId))) ?? [];
  const next = [...files.filter((f) => f.name !== document.file_name), { name: document.file_name, id: document.file_id }].slice(-100);
  await cache.set(inbox(tgId), next, { ttl: 3600 });
  return next.length;
}

const order = (file) => Number(FILE_NAME.exec(file.name)?.[2] ?? 1000); // the manifest is the last one
export const collectedFiles = async (tgId) => ((await cache.get(inbox(tgId))) ?? []).sort((a, b) => order(a) - order(b));

async function openFiles(fileIds) {
  const files = [];
  for (const id of fileIds) files.push(await api.getFileContent(id));
  const manifest = new TextDecoder().decode(files.pop());
  const opened = await decryptBackupDocument(manifest, { chunks: files });
  if (!opened.ok) return opened;
  const problem = validateSnapshotRows(opened.snapshot);
  return problem ? { ok: false, reason: problem } : { ...opened, recordId: Number(/^record:(\d+)$/.exec(JSON.parse(manifest).keyReference)?.[1] ?? 0) };
}

// A forwarded backup has no record here, and without one its key would never expire.
async function adopt({ recordId, snapshot, checksum }, fileIds) {
  if (!recordId) return;
  const createdAt = new Date(snapshot.createdAt);
  await db.insert(backupRecords).values({
    id: recordId, kind: 'logical_json_encrypted', status: 'completed', keyReference: `record:${recordId}`, sha256: checksum, fileIds, parts: fileIds.length,
    triggeredBy: 'forwarded', createdAt, expiresAt: addSeconds(createdAt, Number((await getSetting('backup'))?.retentionDays ?? 90) * 86400),
  }).onConflictDoNothing().run();
}

const filesOf = async (backupId) => (await db.select().from(backupRecords).where(eq(backupRecords.id, Number(backupId))).get())?.fileIds ?? [];

// ---- the workflow ----
const getRun = (id) => db.select().from(restoreRuns).where(eq(restoreRuns.id, Number(id))).get();
const FINAL = ['completed', 'rolled_back', 'failed', 'cancelled'];

// Moves a run on only from the expected state, so a repeated tap does nothing.
async function move(run, from, status, values = {}) {
  const now = nowDate();
  const [moved] = await db.update(restoreRuns).set({
    status, ...values, updatedAt: now, ...(FINAL.includes(status) ? { activeSlot: null, finishedAt: now } : {}),
  }).where(and(eq(restoreRuns.id, run.id), eq(restoreRuns.status, from))).returning();
  if (moved && FINAL.includes(status)) await cache.delete(CLOSED_KEY);
  return moved ?? null;
}
const next = (run) => tasks.enqueue('restoreStep', { runId: run.id }, { delay: 1 });

export async function startValidation(admin, backupId = null) {
  const record = backupId ? await db.select().from(backupRecords).where(eq(backupRecords.id, Number(backupId))).get() : null;
  const files = backupId ? record?.fileIds ?? [] : (await collectedFiles(admin.tgId)).map((f) => f.id);
  if (!files.length || (record && record.status !== 'completed')) return { ok: false, reason: 'BACKUP_FILES_MISSING' };
  const [run] = await db.insert(restoreRuns).values({ backupId: record?.id ?? null, status: 'validating', report: { files }, requestedByTgId: admin.tgId, activeSlot: 1 })
    .onConflictDoNothing({ target: restoreRuns.activeSlot }).returning();
  if (!run) return { ok: false, reason: 'RESTORE_IN_PROGRESS' };
  await next(run);
  return { ok: true, id: run.id };
}

export async function approveRestore(admin, id, phrase) {
  const run = await getRun(id);
  if (run?.status !== 'validated') return { ok: false, reason: 'RESTORE_NOT_READY' };
  if (String(phrase ?? '').trim() !== restorePhrase(run)) return { ok: false, reason: 'PHRASE_MISMATCH' };
  const refused = await writeRefusal();
  if (refused) return { ok: false, reason: refused };
  if (!(await move(run, 'validated', 'approved', { approvedByTgId: admin.tgId }))) return { ok: false, reason: 'RESTORE_NOT_READY' };
  await next(run);
  return { ok: true };
}

export async function cancelRestore(id) {
  const run = await getRun(id);
  const moved = run && ['validating', 'validated'].includes(run.status) && await move(run, run.status, 'cancelled');
  return moved ? { ok: true } : { ok: false, reason: 'RESTORE_NOT_READY' };
}

// Undo a finished restore, as long as the owner has not declared it good.
export async function rollBack(id) {
  const run = await getRun(id);
  if (run?.status !== 'completed' || !run.rollbackBackupId) return { ok: false, reason: 'RESTORE_NOT_READY' };
  if (!(await isStaging())) return { ok: false, reason: 'NOT_STAGING' };
  const [moved] = await db.update(restoreRuns).set({ status: 'running', activeSlot: 1, finishedAt: null, updatedAt: nowDate(), report: { ...run.report, undo: true, table: 0, offset: 0, verified: false } })
    .where(and(eq(restoreRuns.id, run.id), eq(restoreRuns.status, 'completed'))).returning();
  if (!moved) return { ok: false, reason: 'RESTORE_NOT_READY' };
  await next(moved);
  return { ok: true };
}

export async function restoreStep(id) {
  const run = await getRun(id);
  if (run?.status === 'validating') return await validate(run);
  if (run?.status === 'approved') return await prepare(run);
  if (run?.status === 'running') return await load(run);
  return { ok: true, skipped: true };
}

async function validate(run) {
  const opened = await openFiles(run.report.files).catch((error) => ({ ok: false, reason: error?.code === 400 ? 'BACKUP_FILES_MISSING' : 'BACKUP_DOWNLOAD_FAILED' }));
  if (!opened.ok) return await fail(run, opened.reason);
  const { snapshot, checksum } = opened;
  await adopt(opened, run.report.files);
  const rows = {};
  for (const item of BACKUP_TABLE_INVENTORY) rows[item.name] = [snapshot.tables[item.name].length, await db.$count(getBackupTable(item.name))];
  const people = new Set(snapshot.tables.users.map((u) => u.id));
  const deleted = (await forgottenPeople(snapshot)).filter((userId) => people.has(userId)).length;
  await move(run, 'validating', 'validated', { sha256: checksum, report: { files: run.report.files, createdAt: snapshot.createdAt, rows, deleted } });
  return { ok: true };
}

// Everything is checked again here: hours may lie between approval and this.
async function prepare(run) {
  await close();
  const refused = await writeRefusal();
  if (refused) return await fail(run, refused);
  const backup = await runLogicalBackup({ targetTgId: run.approvedByTgId, triggeredBy: `before_restore:${run.id}` });
  if (!backup.ok) return await fail(run, 'ROLLBACK_BACKUP_FAILED');
  const readable = await openFiles(backup.fileIds).catch(() => ({ ok: false }));
  if (!readable.ok) return await fail(run, 'ROLLBACK_BACKUP_FAILED');
  if (await move(run, 'approved', 'running', { rollbackBackupId: backup.id, report: { ...run.report, table: 0, offset: 0 } })) await next(run);
  return { ok: true };
}

const fail = async (run, reason) => {
  await move(run, run.status, 'failed', { lastError: String(reason).slice(0, 60) });
  return { ok: false, reason };
};

async function load(run) {
  const { undo = false } = run.report;
  await close();
  try {
    if (!(await isStaging())) throw new Error('NOT_STAGING');
    const opened = await openFiles(undo ? await filesOf(run.rollbackBackupId) : run.report.files);
    if (!opened.ok) throw new Error(opened.reason);
    if (!(await loadTables(run, opened.snapshot))) { await next(run); return { ok: true, more: true }; }
    if (!run.report.verified) {
      const different = await firstDifference(opened.snapshot, undo);
      if (different) throw new Error(`NOT_EQUAL:${different}`);
      // What follows changes the data on purpose, so a repeat must not compare again.
      await db.update(restoreRuns).set({ updatedAt: nowDate(), report: { ...run.report, table: TABLES.length, offset: 0, verified: true } }).where(eq(restoreRuns.id, run.id)).run();
    }
    await mergeLogs(opened.snapshot);
    for (const { key } of opened.snapshot.tables.appSettings) await cache.delete(`setting:${key}`);
    await invalidateModerationDictionary();
    const report = { ...run.report, table: undefined, offset: undefined, verified: undefined };
    if (undo) {
      await move(run, 'running', 'rolled_back', { report });
      return { ok: true };
    }
    report.settled = await settle(opened.snapshot);
    await move(run, 'running', 'completed', { report });
    return { ok: true };
  } catch (error) {
    const reason = /^[A-Z_]+(:\w+)?$/.test(error?.message ?? '') ? error.message : 'LOAD_FAILED';
    console.error('restore failed:', run.id, reason);
    if (undo) return await fail(run, reason);
    // Back to what was there before.
    await db.update(restoreRuns).set({ lastError: reason.slice(0, 60), updatedAt: nowDate(), report: { ...run.report, undo: true, table: 0, offset: 0, verified: false } })
      .where(and(eq(restoreRuns.id, run.id), eq(restoreRuns.status, 'running'))).run();
    await next(run);
    return { ok: false, reason };
  }
}

// Replaces table after table and remembers where it is. Returns false when the
// time of one task is over. A repeated part changes nothing.
export async function loadTables(run, snapshot, { budgetMs = RUN_MS } = {}) {
  const started = Date.now();
  let { table = 0, offset = 0 } = run.report;
  const { undo = false } = run.report;
  const save = () => db.update(restoreRuns).set({ updatedAt: nowDate(), report: { ...run.report, table, offset } })
    .where(and(eq(restoreRuns.id, run.id), eq(restoreRuns.status, 'running'))).run();
  for (; table < TABLES.length; table++, offset = 0) {
    const { name } = TABLES[table];
    const target = getBackupTable(name);
    const rows = snapshot.tables[name];
    if (!offset) await db.delete(target).run();
    for (; offset < rows.length; offset += BATCH) {
      if (Date.now() - started > budgetMs) { await save(); return false; }
      await db.insert(target).values(rows.slice(offset, offset + BATCH).map((row) => prepared(name, rowForInsert(target, row), undo))).onConflictDoNothing().run();
    }
    await save();
  }
  return true;
}

// The bot stays in maintenance after a restore until the owner has looked at it.
const prepared = (name, row, undo) => (!undo && name === 'appSettings' && row.key === 'app' ? { ...row, value: { ...row.value, maintenanceMode: true } } : row);

const stable = (value) => JSON.stringify(value, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

// Reads everything back; the name of the first table that is not the file.
async function firstDifference(snapshot, undo) {
  for (const { name, primaryKey } of TABLES) {
    const target = getBackupTable(name);
    const wanted = new Map(snapshot.tables[name].map((row) => [String(row[primaryKey]), stable(prepared(name, rowForInsert(target, row), undo))]));
    const found = await readTable(name);
    if (found.length !== wanted.size || found.some((row) => stable(row) !== wanted.get(String(row[primaryKey])))) return name;
  }
  return null;
}

// Logs are only added to. A row whose number is taken here gets a new one.
async function mergeLogs(snapshot) {
  for (const name of LOGS) {
    const target = getBackupTable(name);
    const rows = snapshot.tables[name].map((row) => rowForInsert(target, row));
    const content = ({ id: _id, wrappedKey: _key, ...rest }) => stable(rest);
    const here = new Map((await readTable(name)).map((row) => [row.id, content(row)]));
    const known = new Set(here.values());
    for (let i = 0; i < rows.length; i += BATCH) await db.insert(target).values(rows.slice(i, i + BATCH)).onConflictDoNothing().run();
    if (name === 'backupRecords') continue; // its number belongs to its key
    for (const { id, ...rest } of rows) if (here.has(id) && !known.has(content(rest))) await db.insert(target).values(rest).run();
  }
}

// People deleted after the backup was made. The list lives outside the database;
// the sign-up time tells them from somebody who got the same number elsewhere.
async function forgottenPeople(snapshot) {
  const maxId = snapshot.tables.users.reduce((max, u) => Math.max(max, u.id), 0);
  const deleted = await rememberedDeletions(maxId);
  return snapshot.tables.users.filter((u) => deleted.has(`${u.id}:${Math.floor((u.registeredAt?.getTime() ?? 0) / 1000)}`)).map((u) => u.id);
}

// What was under way when the backup was made must not go on now: messages would
// arrive twice and refunds could be paid twice.
async function settle(snapshot) {
  const change = async (statement) => (await db.all(`${statement} RETURNING 1 AS n`)).length;
  const settled = {
    searches: await change('DELETE FROM queue_entries WHERE 1 = 1'),
    chats: await change("UPDATE chats SET status = 'ended', ended_at = unixepoch(), end_reason = 'restore' WHERE status = 'active'"),
    messages: await change("UPDATE outbound_messages SET status = 'dead_letter', failure_kind = 'permanent', last_error = 'RESTORED', lease_until = NULL WHERE status IN ('pending', 'processing', 'sending', 'retryable')"),
    broadcasts: await change("UPDATE broadcast_campaigns SET status = 'cancelled' WHERE status IN ('scheduled', 'queued', 'running')"),
    refunds: await change("UPDATE refunds SET status = 'failed', ambiguous = 1, lease_until = NULL WHERE status IN ('requested', 'approved', 'processing')"),
  };
  await db.run("UPDATE chat_participants SET status = 'ended', ended_at = unixepoch() WHERE status = 'active'");
  await db.run("UPDATE broadcast_recipients SET status = 'cancelled' WHERE status IN ('pending', 'processing')");
  settled.withdrawals = Number((await db.get("SELECT COUNT(*) AS n FROM withdrawal_requests WHERE status IN ('pending', 'preparing')"))?.n ?? 0);
  const people = await forgottenPeople(snapshot);
  await applyDeletions(people);
  settled.deleted = people.length;
  return settled;
}

// The owner has checked the result: the database is an ordinary one again.
export async function acceptRestore(id) {
  const run = await getRun(id);
  if (run?.status !== 'completed') return { ok: false, reason: 'RESTORE_NOT_READY' };
  await markStaging(null, false);
  await setSetting('app', { ...await getSetting('app'), maintenanceMode: false });
  return { ok: true };
}

// Called every minute. True while data is being replaced: nothing else may run then.
export async function restoreInProgress() {
  const run = await db.select().from(restoreRuns).where(eq(restoreRuns.activeSlot, 1)).get();
  if (!run || run.status === 'validated') return false;
  // Longer than any task without a sign of life: go on from the last saved place.
  if (run.updatedAt.getTime() < Date.now() - 10 * 60_000) {
    await db.update(restoreRuns).set({ updatedAt: nowDate() }).where(eq(restoreRuns.id, run.id)).run();
    await next(run);
  }
  return run.status === 'running';
}

export async function restoreStatus(admin) {
  const runs = await db.select().from(restoreRuns).orderBy(desc(restoreRuns.id)).limit(10).all();
  return {
    staging: await isStaging(), hasMembers: await hasMembers(), members: await db.$count(users),
    files: (await collectedFiles(admin.tgId)).map((f) => f.name),
    runs: runs.map(({ report, ...run }) => ({
      ...run, phrase: run.status === 'validated' ? restorePhrase(run) : null,
      createdAtOfBackup: report?.createdAt ?? null, rows: report?.rows ?? null, deleted: report?.deleted ?? 0, settled: report?.settled ?? null,
      progress: run.status === 'running' ? Math.round(((report?.table ?? 0) / TABLES.length) * 100) : null, undo: Boolean(report?.undo),
    })),
  };
}
