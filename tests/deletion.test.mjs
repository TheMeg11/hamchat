// Permanent removal of a member: nothing of them is left anywhere except money
// records without a name, and neither a crash nor a restore brings them back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { apiCalls, db, kv, resetDb } from './mocks/sdk.js';
import { eq } from 'sdk/db';
import { auditLogs, backupRecords, chats, coinTransactions, deletionRecords, payments, reports, users, withdrawalRequests } from '../tgcloud/schema.js';
import { OWNER_IDS_KV_KEY, seedDefaults } from '../tgcloud/lib/config.js';
import { BACKUP_TABLE_INVENTORY, decryptBackupDocument, destroyExpiredBackups, runLogicalBackup } from '../tgcloud/lib/backup.js';
import { applyDeletions, resumeDeletions, runDeletion, startDeletion } from '../tgcloud/lib/deletion.js';
import { createChatAtomic, getActiveChat } from '../tgcloud/lib/matching.js';
import deleteUser from '../tgcloud/endpoints/deleteUser.js';
import { newMember } from './helpers.mjs';

const OWNER = { initData: { user: { id: 100001 } } };
const ADMIN = { tgId: 100001, role: 'owner' };
const code = (expected) => (error) => { assert.equal(error.code, expected, error.stack); return true; };
const userOf = (id) => db.select().from(users).where(eq(users.id, id)).get();

test.beforeEach(async () => {
  resetDb();
  await kv.set(OWNER_IDS_KV_KEY, [100001]);
  await seedDefaults();
});

// Every column of the schema that can hold a member's internal id.
const PERSON = /^(user_id|user_[ab]_id|(sender|recipient|owner|creator|target|requester|referr?er|referred|reporter|reported|liker|liked|viewer|blocker|blocked|initiator|opponent|payer|friend|turn_user|ended_by|referred_by)_id)$/;
// Text left on purpose: codes and references of rows that stay, none of them written by the member.
const CODES = new Set([
  'reports.reason', 'reports.moderator_note', 'reports.status', 'analytics_events.event', 'analytics_events.day', 'referrals.source', 'chats.kind', 'chats.status', 'chats.end_reason',
  'payments.package_id', 'payments.order_id', 'payments.charge_id', 'payments.invoice_payload', 'payments.currency', 'payments.status', 'payments.delivery_status',
  'invoice_orders.id', 'invoice_orders.package_id', 'invoice_orders.charge_id', 'invoice_orders.currency', 'invoice_orders.status',
  'coin_transactions.tx_type', 'ref_wallet_txns.tx_type', 'withdrawal_requests.dest_type', 'withdrawal_requests.status',
  'shop_quotes.id', 'shop_quotes.sku', 'shop_quotes.promo_code', 'shop_quotes.status', 'gift_events.kind', 'gift_events.sku', 'gift_events.status', 'gift_events.idempotency_key',
  'payment_issues.kind', 'payment_issues.code', 'payment_issues.order_id', 'payment_issues.dedupe_key', 'wyr_answers.choice',
]);

