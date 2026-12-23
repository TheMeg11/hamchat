// Changes an administrator makes, gifts between members and Stars payments:
// each happens once, survives a crash in the middle and leaves a trace.
import test from 'node:test';
import assert from 'node:assert/strict';
import { apiCalls, BotApiError, cache, db, kv, resetDb, setApiHandler } from './mocks/sdk.js';
import { and, eq } from 'sdk/db';
import {
  auditLogs, blocks, botAdmins, coinTransactions, friends, giftEvents, invoiceOrders, memberGrants, memberNotices, memberProfiles, paymentIssues, payments,
  securityEvents, shopQuotes, users,
} from '../tgcloud/schema.js';
import { OWNER_IDS_KV_KEY, seedDefaults } from '../tgcloud/lib/config.js';
import { adjustCoins, applyGrant } from '../tgcloud/lib/adminOps.js';
import { confirmQuote, createQuote, finishQuotes } from '../tgcloud/lib/commerce.js';
import { createChatAtomic } from '../tgcloud/lib/matching.js';
import { createStarOrder, finishPayments, settleStarPayment } from '../tgcloud/lib/economy.js';
import { finishGrants, grantPeriod } from '../tgcloud/lib/entitlements.js';
import { classifyError, recordError } from '../tgcloud/lib/health.js';
import preCheckout from '../tgcloud/handlers/pre_checkout_query.js';
import updateUser from '../tgcloud/endpoints/updateUser.js';
import updateSettings from '../tgcloud/endpoints/updateSettings.js';
import getAuditLogs from '../tgcloud/endpoints/getAuditLogs.js';
import { newMember } from './helpers.mjs';

const ADMIN = { tgId: 100001, role: 'owner' };
const OWNER = { initData: { user: { id: 100001 } } };
const DAY = 86400_000;
const now = () => Date.now();
const profileOf = (id) => db.select().from(memberProfiles).where(eq(memberProfiles.userId, id)).get();
const userOf = (id) => db.select().from(users).where(eq(users.id, id)).get();
const trail = (action) => db.select().from(auditLogs).where(eq(auditLogs.action, action)).all();
const near = (date, expected) => assert.ok(Math.abs(date.getTime() - expected) < 5000, `${date} is not close to ${new Date(expected)}`);
const befriend = (a, b) => db.insert(friends).values([{ userId: a, friendId: b }, { userId: b, friendId: a }]).run();
const setCoins = (id, coinBalance) => db.update(users).set({ coinBalance }).where(eq(users.id, id)).run();
async function plain(tgId, name) {
  const user = await (await newMember(tgId, name)).row();
  await db.delete(memberProfiles).where(eq(memberProfiles.userId, user.id)).run();
  await setCoins(user.id, 0);
  apiCalls.length = 0;
  return await userOf(user.id);
}
const sentTo = (user) => apiCalls.filter((c) => c.method === 'sendMessage' && Number(c.params.chat_id) === Number(user.tgId)).map((c) => c.params.text);

test.beforeEach(async () => {
  resetDb();
  await kv.set(OWNER_IDS_KV_KEY, [100001]);
  await seedDefaults();
});
test.afterEach(() => setApiHandler(null));

test('two grants at the same moment add up; a repeated one does nothing', async () => {
  const [a, b] = await Promise.all([grantPeriod(7, 'vip30', 30, 'x:1'), grantPeriod(7, 'vip30', 7, 'x:2')]);
  assert.equal(a.duplicate || b.duplicate, false);
  near((await profileOf(7)).vipUntil, now() + 37 * DAY);
  assert.equal((await grantPeriod(7, 'vip30', 30, 'x:1')).duplicate, true);
  near((await profileOf(7)).vipUntil, now() + 37 * DAY);
});

test('a grant cut off by a crash is completed once, also after a later grant', async () => {
  const old = new Date(now() - 300_000);
  await db.insert(memberGrants).values({ userId: 7, sku: 'vip30', purchaseId: 'x:lost', days: 5, createdAt: old }).run();
  await grantPeriod(7, 'vip30', 10, 'x:later');
  assert.equal(await finishGrants(), 1);
  near((await profileOf(7)).vipUntil, now() + 15 * DAY);
  // Cut off after the days were added but before the record was marked.
  await db.update(memberGrants).set({ appliedAt: null }).where(eq(memberGrants.purchaseId, 'x:lost')).run();
  assert.equal(await finishGrants(), 1);
  near((await profileOf(7)).vipUntil, now() + 15 * DAY);
  assert.equal(await finishGrants(), 0);
});

