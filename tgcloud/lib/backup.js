// Complete logical backup, encrypted export, and isolated-only restore validation.
// Telegram Serverless has no filesystem or raw SQLite dump API. Every schema
// table is read with bounded keyset pages; sensitive content is encrypted before
// InputFile. This is a logical, not transactionally consistent, SQLite snapshot.
import { api, db, kv, InputFile } from 'sdk';
import { and, asc, desc, gt, eq, sql } from 'sdk/db';
import * as schema from '../schema.js';
import { BACKUP_ENCRYPTION_KV_KEY, BACKUP_FORMAT_VERSION, SCHEMA_VERSION, getOwnerIds, getSetting } from './config.js';
import { addSeconds, sha256Hex, nowDate, formatBytes } from './text.js';

const PAGE_SIZE = 500;
const INLINE_CIPHERTEXT_BYTES = 1024 * 1024;
// getFile gives a bot at most 20 MB, so a larger part could never be read back.
const MAX_CHUNK_BYTES = 19 * 1024 * 1024;
const DATE_MARKER = '__hamchat_backup_date_v1__';
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// Explicit inventory is intentional: runtime code must not depend on private
// fields of the SDK table objects. Every table has a single primary key in this
// schema, including the text/key primary keys used by settings and packages.
const TABLE_DEFINITIONS = [
  ['users', 'id', true, false], ['queueEntries', 'id', false, true],
  ['chats', 'id', true, false], ['chatParticipants', 'id', true, true],
  ['chatMessages', 'id', true, false], ['blocks', 'id', true, false],
  ['recentPairs', 'id', true, false], ['friends', 'id', true, false],
  ['friendRequests', 'id', true, false], ['friendshipInvites', 'id', true, false], ['profileLikes', 'id', true, false],
  ['profileMedia', 'id', true, false], ['profileViews', 'id', true, true],
  ['dailyAnswers', 'id', true, false],
  ['reports', 'id', true, false], ['bans', 'id', true, false], ['appeals', 'id', true, false],
  ['violationLogs', 'id', true, false], ['dictionaryWords', 'id', false, true],
  ['allowlistPhrases', 'id', false, true], ['coinTransactions', 'id', true, false],
  ['invoiceOrders', 'id', true, false], ['payments', 'id', true, false],
  ['storePackages', 'id', false, true], ['memberProfiles', 'userId', true, false],
  ['memberGrants', 'id', true, false], ['shopQuotes', 'id', true, false],
  ['promoCodes', 'code', false, true], ['promoUses', 'id', true, false],
  ['giftEvents', 'id', true, false], ['referrals', 'id', true, false],
  ['refWalletTxns', 'id', true, false], ['withdrawalRequests', 'id', true, false],
  ['dailyClaims', 'id', true, false], ['anonThreads', 'id', true, false],
  ['adCampaigns', 'id', true, false], ['adClicks', 'id', true, false],
  ['anonMessages', 'id', true, false], ['reconnectRequests', 'id', true, false],
  ['socialGames', 'id', true, false], ['gameInvites', 'id', true, false],
  ['appSettings', 'key', true, true], ['mediaTypes', 'key', false, true],
  ['botAdmins', 'id', true, false], ['rolePermissions', 'role', false, true],
  ['auditLogs', 'id', true, false], ['securityEvents', 'id', true, false],
  ['adminNotifications', 'id', true, false], ['adminNotes', 'id', true, false],
  ['adminTags', 'id', true, false], ['userPins', 'id', true, false],
  ['broadcastCampaigns', 'id', true, false], ['supportTickets', 'id', true, false],
  ['supportMessages', 'id', true, false], ['backupRecords', 'id', true, false],
  ['outboundMessages', 'id', true, true], ['analyticsEvents', 'id', true, true],
  ['taskRuns', 'id', false, true], ['refunds', 'id', true, false],
  ['paymentAdjustments', 'id', true, false], ['broadcastRecipients', 'id', true, true],
  ['activityDays', 'id', true, true], ['memberNotices', 'id', true, true],
  ['paymentIssues', 'id', true, false], ['abuseStates', 'id', true, true],
  ['wyrAnswers', 'id', true, false], ['adSpend', 'id', true, false],
  ['deletionRecords', 'id', true, false], ['restoreRuns', 'id', true, false],
];

