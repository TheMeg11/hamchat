// Permanent removal of a member, decided by the owner. There are no
// transactions, so it runs as small steps that can all be repeated: a crash
// leaves a "running" record and maintenanceTick goes on with it.
//
// What stays: the financial records (amounts, dates, Telegram's charge id), under
// a negative number that belongs to the deletion and not to a person. Everything
// else that identifies the member or was written by them is removed. Messages
// that already are in other people's Telegram cannot be taken back.
import { db, kv, tasks } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { deletionRecords, users } from '../schema.js';
import { expireBackupsBefore, lastBackupExpiry } from './backup.js';
import { nowDate } from './text.js';

const CHUNK = 5000;
const MAX_CHUNKS_PER_RUN = 20;

// [table, condition]. :id = internal id, :tg = Telegram id, both as numbers.
const REMOVE = [
  ['outbound_messages', 'chat_id = :tg'],
  ['queue_entries', 'user_id = :id'],
  ['support_messages', 'ticket_id IN (SELECT id FROM support_tickets WHERE user_id = :id)'],
  ['support_tickets', 'user_id = :id'],
  // A conversation belongs to both sides, but it cannot be kept without the words of one of them.
  ['chat_messages', 'chat_id IN (SELECT id FROM chats WHERE user_a_id = :id OR user_b_id = :id) OR sender_id = :id OR recipient_id = :id'],
  ['anon_messages', 'owner_id = :id OR sender_id = :id'],
  ['anon_threads', 'owner_id = :id OR sender_id = :id'],
  ['chat_participants', 'user_id = :id'],
  ['recent_pairs', 'user_a_id = :id OR user_b_id = :id'],
  ['reconnect_requests', 'requester_id = :id OR target_id = :id'],
  ['social_games', 'initiator_id = :id OR opponent_id = :id OR turn_user_id = :id'],
  ['game_invites', 'creator_id = :id OR target_id = :id'],
  ['blocks', 'blocker_id = :id OR blocked_id = :id'],
  ['friends', 'user_id = :id OR friend_id = :id'],
  ['friend_requests', 'requester_id = :id OR target_id = :id'],
  ['friendship_invites', 'owner_id = :id'],
  ['profile_likes', 'liker_id = :id OR liked_id = :id'],
  ['profile_views', 'viewer_id = :id OR target_id = :id'],
  ['profile_media', 'user_id = :id'],
  ['daily_answers', 'user_id = :id'],
  ['daily_claims', 'user_id = :id'],
  ['activity_days', 'user_id = :id'],
  ['member_notices', 'user_id = :id'],
  ['abuse_states', 'user_id = :id'],
  ['violation_logs', 'user_id = :id'],
  ['appeals', 'user_id = :id'],
  ['bans', 'user_id = :id'],
  ['reports', 'reported_id = :id'],
  ['admin_notes', 'user_id = :id'],
  ['admin_tags', 'user_id = :id'],
  ['user_pins', 'user_id = :id'],
  ['broadcast_recipients', 'user_id = :id'],
  ['promo_uses', 'user_id = :id'],
  ['member_grants', 'user_id = :id'],
  ['member_profiles', 'user_id = :id'],
];

// [table, assignments, condition]. :p is the pseudonym.
const REWRITE = [
  ['chats', 'user_a_id = :p, meta = NULL, live_bal_text_a = NULL, live_bal_text_b = NULL', 'user_a_id = :id'],
  ['chats', 'user_b_id = :p, meta = NULL, live_bal_text_a = NULL, live_bal_text_b = NULL', 'user_b_id = :id'],
  ['chats', 'ended_by_id = :p, meta = NULL, live_bal_text_a = NULL, live_bal_text_b = NULL', 'ended_by_id = :id'],
  // A report about somebody else stays; the quoted conversation does not.
  ['reports', 'reporter_id = :p, evidence = NULL', 'reporter_id = :id'],
  ['analytics_events', 'user_id = :p, metadata = NULL, dedupe_key = NULL', 'user_id = :id'],
  ['ad_clicks', 'user_id = :p', 'user_id = :id'],
  ['wyr_answers', 'user_id = :p', 'user_id = :id'],
  ['referrals', 'referrer_id = :p', 'referrer_id = :id'],
  ['referrals', 'referred_id = :p', 'referred_id = :id'],
  ['users', 'referred_by_id = NULL', 'referred_by_id = :id'],
  // Money: amounts and dates only.
  ['payment_issues', 'user_id = :p', 'user_id = :id'],
  ['refunds', "reason = 'deleted member', telegram_result = NULL, last_error = NULL", 'payment_id IN (SELECT id FROM payments WHERE user_id = :id OR recipient_id = :id)'],
  ['payments', 'user_id = :p', 'user_id = :id'],
  ['payments', 'recipient_id = :p', 'recipient_id = :id'],
  ['invoice_orders', 'payer_id = :p', 'payer_id = :id'],
  ['invoice_orders', 'recipient_id = :p', 'recipient_id = :id'],
  ['coin_transactions', "user_id = :p, note = NULL, reference = 'deleted:' || id", 'user_id = :id'],
  ['shop_quotes', 'payer_id = :p', 'payer_id = :id'],
  ['shop_quotes', 'recipient_id = :p', 'recipient_id = :id'],
  ['gift_events', 'sender_id = :p', 'sender_id = :id'],
  ['gift_events', 'recipient_id = :p', 'recipient_id = :id'],
  ['ref_wallet_txns', "user_id = :p, note = NULL, reference = 'deleted:' || id", 'user_id = :id'],
  ['withdrawal_requests', "user_id = :p, dest_masked = '', dest_full = '', tracking_code = NULL, admin_note = NULL", 'user_id = :id'],
  // The log keeps that something was done and by whom, not to whom or with what words.
  ['audit_logs', "target_id = :pt, detail = NULL, before = NULL, after = NULL", "target_type = 'user' AND target_id = :idt"],
];