test('admin coin change: the member is told once, in their language, without the reason', async () => {
  const user = await plain(601, 'Sara');
  await db.update(users).set({ language: 'en' }).where(eq(users.id, user.id)).run();
  const target = await userOf(user.id);
  const first = await adjustCoins(ADMIN, target, 40, 'secret reason', 'operation-1');
  assert.deepEqual([first.balance, first.notice.status], [40, 'sent']);
  const again = await adjustCoins(ADMIN, target, 40, 'secret reason', 'operation-1');
  assert.deepEqual([again.duplicate, again.balance, again.notice.status], [true, 40, 'sent']);
  assert.equal((await userOf(user.id)).coinBalance, 40);
  assert.equal(sentTo(user).length, 1);
  assert.match(sentTo(user)[0], /40 coins were added[\s\S]*Balance: 40/);
  assert.doesNotMatch(sentTo(user)[0], /secret|100001/);
});

test('a refused coin change sends nothing and is recorded as failed', async () => {
  const user = await plain(602, 'Sara');
  const result = await adjustCoins(ADMIN, user, -50, 'too much', 'operation-2');
  assert.deepEqual([result.ok, result.reason], [false, 'INSUFFICIENT_COINS']);
  assert.equal(sentTo(user).length, 0);
  const entries = await trail('users.coins_adjusted');
  assert.deepEqual(entries.map((e) => [e.result, e.detail.code, e.correlationId]), [['started', undefined, 'operation-2'], ['failed', 'INSUFFICIENT_COINS', 'operation-2']]);
});

test('admin grant and removal of VIP and pass: notice, previous and new value', async () => {
  const user = await plain(603, 'Sara');
  await applyGrant(ADMIN, user, 'vip', 10, 'help', 'operation-3');
  await applyGrant(ADMIN, user, 'vip', 5, 'help', 'operation-4');
  near((await profileOf(user.id)).vipUntil, now() + 15 * DAY);
  await applyGrant(ADMIN, user, 'vip', 0, 'mistake', 'operation-5');
  assert.equal((await profileOf(user.id)).vipUntil, null);
  await applyGrant(ADMIN, user, 'pass', 3, 'help', 'operation-6');
  assert.equal(sentTo(user).length, 4);
  const [, revoked] = await trail('users.benefit_revoked');
  assert.ok(revoked.before.until > now() / 1000);
  assert.equal(revoked.after.until, null);
});

test('an unreachable member: the change stands and the notice says why it did not arrive', async () => {
  const user = await plain(604, 'Sara');
  setApiHandler((method) => { if (method === 'sendMessage') throw new BotApiError(403, 'Forbidden: bot was blocked by the user'); });
  assert.equal((await adjustCoins(ADMIN, user, 5, 'help', 'operation-7')).notice.status, 'blocked');
  assert.equal((await userOf(user.id)).coinBalance, 5);
  setApiHandler(null);
  const other = await plain(605, 'Mina');
  setApiHandler((method) => { if (method === 'sendMessage') throw new BotApiError(502, 'Bad Gateway'); });
  assert.equal((await adjustCoins(ADMIN, other, 5, 'help', 'operation-8')).notice.status, 'queued');
  assert.equal((await db.select().from(memberNotices).where(eq(memberNotices.userId, other.id)).get()).status, 'queued');
});