// JavaScript export keys are not SQLite names. Keep the physical names explicit
// so clean-install and backup verification never need SDK-private table fields.
const TABLE_NAMES = {
  users: 'users', queueEntries: 'queue_entries', chats: 'chats',
  chatParticipants: 'chat_participants', chatMessages: 'chat_messages', blocks: 'blocks',
  recentPairs: 'recent_pairs', friends: 'friends', friendRequests: 'friend_requests', friendshipInvites: 'friendship_invites',
  profileLikes: 'profile_likes', profileMedia: 'profile_media', profileViews: 'profile_views',
  dailyAnswers: 'daily_answers', reports: 'reports', bans: 'bans', appeals: 'appeals',
  violationLogs: 'violation_logs', dictionaryWords: 'dictionary_words',
  allowlistPhrases: 'allowlist_phrases', coinTransactions: 'coin_transactions',
  invoiceOrders: 'invoice_orders', payments: 'payments', storePackages: 'store_packages',
  memberProfiles: 'member_profiles', memberGrants: 'member_grants', shopQuotes: 'shop_quotes',
  promoCodes: 'promo_codes', promoUses: 'promo_uses', giftEvents: 'gift_events',
  referrals: 'referrals', refWalletTxns: 'ref_wallet_txns', withdrawalRequests: 'withdrawal_requests',
  dailyClaims: 'daily_claims', anonThreads: 'anon_threads', anonMessages: 'anon_messages',
  adCampaigns: 'ad_campaigns', adClicks: 'ad_clicks',
  reconnectRequests: 'reconnect_requests', socialGames: 'social_games', gameInvites: 'game_invites',
  appSettings: 'app_settings', mediaTypes: 'media_types', botAdmins: 'bot_admins',
  rolePermissions: 'role_permissions', auditLogs: 'audit_logs', securityEvents: 'security_events',
  adminNotifications: 'admin_notifications', adminNotes: 'admin_notes', adminTags: 'admin_tags',
  userPins: 'user_pins', broadcastCampaigns: 'broadcast_campaigns', supportTickets: 'support_tickets',
  supportMessages: 'support_messages', backupRecords: 'backup_records',
  outboundMessages: 'outbound_messages', analyticsEvents: 'analytics_events', taskRuns: 'task_runs',
  refunds: 'refunds', paymentAdjustments: 'payment_adjustments', broadcastRecipients: 'broadcast_recipients',
  activityDays: 'activity_days', memberNotices: 'member_notices', paymentIssues: 'payment_issues',
  abuseStates: 'abuse_states', wyrAnswers: 'wyr_answers', adSpend: 'ad_spend',
  deletionRecords: 'deletion_records', restoreRuns: 'restore_runs',
};

export const BACKUP_TABLE_INVENTORY = TABLE_DEFINITIONS.map(([name, primaryKey, sensitive, reconstructable]) => ({
  name, tableName: TABLE_NAMES[name], primaryKey, sensitive, reconstructable, include: true,
}));

export function getBackupTable(name) {
  const item = BACKUP_TABLE_INVENTORY.find((entry) => entry.name === name);
  if (!item || !schema[name]) throw new Error(`UNKNOWN_BACKUP_TABLE:${name}`);
  return schema[name];
}

export function bytesToBase64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += BASE64[(n >> 18) & 63] + BASE64[(n >> 12) & 63]
      + (b === undefined ? '=' : BASE64[(n >> 6) & 63])
      + (c === undefined ? '=' : BASE64[n & 63]);
  }
  return out;
}

