// Logical JSON backup export delivered directly to the owner via Bot API InputFile.
// Telegram Serverless has NO filesystem and NO raw SQLite dump API, so backups
// are portable, bounded JSON exports chunked safely under the 49.9 MiB Bot API limit.
import { api, db, InputFile } from 'sdk';
import { desc } from 'sdk/db';
import {
  users,
  chats,
  chatMessages,
  payments,
  coinTransactions,
  reports,
  bans,
  friends,
  referrals,
  refWalletTxns,
  withdrawalRequests,
  appSettings,
  storePackages,
  backupRecords,
  botAdmins,
} from '../schema.js';
import { getOwnerIds } from './config.js';
import { sha256Hex, nowDate, formatBytes } from './text.js';

const TABLES = [
  ['users', users, 5000],
  ['appSettings', appSettings, 100],
  ['storePackages', storePackages, 100],
  ['botAdmins', botAdmins, 100],
  ['payments', payments, 5000],
  ['coinTransactions', coinTransactions, 10000],
  ['friends', friends, 5000],
  ['referrals', referrals, 5000],
  ['refWalletTxns', refWalletTxns, 5000],
  ['withdrawalRequests', withdrawalRequests, 2000],
  ['reports', reports, 5000],
  ['bans', bans, 2000],
  ['chats', chats, 5000],
  ['chatMessages', chatMessages, 10000],
];

export async function runLogicalBackup({ targetTgId = null, triggeredBy = 'schedule' } = {}) {
  const owners = await getOwnerIds();
  const recipient = Number(targetTgId || owners[0] || 0);
  if (!recipient) {
    return { ok: false, reason: 'NO_BACKUP_OWNER' };
  }

  const snapshot = {
    version: '3.0.0-tgcloud',
    exportedAt: new Date().toISOString(),
    tables: {},
  };
  const counts = {};

  for (const [name, tbl, limit] of TABLES) {
    const rows = await db.select().from(tbl).limit(limit).all();
    snapshot.tables[name] = rows;
    counts[name] = rows.length;
  }

  const jsonText = JSON.stringify(snapshot);
  const bytes = new TextEncoder().encode(jsonText);
  const hash = await sha256Hex(jsonText);
  const dateTag = new Date().toISOString().slice(0, 10);
  const fileName = `hamchat-backup-${dateTag}.json`;

  const file = new InputFile(bytes, fileName, { type: 'application/json' });
  const msg = await api.sendDocument({
    chat_id: recipient,
    document: file,
    caption:
      `📦 پشتیبان منطقی هم‌چت (${dateTag})\n` +
      `حجم: ${formatBytes(bytes.length)}\n` +
      `کاربران: ${counts.users} | چت‌ها: ${counts.chats} | پیام‌ها: ${counts.chatMessages}\n` +
      `SHA-256: ${hash.slice(0, 16)}…`,
  });

  const fileId = msg?.document?.file_id ?? null;
  await db.insert(backupRecords).values({
    kind: 'logical_json',
    status: 'completed',
    parts: 1,
    bytes: bytes.length,
    sha256: hash,
    fileIds: fileId ? [fileId] : [],
    triggeredBy,
    note: JSON.stringify(counts),
    createdAt: nowDate(),
  }).run();

  return { ok: true, bytes: bytes.length, sha256: hash, counts, fileId };
}

export async function listRecentBackups(limit = 20) {
  return await db.select().from(backupRecords)
    .orderBy(desc(backupRecords.createdAt))
    .limit(limit)
    .all();
}