test('failed and refused panel operations are part of the audit trail', async () => {
  await db.insert(botAdmins).values({ tgId: 6001, role: 'support', active: true, addedById: 100001 }).run();
  await assert.rejects(() => updateUser({ userId: 1, action: 'ban', reason: 'xxx' }, { initData: { user: { id: 6001 } } }));
  const [denied] = await trail('access.denied');
  assert.deepEqual([denied.result, denied.targetId, denied.actorTgId], ['denied', 'users.ban', 6001]);
  await assert.rejects(() => updateUser({ userId: 999, action: 'ban', reason: 'xxx' }, OWNER));
  const [failed] = await trail('panel.updateUser');
  assert.deepEqual([failed.result, failed.targetId, failed.detail], ['failed', '999', { action: 'ban', code: 'NOT_FOUND' }]);
  await updateSettings({ section: 'matching', value: { searchTimeoutSec: 240 } }, OWNER);
  const list = await getAuditLogs({ scope: 'settings.' }, OWNER);
  assert.deepEqual([list.items[0].before, list.items[0].after], [{ searchTimeoutSec: 300 }, { searchTimeoutSec: 240 }]);
  assert.equal((await getAuditLogs({ result: 'failed' }, OWNER)).total, 1);
});

test('VIP for a friend: paid once, given once, both sides are told', async () => {
  const a = await newMember(611, 'Sara');
  const b = await newMember(612, 'Mina');
  const [sara, mina] = [await a.row(), await b.row()];
  await db.delete(memberProfiles).where(eq(memberProfiles.userId, mina.id)).run();
  await befriend(sara.id, mina.id);
  await setCoins(sara.id, 200);
  await a.tapData('shop:menu');
  await a.tap(/gift:friends/);
  await a.tap(/gift:to:/);
  await a.tap(/gift:give:.*vip30/);
  assert.match(a.text(), /Mina/);
  const confirm = a.buttons()[0].callback_data;
  await Promise.all([a.tapData(confirm), a.tapData(confirm)]);
  assert.equal((await userOf(sara.id)).coinBalance, 80);
  near((await profileOf(mina.id)).vipUntil, now() + 30 * DAY);
  assert.equal((await db.select().from(giftEvents).all()).length, 1);
  assert.equal(sentTo(mina).filter((text) => /Sara برات هدیه فرستاد/.test(text)).length, 1);
});

test('a gift that did not arrive is paid back once', async () => {
  const [sara, mina] = [await plain(617, 'Sara'), await plain(618, 'Mina')];
  await setCoins(sara.id, 500);
  const { chat } = await createChatAtomic(sara.id, mina.id);
  const { quote } = await createQuote(sara.id, 'rose', { recipientId: mina.id, chatId: chat.id });
  setApiHandler((method, params) => { if (Number(params?.chat_id) === mina.tgId) throw new BotApiError(403, 'blocked'); });
  assert.equal((await confirmQuote(sara, quote.id)).refunded, true);
  await confirmQuote(sara, quote.id);
  await finishQuotes();
  assert.equal((await userOf(sara.id)).coinBalance, 500);
  assert.equal((await db.select().from(giftEvents).get()).status, 'refunded');
});

test('VIP for the partner of a running chat: given, and the giver stays anonymous', async () => {
  const [sara, mina] = [await plain(619, 'Sara'), await plain(620, 'Mina')];
  await setCoins(sara.id, 500);
  const { chat } = await createChatAtomic(sara.id, mina.id);
  const { quote } = await createQuote(sara.id, 'vip30', { recipientId: mina.id, chatId: chat.id });
  assert.equal((await confirmQuote(sara, quote.id)).ok, true);
  near((await profileOf(mina.id)).vipUntil, now() + 30 * DAY);
  assert.equal(sentTo(mina).length, 1);
  assert.doesNotMatch(sentTo(mina)[0], /Sara/);
});

test('no VIP gift for strangers, blocked or banned members; nothing is charged', async () => {
  const [sara, mina] = [await plain(613, 'Sara'), await plain(614, 'Mina')];
  await setCoins(sara.id, 500);
  const refused = async () => (await createQuote(sara.id, 'vip30', { recipientId: mina.id })).reason;
  assert.equal(await refused(), 'RECIPIENT_UNAVAILABLE');
  await befriend(sara.id, mina.id);
  const { quote } = await createQuote(sara.id, 'vip30', { recipientId: mina.id });
  await db.insert(blocks).values({ blockerId: mina.id, blockedId: sara.id }).run();
  assert.equal(await refused(), 'RECIPIENT_UNAVAILABLE');
  assert.equal((await confirmQuote(sara, quote.id)).reason, 'RECIPIENT_UNAVAILABLE');
  await db.delete(blocks).run();
  await db.update(users).set({ status: 'banned' }).where(eq(users.id, mina.id)).run();
  assert.equal(await refused(), 'RECIPIENT_UNAVAILABLE');
  assert.equal((await userOf(sara.id)).coinBalance, 500);
  assert.equal(await profileOf(mina.id), undefined);
});