export function base64ToBytes(value) {
  const text = String(value ?? '');
  if (!text || text.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw new Error('INVALID_BASE64');
  const out = [];
  for (let i = 0; i < text.length; i += 4) {
    const a = BASE64.indexOf(text[i]);
    const b = BASE64.indexOf(text[i + 1]);
    const c = text[i + 2] === '=' ? 0 : BASE64.indexOf(text[i + 2]);
    const d = text[i + 3] === '=' ? 0 : BASE64.indexOf(text[i + 3]);
    if (a < 0 || b < 0 || c < 0 || d < 0) throw new Error('INVALID_BASE64');
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    out.push((n >> 16) & 255);
    if (text[i + 2] !== '=') out.push((n >> 8) & 255);
    if (text[i + 3] !== '=') out.push(n & 255);
  }
  return new Uint8Array(out);
}

async function sha256BytesHex(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function concatBytes(parts) {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

function splitBytes(bytes, size) {
  const parts = [];
  for (let offset = 0; offset < bytes.length; offset += size) parts.push(bytes.slice(offset, offset + size));
  return parts;
}

async function readStoredBackupKey() {
  const stored = await kv.get(BACKUP_ENCRYPTION_KV_KEY);
  if (typeof stored !== 'string' || !stored) return null;
  try {
    const bytes = base64ToBytes(stored);
    return bytes.length === 32 ? bytes : null;
  } catch { return null; }
}

async function ensureBackupKey() {
  const existing = await readStoredBackupKey();
  if (existing) return existing;
  // The key is generated once and stored only in serverless kv, never in the
  // repository, backup document, logs, or Telegram message.
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', key));
  await kv.set(BACKUP_ENCRYPTION_KV_KEY, bytesToBase64(raw));
  return raw;
}

// ---- one key per backup ----
// The key of a file is wrapped by the master key and kept beside its record, in
// the database and in kv. Backups never contain these keys. Removing both copies
// makes the file unreadable: that is how a backup expires, because a bot cannot
// delete an old Telegram message.
const dataKeyName = (recordId) => `backupkey:${recordId}`;

async function aes(keyBytes, usage) {
  return await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, [usage]);
}

async function createDataKey(recordId) {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aes(await ensureBackupKey(), 'encrypt'), raw));
  const wrappedKey = bytesToBase64(concatBytes([iv, sealed]));
  await kv.set(dataKeyName(recordId), wrappedKey);
  await db.update(schema.backupRecords).set({ wrappedKey }).where(eq(schema.backupRecords.id, Number(recordId))).run();
  return raw;
}

export async function readDataKey(recordId) {
  const record = await db.select().from(schema.backupRecords).where(eq(schema.backupRecords.id, Number(recordId))).get();
  if (record?.keyDestroyedAt) return null;
  const wrapped = record?.wrappedKey ?? await kv.get(dataKeyName(recordId));
  const master = await readStoredBackupKey();
  if (!wrapped || !master) return null;
  try {
    const bytes = base64ToBytes(wrapped);
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, await aes(master, 'decrypt'), bytes.slice(12)));
  } catch { return null; }
}

export async function destroyExpiredBackups(now = nowDate()) {
  const nowSec = Math.floor(now.getTime() / 1000);
  const due = await db.select({ id: schema.backupRecords.id }).from(schema.backupRecords).where(and(
    sql`${schema.backupRecords.keyDestroyedAt} IS NULL`, sql`${schema.backupRecords.expiresAt} <= ${nowSec}`,
  )).all();
  for (const { id } of due) {
    await kv.delete(dataKeyName(id));
    await db.update(schema.backupRecords).set({ wrappedKey: null, keyDestroyedAt: now }).where(eq(schema.backupRecords.id, id)).run();
  }
  return due.length;
}

// Brings the end of every earlier backup forward, never back.
export async function expireBackupsBefore(date, graceSec) {
  const end = addSeconds(nowDate(), graceSec);
  const endSec = Math.floor(end.getTime() / 1000);
  await db.update(schema.backupRecords).set({ expiresAt: end }).where(and(
    sql`${schema.backupRecords.keyDestroyedAt} IS NULL AND ${schema.backupRecords.keyReference} LIKE 'record:%'`,
    sql`${schema.backupRecords.createdAt} <= ${Math.floor(date.getTime() / 1000)}`,
    sql`(${schema.backupRecords.expiresAt} IS NULL OR ${schema.backupRecords.expiresAt} > ${endSec})`,
  )).run();
}

// When the last of today's backups becomes unreadable; null = there is none.
export async function lastBackupExpiry() {
  const row = await db.get('SELECT MAX(expires_at) AS last FROM backup_records WHERE key_destroyed_at IS NULL AND wrapped_key IS NOT NULL');
  return row?.last ? new Date(Number(row.last) * 1000) : null;
}