test('nothing of a deleted member is left in any table', async () => {
  const user = await (await newMember(701, 'Sara')).row();
  const other = await (await newMember(702, 'Mina')).row();
  let n = 0;
  const planted = [];
  for (const { tableName } of BACKUP_TABLE_INVENTORY) {
    // audit_logs names its target as text and is planted below
    if (['users', 'deletion_records', 'member_profiles', 'audit_logs'].includes(tableName)) continue;
    const columns = await db.all(`SELECT * FROM pragma_table_info('${tableName}')`);
    for (const { name: person } of columns.filter((c) => PERSON.test(c.name))) {
      n++;
      const names = columns.filter((c) => !(c.pk && c.type.toUpperCase() === 'INTEGER'));
      const values = names.map((c) => (c.name === person ? user.id
        : PERSON.test(c.name) ? (tableName === 'chat_participants' ? other.id : 10_000 + n)
          : /ticket_id|chat_id|thread_id|payment_id|campaign_id|question_id/.test(c.name) ? 10_000 + n
            : /TEXT/i.test(c.type) ? (c.name === 'status' ? 'ended' : `"ZZSECRET${n}${c.name}"`) : c.dflt_value && /^\d+$/.test(c.dflt_value) ? Number(c.dflt_value) : n));
      await db.run(`INSERT INTO ${tableName} (${names.map((c) => c.name).join(', ')}) VALUES (${values.map((_, i) => `:v${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`).join(', ')})`,
        Object.fromEntries(values.map((v, i) => [`:v${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`, v])));
      planted.push(`${tableName}.${person}`);
    }
  }
  assert.ok(planted.length > 50, `only ${planted.length} places were planted`);
  await db.run(`INSERT INTO outbound_messages (chat_id, method, params) VALUES (701, 'sendMessage', '"ZZSECRET"')`);
  await db.run(`INSERT INTO support_tickets (user_id, kind, subject, status) VALUES (${user.id}, 'x', 'ZZSECRET', 'open')`);
  const ticket = await db.get(`SELECT MAX(id) AS id FROM support_tickets`);
  await db.run(`INSERT INTO support_messages (ticket_id, sender_role, body) VALUES (${ticket.id}, 'user', 'ZZSECRET')`);
  await db.run(`INSERT INTO audit_logs (action, target_type, target_id, detail) VALUES ('users.banned', 'user', '${user.id}', '"ZZSECRET"')`);
  await db.run(`UPDATE users SET referred_by_id = ${user.id} WHERE id = ${other.id}`);

  const result = await startDeletion(ADMIN, user);
  assert.equal(result.completed, true, JSON.stringify(result));

  const left = [];
  for (const { tableName } of BACKUP_TABLE_INVENTORY) {
    if (tableName === 'deletion_records') continue; // the list of deleted numbers itself
    for (const row of await db.all(`SELECT * FROM ${tableName}`)) {
      for (const [column, value] of Object.entries(row)) {
        const place = `${tableName}.${column}`;
        if (PERSON.test(column) && Number(value) === user.id) left.push(`${place} = id`);
        if (typeof value === 'string' && value.includes('ZZSECRET') && !CODES.has(place)) left.push(`${place} = ${value}`);
        if (Number(value) === 701 && /tg_id|chat_id/.test(column)) left.push(`${place} = Telegram id`);
      }
    }
  }
  assert.deepEqual(left, []);
  assert.ok(await userOf(other.id), 'the other member stays');
});

test('money records stay under a pseudonym, amounts unchanged', async () => {
  const user = await (await newMember(703, 'Sara')).row();
  await db.insert(coinTransactions).values({ userId: user.id, amount: 100, balanceAfter: 100, txType: 'star_purchase', reference: 'star:x', note: 'words' }).run();
  await db.insert(payments).values({ userId: user.id, recipientId: user.id, coins: 100, amount: 5, chargeId: 'charge', invoicePayload: 'order:1', deliveryStatus: 'delivered' }).run();
  const { record } = await startDeletion(ADMIN, user);
  const paid = await db.select().from(payments).get();
  assert.deepEqual([paid.userId, paid.recipientId, paid.amount, paid.chargeId], [-record.id, -record.id, 5, 'charge']);
  const coin = (await db.select().from(coinTransactions).where(eq(coinTransactions.txType, 'star_purchase')).get());
  assert.deepEqual([coin.userId, coin.amount, coin.note], [-record.id, 100, null]);
});

test('the endpoint: owner only, no admins, open money first, exact phrase, neutral audit', async () => {
  const user = await (await newMember(704, 'Sara')).row();
  await assert.rejects(() => deleteUser({ userId: user.id, confirm: true }, { initData: { user: { id: 704 } } }), code('FORBIDDEN'));
  const preview = await deleteUser({ userId: user.id }, OWNER);
  assert.equal(preview.preview, true);
  const input = { userId: user.id, confirm: true, phrase: preview.phrase, reason: 'user_request' };
  await assert.rejects(() => deleteUser({ ...input, phrase: 'yes' }, OWNER), code('PHRASE_MISMATCH'));
  await assert.rejects(() => deleteUser({ ...input, reason: 'because of Sara' }, OWNER), code('REASON_REQUIRED'));
  await db.insert(withdrawalRequests).values({ userId: user.id, amountToman: 1, destType: 'card', destMasked: '1', destFull: '1', status: 'pending' }).run();
  await assert.rejects(() => deleteUser(input, OWNER), code('WITHDRAWAL_PENDING'));
  assert.equal((await userOf(user.id)).status, 'active');
  await db.delete(withdrawalRequests).run();
  assert.equal((await deleteUser(input, OWNER)).completed, true);
  assert.equal(await userOf(user.id), undefined);
  const trail = (await db.select().from(auditLogs).all()).filter((e) => e.action === 'users.deleted');
  assert.deepEqual(trail.map((e) => e.result), ['started', 'ok']);
  assert.doesNotMatch(JSON.stringify(trail), /Sara|704/);
});

test('a running chat ends for the partner; a crash in the middle is completed later', async () => {
  const user = await (await newMember(705, 'Sara')).row();
  const other = await (await newMember(706, 'Mina')).row();
  await createChatAtomic(user.id, other.id);
  await db.insert(reports).values({ reporterId: user.id, reportedId: other.id, reason: 'spam', evidence: 'words' }).run();
  apiCalls.length = 0;
  const run = db.run;
  let calls = 0;
  db.run = (...args) => { if (++calls === 6) throw new Error('worker gone'); return run.apply(db, args); };
  const first = await startDeletion(ADMIN, user).finally(() => { db.run = run; });
  assert.equal(first.completed, false);
  assert.ok(!await getActiveChat(other.id));
  assert.ok(apiCalls.some((c) => c.params?.chat_id === 706), 'the partner is told');
  assert.equal((await userOf(user.id)).status, 'deleted');
  await db.update(deletionRecords).set({ createdAt: new Date(Date.now() - 600_000) }).run();
  assert.equal(await resumeDeletions(), 1);
  assert.equal(await userOf(user.id), undefined);
  const report = await db.select().from(reports).get();
  assert.deepEqual([report.reporterId < 0, report.reportedId, report.evidence], [true, other.id, null]);
  assert.equal((await db.select().from(chats).get()).status, 'ended');
  assert.equal(await resumeDeletions(), 0);
  assert.equal((await runDeletion(1)).completed, true);
});

test('backups: a key of their own, not copied into later ones, gone when they expire', async () => {
  await newMember(707, 'Sara');
  const files = [];
  const { api } = await import('./mocks/sdk.js');
  assert.ok(api);
  const send = async () => {
    apiCalls.length = 0;
    const result = await runLogicalBackup({ targetTgId: 100001 });
    files.push(new TextDecoder().decode(apiCalls.at(-1).params.document.bytes ?? apiCalls.at(-1).params.document.data));
    return result;
  };
  const first = await send();
  await send();
  assert.equal((await decryptBackupDocument(files[0])).ok, true);
  const later = await decryptBackupDocument(files[1]);
  assert.ok(later.snapshot.tables.backupRecords.length >= 1);
  assert.ok(later.snapshot.tables.backupRecords.every((row) => row.wrappedKey === null));
  const record = await db.select().from(backupRecords).where(eq(backupRecords.id, first.id)).get();
  assert.ok(Math.abs(record.expiresAt - Date.now() - 90 * 86400_000) < 60_000);
  assert.equal(await destroyExpiredBackups(), 0);
  await db.update(backupRecords).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(backupRecords.id, first.id)).run();
  assert.equal(await destroyExpiredBackups(), 1);
  assert.equal((await decryptBackupDocument(files[0])).reason, 'BACKUP_KEY_UNAVAILABLE');
  assert.equal(await kv.get(`backupkey:${first.id}`), null);
  assert.equal((await decryptBackupDocument(files[1])).ok, true);
});

test('deleting with "end earlier backups" leaves them one day; a restored copy loses the member again', async () => {
  const user = await (await newMember(708, 'Sara')).row();
  const backup = await runLogicalBackup({ targetTgId: 100001 });
  await startDeletion(ADMIN, user, { expireBackups: true });
  const record = await db.select().from(backupRecords).where(eq(backupRecords.id, backup.id)).get();
  assert.ok(record.expiresAt.getTime() <= Date.now() + 86401_000);
  // As after a restore of an older backup: the person is back, with the record of the deletion missing.
  await db.delete(deletionRecords).run();
  await db.insert(users).values({ ...user }).run();
  await applyDeletions([user.id]);
  assert.equal(await userOf(user.id), undefined);
});