test('a purchase cut off after the payment is completed; one cut off before it is closed', async () => {
  const user = await plain(615, 'Sara');
  const createdAt = new Date(now() - 30 * 60_000);
  const quote = { payerId: user.id, recipientId: user.id, sku: 'msg_pass7', basePrice: 80, finalPrice: 80, status: 'paid', createdAt, expiresAt: createdAt };
  await db.insert(shopQuotes).values([{ id: 'paid', ...quote }, { id: 'unpaid', ...quote }]).run();
  await db.insert(coinTransactions).values({ userId: user.id, amount: -80, balanceAfter: 0, txType: 'shop_purchase', reference: 'shop:paid' }).run();
  assert.equal(await finishQuotes(), 2);
  near((await profileOf(user.id)).messagePassUntil, now() + 7 * DAY);
  assert.equal((await db.select().from(shopQuotes).where(eq(shopQuotes.id, 'unpaid')).get()).status, 'expired');
  assert.equal(await finishQuotes(), 0);
});

const pay = (user, order, charge) => ({ from: { id: user.tgId }, successful_payment: { invoice_payload: order.payload, total_amount: order.amount, currency: 'XTR', telegram_payment_charge_id: charge } });

test('Stars: paid and delivered are separate; repeats, conflicts and refusals are recorded', async () => {
  const user = await plain(616, 'Sara');
  const order = await createStarOrder(user.id, 100, 5);
  await settleStarPayment(pay(user, order, 'charge-1'));
  assert.equal((await db.select().from(payments).get()).deliveryStatus, 'delivered');
  assert.equal((await settleStarPayment(pay(user, order, 'charge-1'))).duplicate, true);
  assert.equal((await settleStarPayment(pay(user, order, 'charge-2'))).ok, false);
  await preCheckout({ id: 'q', from: { id: user.tgId }, invoice_payload: order.payload, currency: 'XTR', total_amount: 5 });
  await preCheckout({ id: 'q', from: { id: user.tgId }, invoice_payload: 'order:none', currency: 'XTR', total_amount: 5 });
  const issues = await db.select().from(paymentIssues).all();
  assert.deepEqual(issues.map((i) => [i.kind, i.code]), [
    ['duplicate', 'SAME_CHARGE'], ['duplicate', 'PAYMENT_CHARGE_CONFLICT'], ['refused', 'ALREADY_PAID'], ['refused', 'ORDER_NOT_FOUND'],
  ]);
  assert.equal((await userOf(user.id)).coinBalance, 100);
  assert.doesNotMatch(JSON.stringify(issues), /charge-/);
});

test('a Stars payment whose delivery was cut off is delivered once by the minute job', async () => {
  const user = await plain(617, 'Sara');
  const order = await createStarOrder(user.id, 100, 5);
  await db.update(invoiceOrders).set({ status: 'paid', chargeId: 'c9', paidAt: new Date(now() - 300_000) }).where(eq(invoiceOrders.id, order.orderId)).run();
  assert.equal(await finishPayments(), 1);
  assert.equal((await userOf(user.id)).coinBalance, 100);
  assert.equal(await finishPayments(), 0);
  assert.equal(await db.$count(paymentIssues), 0);
});

test('runtime errors keep a code and a place, never the text', async () => {
  assert.deepEqual([classifyError(new BotApiError(502, 'x')).temporary, classifyError(new BotApiError(400, 'x')).temporary], [true, false]);
  await recordError('message', new Error('SQLITE_CONSTRAINT: private words of a member'));
  const row = await db.select().from(securityEvents).where(and(eq(securityEvents.kind, 'runtime_error'))).get();
  assert.deepEqual(row.detail, { source: 'message', area: 'database', code: 'SQL_ERROR', temporary: false });
  await cache.delete('rl:errlog:message');
});