async function readTable(name) {
  const item = BACKUP_TABLE_INVENTORY.find((entry) => entry.name === name);
  const table = getBackupTable(name);
  const primary = table[item.primaryKey];
  if (!primary) throw new Error(`NO_BACKUP_KEY:${name}`);
  const rows = [];
  let last = null;
  for (;;) {
    let query = db.select().from(table);
    if (last !== null) query = query.where(gt(primary, last));
    const page = await query.orderBy(asc(primary)).limit(PAGE_SIZE).all();
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
    last = page[page.length - 1][item.primaryKey];
    if (last === null || last === undefined) throw new Error(`BACKUP_PAGINATION_FAILED:${name}`);
  }
  return rows;
}

export async function createBackupSnapshot() {
  const tables = {};
  const counts = {};
  for (const item of BACKUP_TABLE_INVENTORY) {
    if (!item.include) continue;
    const rows = await readTable(item.name);
    // The keys of earlier backups must not travel inside a later one.
    tables[item.name] = item.name === 'backupRecords' ? rows.map((row) => ({ ...row, wrappedKey: null })) : rows;
    counts[item.name] = rows.length;
  }
  return {
    format: 'hamchat-logical-backup',
    formatVersion: BACKUP_FORMAT_VERSION,
    schemaVersion: SCHEMA_VERSION,
    createdAt: new Date().toISOString(),
    tables,
    counts,
  };
}

// Date objects need a type tag because JSON otherwise turns them into strings
// and restore cannot distinguish timestamps from ordinary text fields.
function encodeValue(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error('INVALID_BACKUP_DATE');
    return { [DATE_MARKER]: value.toISOString() };
  }
  if (Array.isArray(value)) return value.map(encodeValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, child] of Object.entries(value)) out[key] = encodeValue(child);
    return out;
  }
  return value;
}

function decodeValue(value) {
  if (Array.isArray(value)) return value.map(decodeValue);
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === DATE_MARKER && typeof value[DATE_MARKER] === 'string') {
      const date = new Date(value[DATE_MARKER]);
      if (Number.isNaN(date.getTime())) throw new Error('INVALID_BACKUP_DATE');
      return date;
    }
    const out = {};
    for (const [key, child] of Object.entries(value)) out[key] = decodeValue(child);
    return out;
  }
  return value;
}

function serializeSnapshot(snapshot) {
  return JSON.stringify(encodeValue(snapshot));
}

function parseSnapshot(plaintext) {
  return decodeValue(JSON.parse(plaintext));
}

export async function createEncryptedBackupDocument(snapshot, { recordId = null } = {}) {
  const plaintext = serializeSnapshot(snapshot);
  const checksum = await sha256Hex(plaintext);
  const key = await aes(recordId ? await createDataKey(recordId) : await ensureBackupKey(), 'encrypt');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext),
  ));
  const document = {
    format: 'hamchat-backup-envelope',
    formatVersion: BACKUP_FORMAT_VERSION,
    schemaVersion: snapshot.schemaVersion,
    createdAt: snapshot.createdAt,
    encrypted: true,
    algorithm: 'AES-256-GCM',
    iv: bytesToBase64(iv),
    checksum,
    checksumAlgorithm: 'SHA-256',
    keyReference: recordId ? `record:${recordId}` : `kv:${BACKUP_ENCRYPTION_KV_KEY}`,
  };
  let chunks = [];
  if (ciphertext.length <= INLINE_CIPHERTEXT_BYTES) {
    document.ciphertext = bytesToBase64(ciphertext);
    document.parts = 1;
  } else {
    // A ciphertext just above the inline threshold still fits in one maximum-
    // sized chunk. Split that case in two so the envelope always has an
    // unambiguous chunked representation (parts >= 2).
    const chunkSize = ciphertext.length <= MAX_CHUNK_BYTES
      ? Math.max(1, Math.ceil(ciphertext.length / 2))
      : MAX_CHUNK_BYTES;
    chunks = splitBytes(ciphertext, chunkSize);
    document.parts = chunks.length;
    document.chunkBytes = chunks.map((part) => part.length);
    document.chunkSha256 = await Promise.all(chunks.map(sha256BytesHex));
  }
  return { document, chunks };
}