const count = async (table, where, params) => Number((await db.get(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, pick(where, params)))?.n ?? 0);
// Only the parameters a statement really has.
const pick = (text, params) => Object.fromEntries(Object.entries(params).filter(([name]) => new RegExp(`${name}\\b`).test(text)));

// Money that is still on its way has to be settled first.
export async function deletionBlockers(user) {
  const params = { ':id': user.id };
  const checks = await Promise.all([
    count('withdrawal_requests', "user_id = :id AND status IN ('pending', 'preparing')", params),
    count('refunds', "payment_id IN (SELECT id FROM payments WHERE user_id = :id) AND (ambiguous = 1 OR status IN ('requested', 'processing', 'ambiguous'))", params),
    count('payments', "(user_id = :id OR recipient_id = :id) AND status = 'succeeded' AND delivery_status != 'delivered'", params),
    count('invoice_orders', "payer_id = :id AND status = 'paid' AND charge_id NOT IN (SELECT charge_id FROM payments)", params),
  ]);
  return ['WITHDRAWAL_PENDING', 'REFUND_OPEN', 'DELIVERY_OPEN', 'ORDER_OPEN'].filter((_, i) => checks[i] > 0);
}

export async function deletionPreview(user) {
  const params = { ':id': user.id, ':tg': Number(user.tgId) };
  const [blockers, messages, chats, paid, banned, backupsClearAt] = await Promise.all([
    deletionBlockers(user),
    count('chat_messages', 'sender_id = :id OR recipient_id = :id', params),
    count('chats', 'user_a_id = :id OR user_b_id = :id', params),
    count('payments', 'user_id = :id', params),
    count('bans', 'user_id = :id AND active = 1', params),
    lastBackupExpiry(),
  ]);
  return { blockers, messages, chats, payments: paid, coins: user.coinBalance, refBalance: user.refBalance, banned: banned > 0, backupsClearAt };
}

export const deletionPhrase = (user) => `حذف ${user.publicId ?? user.id}`;

// A restored backup may be older than the deletion, so who was deleted is also
// kept outside the database: number and sign-up time, 2000 people per key.
const forgetKey = (userId) => `deleted:${Math.floor(userId / 2000)}`;

async function rememberDeletion(user) {
  const entry = `${user.id}:${Math.floor(user.registeredAt.getTime() / 1000)}`;
  const known = (await kv.get(forgetKey(user.id))) ?? [];
  if (!known.includes(entry)) await kv.set(forgetKey(user.id), [...known, entry]);
}

export async function rememberedDeletions(maxUserId) {
  const all = new Set();
  for (let i = 0; i <= Math.floor(maxUserId / 2000); i++) for (const entry of (await kv.get(`deleted:${i}`)) ?? []) all.add(entry);
  return all;
}