export async function validateBackupDocument(input) {
  let document = input;
  if (typeof input === 'string') {
    try { document = JSON.parse(input); } catch { return { ok: false, reason: 'MALFORMED_JSON' }; }
  }
  if (!document || typeof document !== 'object' || Array.isArray(document)) return { ok: false, reason: 'MALFORMED_BACKUP' };
  if (document.format !== 'hamchat-backup-envelope' || document.formatVersion !== BACKUP_FORMAT_VERSION) {
    return { ok: false, reason: 'UNSUPPORTED_BACKUP_VERSION' };
  }
  if (document.schemaVersion !== SCHEMA_VERSION) return { ok: false, reason: 'INCOMPATIBLE_SCHEMA_VERSION' };
  if (document.encrypted !== true || document.algorithm !== 'AES-256-GCM' || document.checksumAlgorithm !== 'SHA-256') {
    return { ok: false, reason: 'UNSAFE_BACKUP_FORMAT' };
  }
  if ((document.keyReference !== `kv:${BACKUP_ENCRYPTION_KV_KEY}` && !/^record:\d{1,12}$/.test(document.keyReference ?? '')) || !/^[0-9a-f]{64}$/.test(document.checksum ?? '')) {
    return { ok: false, reason: 'MALFORMED_BACKUP' };
  }
  try {
    if (base64ToBytes(document.iv).length !== 12) return { ok: false, reason: 'MALFORMED_BACKUP' };
    if (typeof document.ciphertext === 'string') {
      if (base64ToBytes(document.ciphertext).length < 16 || document.parts !== 1) return { ok: false, reason: 'MALFORMED_BACKUP' };
      return { ok: true, document };
    }
    if (!Number.isInteger(document.parts) || document.parts < 2
      || !Array.isArray(document.chunkBytes) || !Array.isArray(document.chunkSha256)
      || document.chunkBytes.length !== document.parts || document.chunkSha256.length !== document.parts) {
      return { ok: false, reason: 'MALFORMED_BACKUP' };
    }
    let total = 0;
    for (let i = 0; i < document.parts; i++) {
      const size = document.chunkBytes[i];
      if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_CHUNK_BYTES
        || !/^[0-9a-f]{64}$/.test(document.chunkSha256[i] ?? '')) return { ok: false, reason: 'MALFORMED_BACKUP' };
      total += size;
    }
    if (!Number.isSafeInteger(total) || total < 32) return { ok: false, reason: 'MALFORMED_BACKUP' };
  } catch { return { ok: false, reason: 'MALFORMED_BACKUP' }; }
  return { ok: true, document };
}

function chunkBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (input?.bytes instanceof Uint8Array) return input.bytes;
  if (input?.bytes instanceof ArrayBuffer) return new Uint8Array(input.bytes);
  throw new Error('INVALID_BACKUP_CHUNK');
}

export async function decryptBackupDocument(input, { chunks = [], keyBytes: givenKey = null } = {}) {
  const validated = await validateBackupDocument(input);
  if (!validated.ok) return validated;
  const document = validated.document;
  const recordId = /^record:(\d+)$/.exec(document.keyReference)?.[1];
  const keyBytes = givenKey ?? (recordId ? await readDataKey(recordId) : await readStoredBackupKey());
  if (!keyBytes) return { ok: false, reason: 'BACKUP_KEY_UNAVAILABLE' };
  try {
    let ciphertext;
    if (typeof document.ciphertext === 'string') {
      ciphertext = base64ToBytes(document.ciphertext);
    } else {
      if (!Array.isArray(chunks) || chunks.length !== document.parts) return { ok: false, reason: 'BACKUP_CHUNKS_REQUIRED' };
      const decoded = chunks.map(chunkBytes);
      for (let i = 0; i < decoded.length; i++) {
        if (decoded[i].length !== document.chunkBytes[i]
          || await sha256BytesHex(decoded[i]) !== document.chunkSha256[i]) {
          return { ok: false, reason: 'CHUNK_CHECKSUM_MISMATCH' };
        }
      }
      ciphertext = concatBytes(decoded);
    }
    const key = await aes(keyBytes, 'decrypt');
    const plaintextBytes = new Uint8Array(await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: base64ToBytes(document.iv),
    }, key, ciphertext));
    const plaintext = new TextDecoder().decode(plaintextBytes);
    const checksum = await sha256Hex(plaintext);
    if (checksum !== document.checksum) return { ok: false, reason: 'CHECKSUM_MISMATCH' };
    const snapshot = parseSnapshot(plaintext);
    if (snapshot.format !== 'hamchat-logical-backup' || snapshot.formatVersion !== BACKUP_FORMAT_VERSION
      || snapshot.schemaVersion !== SCHEMA_VERSION || !snapshot.tables || typeof snapshot.tables !== 'object') {
      return { ok: false, reason: 'INCOMPATIBLE_BACKUP_CONTENT' };
    }
    const expected = new Set(BACKUP_TABLE_INVENTORY.map((item) => item.name));
    for (const name of Object.keys(snapshot.tables)) {
      if (!expected.has(name) || !Array.isArray(snapshot.tables[name])) return { ok: false, reason: 'INCOMPLETE_BACKUP' };
    }
    for (const item of BACKUP_TABLE_INVENTORY) {
      if (!Array.isArray(snapshot.tables[item.name])) return { ok: false, reason: 'INCOMPLETE_BACKUP' };
      if (snapshot.counts && Number(snapshot.counts[item.name]) !== snapshot.tables[item.name].length) {
        return { ok: false, reason: 'BACKUP_COUNT_MISMATCH' };
      }
    }
    return { ok: true, snapshot, checksum };
  } catch (error) {
    return { ok: false, reason: error?.message === 'CHECKSUM_MISMATCH' ? 'CHECKSUM_MISMATCH' : 'DECRYPTION_FAILED' };
  }
}

function rowForInsert(table, row) {
  // SDK table objects expose their columns as properties. Keep this fallback
  // for SDK versions whose column metadata is not enumerable.
  const keys = Object.keys(row).filter((key) => {
    const column = table[key];
    return column && (column.__col || typeof column.name === 'string');
  });
  if (!keys.length) return row;
  const out = {};
  for (const key of keys) out[key] = row[key];
  return out;
}

function validateSnapshotRows(snapshot) {
  const expected = new Set(BACKUP_TABLE_INVENTORY.map((item) => item.name));
  for (const name of Object.keys(snapshot.tables)) if (!expected.has(name)) return 'UNKNOWN_BACKUP_TABLE';
  for (const item of BACKUP_TABLE_INVENTORY) {
    const table = getBackupTable(item.name);
    const rows = snapshot.tables[item.name];
    const seen = new Set();
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return 'MALFORMED_ROW';
      const key = row[item.primaryKey];
      if (key === undefined || key === null || seen.has(String(key))) return 'DUPLICATE_RECORD';
      seen.add(String(key));
      rowForInsert(table, row);
    }
  }
  return null;
}

export async function restoreBackup(input, { isolatedDatabase = false, allowRestore = false, chunks = [] } = {}) {
  // Fail closed by default. There is deliberately no production restore
  // endpoint; callers must explicitly name an isolated, empty test database.
  if (!isolatedDatabase || !allowRestore) return { ok: false, reason: 'RESTORE_ISOLATED_ONLY' };
  const decrypted = await decryptBackupDocument(input, { chunks });
  if (!decrypted.ok) return decrypted;
  const { snapshot } = decrypted;
  const rowError = validateSnapshotRows(snapshot);
  if (rowError) return { ok: false, reason: rowError };
  for (const item of BACKUP_TABLE_INVENTORY) {
    if (await db.$count(getBackupTable(item.name)) > 0) return { ok: false, reason: 'RESTORE_REQUIRES_EMPTY_DATABASE' };
  }
  const counts = {};
  for (const item of BACKUP_TABLE_INVENTORY) {
    const table = getBackupTable(item.name);
    const rows = snapshot.tables[item.name];
    for (const row of rows) {
      const [inserted] = await db.insert(table).values(rowForInsert(table, row)).onConflictDoNothing().returning();
      if (!inserted) return { ok: false, reason: 'DUPLICATE_RECORD', table: item.name };
    }
    counts[item.name] = rows.length;
  }
  return { ok: true, isolated: true, counts };
}