export async function startDeletion(admin, user, { expireBackups = false } = {}) {
  const [record] = await db.insert(deletionRecords).values({ userId: user.id, requestedByTgId: admin.tgId, step: 'close' })
    .onConflictDoNothing({ target: deletionRecords.userId }).returning();
  const row = record ?? await db.select().from(deletionRecords).where(eq(deletionRecords.userId, user.id)).get();
  await rememberDeletion(user);
  // From here on the routers and every search ignore the account.
  await db.update(users).set({ status: 'deleted', deletedAt: nowDate(), state: null }).where(eq(users.id, user.id)).run();
  const result = await runDeletion(row.id);
  if (expireBackups) {
    // A fresh backup without the member first, then one day for it to arrive.
    await tasks.enqueue('sendBackup', { targetTgId: admin.tgId, triggeredBy: 'after_deletion' }, { delay: 5 }).catch(() => {});
    await expireBackupsBefore(nowDate(), 86400);
    await db.update(deletionRecords).set({ backupsClearAt: await lastBackupExpiry() }).where(eq(deletionRecords.id, row.id)).run();
  }
  return result;
}

const mark = (id, values) => db.update(deletionRecords).set(values).where(and(eq(deletionRecords.id, id), sql`${deletionRecords.status} != 'completed'`)).run();

export async function runDeletion(recordId) {
  const record = await db.select().from(deletionRecords).where(eq(deletionRecords.id, Number(recordId))).get();
  if (!record || record.status === 'completed') return { ok: true, completed: Boolean(record), record };
  try {
    const counts = await removeEverything(record);
    if (!counts) return { ok: true, completed: false, record };
    await mark(record.id, { status: 'completed', step: null, counts, lastError: null, completedAt: nowDate(), backupsClearAt: await lastBackupExpiry() });
    return { ok: true, completed: true, record: await db.select().from(deletionRecords).where(eq(deletionRecords.id, record.id)).get() };
  } catch (error) {
    console.error('deletion interrupted:', record.id, error?.message);
    await mark(record.id, { status: 'failed', lastError: String(error?.code ?? error?.name ?? 'ERROR').slice(0, 60) });
    return { ok: true, completed: false, record };
  }
}

// Returns null when there is more to do than one run should.
async function removeEverything(record) {
  const user = await db.select().from(users).where(eq(users.id, record.userId)).get();
  const params = { ':id': record.userId, ':idt': String(record.userId), ':tg': Number(user?.tgId ?? 0), ':p': -record.id, ':pt': String(-record.id) };
  const counts = { ...record.counts };
  if (user) {
    const { closeUserActivity } = await import('./sanctions.js');
    await closeUserActivity(user.id, 'ended');
  }
  let chunks = 0;
  await mark(record.id, { step: 'remove' });
  for (const [table, where] of REMOVE) {
    for (;;) {
      const left = await count(table, where, params);
      if (!left) break;
      if (++chunks > MAX_CHUNKS_PER_RUN + REMOVE.length) { await mark(record.id, { counts }); return null; }
      const key = table === 'member_profiles' ? 'user_id' : 'id';
      await db.run(`DELETE FROM ${table} WHERE ${key} IN (SELECT ${key} FROM ${table} WHERE ${where} LIMIT ${CHUNK})`, pick(where, params));
      counts[table] = (counts[table] ?? 0) + Math.min(left, CHUNK);
    }
  }
  await mark(record.id, { step: 'rewrite', counts });
  for (const [table, assignments, where] of REWRITE) {
    const n = await count(table, where, params);
    if (!n) continue;
    await db.run(`UPDATE ${table} SET ${assignments} WHERE ${where}`, pick(`${assignments} ${where}`, params));
    counts[table] = (counts[table] ?? 0) + n;
  }
  // The account itself comes last: until then the steps above can be repeated.
  await db.run('DELETE FROM users WHERE id = :id', { ':id': record.userId });
  return counts;
}

export async function resumeDeletions(limit = 2) {
  const cutoff = Math.floor(Date.now() / 1000) - 120;
  const open = await db.select({ id: deletionRecords.id }).from(deletionRecords)
    .where(and(sql`${deletionRecords.status} != 'completed'`, sql`${deletionRecords.createdAt} < ${cutoff}`)).limit(limit).all();
  for (const { id } of open) await runDeletion(id);
  return open.length;
}

// After a restore: the backup may be older than a deletion. `deletedIds` comes
// from rememberedDeletions().
export async function applyDeletions(deletedIds) {
  for (const userId of deletedIds) {
    await db.insert(deletionRecords).values({ userId, requestedByTgId: 0, step: 'restore' }).onConflictDoNothing({ target: deletionRecords.userId }).run();
    await db.update(deletionRecords).set({ status: 'running' }).where(eq(deletionRecords.userId, userId)).run();
    const { id } = await db.select({ id: deletionRecords.id }).from(deletionRecords).where(eq(deletionRecords.userId, userId)).get();
    for (let i = 0; i < 200; i++) if ((await runDeletion(id)).completed) break;
    if (await db.$count(users, eq(users.id, userId))) throw new Error('DELETION_NOT_APPLIED');
  }
}