export async function runLogicalBackup({ targetTgId = null, triggeredBy = 'schedule' } = {}) {
  const owners = await getOwnerIds();
  const recipient = Number(targetTgId || owners[0] || 0);
  if (!recipient) return { ok: false, reason: 'NO_BACKUP_OWNER' };
  let record = null;
  const fileIds = [];
  let totalBytes = 0;
  try {
    const retentionDays = Math.max(1, Number((await getSetting('backup'))?.retentionDays ?? 90));
    const startedAt = nowDate();
    const snapshot = await createBackupSnapshot();
    [record] = await db.insert(schema.backupRecords).values({
      kind: 'logical_json_encrypted', status: 'running', formatVersion: BACKUP_FORMAT_VERSION,
      schemaVersion: SCHEMA_VERSION, encrypted: true, checksumAlgorithm: 'SHA-256',
      parts: 1, triggeredBy, startedAt, createdAt: startedAt, expiresAt: addSeconds(startedAt, retentionDays * 86400),
    }).returning();
    if (!record) throw new Error('BACKUP_RECORD_FAILED');
    await db.update(schema.backupRecords).set({ keyReference: `record:${record.id}` }).where(eq(schema.backupRecords.id, record.id)).run();
    const { document, chunks } = await createEncryptedBackupDocument(snapshot, { recordId: record.id });
    const manifestBytes = new TextEncoder().encode(JSON.stringify(document));
    // Send data chunks first; the manifest is the last document and therefore
    // also serves as a completion marker for the owner.
    for (let i = 0; i < chunks.length; i++) {
      const bytes = chunks[i];
      totalBytes += bytes.length;
      const msg = await api.sendDocument({
        chat_id: recipient,
        document: new InputFile(bytes, `hamchat-backup-${snapshot.createdAt.slice(0, 10)}-part-${i + 1}.bin`, { type: 'application/octet-stream' }),
        caption: `HamChat encrypted backup part ${i + 1}/${chunks.length}`,
      });
      const fileId = msg?.document?.file_id ?? msg?.message_id ?? null;
      if (fileId) fileIds.push(String(fileId));
    }
    totalBytes += manifestBytes.length;
    const msg = await api.sendDocument({
      chat_id: recipient,
      document: new InputFile(manifestBytes, `hamchat-backup-${snapshot.createdAt.slice(0, 10)}.json`, { type: 'application/json' }),
      caption: `HamChat encrypted logical backup ${snapshot.createdAt.slice(0, 10)}\nSize: ${formatBytes(totalBytes)}\nSHA-256: ${document.checksum.slice(0, 16)}…`,
    });
    const fileId = msg?.document?.file_id ?? msg?.message_id ?? null;
    if (fileId) fileIds.push(String(fileId));
    const finishedAt = nowDate();
    await db.update(schema.backupRecords).set({
      status: 'completed', parts: chunks.length + 1, bytes: totalBytes,
      sha256: document.checksum, fileIds, note: JSON.stringify(snapshot.counts),
      finishedAt, createdAt: record?.createdAt ?? finishedAt,
    }).where(eq(schema.backupRecords.id, Number(record.id))).run();
    return { ok: true, id: record.id, bytes: totalBytes, sha256: document.checksum, counts: snapshot.counts, fileIds, parts: chunks.length + 1, encrypted: true };
  } catch (error) {
    if (record?.id) {
      await db.update(schema.backupRecords).set({
        status: 'failed', error: String(error?.message ?? error).slice(0, 300), finishedAt: nowDate(), fileIds,
      }).where(eq(schema.backupRecords.id, Number(record.id))).run().catch(() => {});
    }
    return { ok: false, reason: 'BACKUP_FAILED', error: error?.message, fileIds };
  }
}

export async function listRecentBackups(limit = 20) {
  const rows = await db.select().from(schema.backupRecords).orderBy(desc(schema.backupRecords.createdAt)).limit(Math.max(1, Math.min(100, Number(limit) || 20))).all();
  // Even a wrapped key has no business in the panel.
  return rows.map(({ wrappedKey, ...row }) => ({ ...row, readable: Boolean(wrappedKey) }));
}
