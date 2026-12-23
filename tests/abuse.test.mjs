// Spam guard, profile review, and recovery of older or cut-off money rows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { apiCalls, cache, db, kv, resetDb } from './mocks/sdk.js';
import { eq } from 'sdk/db';
import { abuseStates, appSettings, auditLogs, bans, chatMessages, giftEvents, memberProfiles, memberGrants, outboundMessages, payments, profileMedia, refWalletTxns, shopQuotes, users, withdrawalRequests } from '../tgcloud/schema.js';
import { OWNER_IDS_KV_KEY, getSetting, seedDefaults, setSetting } from '../tgcloud/lib/config.js';
import { addPoints, checkMessage, restriction } from '../tgcloud/lib/abuse.js';
import { publicView } from '../tgcloud/lib/profile.js';
import { createChatAtomic } from '../tgcloud/lib/matching.js';
import { relayChatMessage } from '../tgcloud/lib/chat.js';
import { confirmQuote, createQuote, finishQuotes } from '../tgcloud/lib/commerce.js';
import { creditCoins, createStarOrder, finishPayments, settleStarPayment } from '../tgcloud/lib/economy.js';
import { finishWithdrawals, requestWithdrawal } from '../tgcloud/lib/refWallet.js';
import reviewProfile from '../tgcloud/endpoints/reviewProfile.js';
import getModeration from '../tgcloud/endpoints/getModeration.js';
import updateSettings from '../tgcloud/endpoints/updateSettings.js';
import getSystem from '../tgcloud/endpoints/getSystem.js';
import getDashboard from '../tgcloud/endpoints/getDashboard.js';
import { newMember, photo } from './helpers.mjs';

const OWNER = { initData: { user: { id: 100001 } } };
const textsTo = (tgId) => apiCalls.filter((c) => c.method === 'sendMessage' && Number(c.params.chat_id) === tgId).map((c) => c.params.text);
const old = new Date(Date.now() - 3600_000);

test.beforeEach(async () => {
  resetDb();
  await kv.set(OWNER_IDS_KV_KEY, [100001]);
  await seedDefaults();
});

test('a burst is stopped before it costs coins, and told once per step', async () => {
  const a = await (await newMember(801, 'Sara')).row();
  const b = await (await newMember(802, 'Mina')).row();
  await createChatAtomic(a.id, b.id);
  await creditCoins(a.id, 500, 'admin_adjust', { reference: 'test' });
  apiCalls.length = 0;
  const results = [];
  for (let i = 0; i < 20; i++) results.push(await relayChatMessage(await (async () => db.select().from(users).where(eq(users.id, a.id)).get())(), { message_id: 100 + i, text: `پیام شماره ${i} برای تو` }));
  const passed = results.filter((r) => r.ok).length;
  assert.ok(passed >= 15 && passed < 20, `${passed} passed`);
  assert.equal(await db.$count(chatMessages, eq(chatMessages.senderId, a.id)), passed);
  const queued = await db.$count(outboundMessages, eq(outboundMessages.chatId, 802));
  assert.equal(textsTo(802).length + queued, passed, 'refused messages do not reach the partner');
  const state = await db.select().from(abuseStates).get();
  assert.equal(state.score, 3 * Math.ceil((20 - passed) / 20));
});

test('steps: reminder, slower, pause, list for administrators; never a ban; points fade', async () => {
  const user = await (await newMember(803, 'Sara')).row();
  apiCalls.length = 0;
  const levels = [];
  for (let i = 0; i < 16; i++) levels.push(await addPoints(user, 'contact'));
  assert.deepEqual([levels[0], levels[1], levels[3], levels[6], levels[14]], [0, 1, 2, 3, 4]);
  assert.equal(await restriction(user), 'PAUSED');
  assert.equal((await db.select().from(users).where(eq(users.id, user.id)).get()).status, 'active');
  const told = textsTo(803);
  assert.equal(told.length, 4, told.join('\n---\n'));
  assert.ok(!told.join().includes('امتیاز'));
  // Fifteen minutes later the pause is over; after some hours the score is gone.
  await db.update(abuseStates).set({ restrictedUntil: old, updatedAt: new Date(Date.now() - 24 * 3600_000) }).run();
  assert.equal(await restriction(user, { sending: true }), null);
  assert.equal(await addPoints(user, 'contact'), 0);
});

test('swearing never leads to a permanent ban by the bot, whatever an earlier version saved', async () => {
  await db.insert(appSettings).values({ key: 'moderation', value: { profanityEscalationHours: [24, 0] } })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: { profanityEscalationHours: [24, 0] } } }).run();
  await cache.delete('setting:moderation');
  const user = await (await newMember(811, 'Sara')).row();
  await db.update(users).set({ profanityCount: 9 }).where(eq(users.id, user.id)).run();
  const mate = await (await newMember(812, 'Mina')).row();
  await createChatAtomic(user.id, mate.id);
  await relayChatMessage(await db.select().from(users).where(eq(users.id, user.id)).get(), { message_id: 1, text: 'کونی' });
  const ban = await db.select().from(bans).get();
  assert.ok(ban.expiresAt.getTime() - Date.now() < 25 * 3600_000);
  await assert.rejects(() => updateSettings({ section: 'moderation', value: { profanityEscalationHours: [24, 0] } }, OWNER));
});

test('messages to new people have a limit per hour; the known partner has none', async () => {
  const user = await (await newMember(813, 'Sara')).row();
  await setSetting('antispam', { ...await getSetting('antispam'), strangersPerHour: 2 });
  const results = [];
  for (let i = 0; i < 3; i++) results.push(await checkMessage(user, `سلام ${i}`, { strangerId: 9000 + i }));
  assert.deepEqual(results, [null, null, 'RATE']);
  assert.equal(await checkMessage(user, 'سلام', {}), null);
});

test('two offences at the same moment both count; administrators are left out', async () => {
  const user = await (await newMember(804, 'Sara')).row();
  await Promise.all([1, 2, 3].map(() => addPoints(user, 'contact')));
  assert.equal((await db.select().from(abuseStates).get()).score, 6);
  const owner = await (await newMember(100001, 'Boss')).row();
  assert.equal(await addPoints(owner, 'contact'), 0);
  assert.equal(await db.$count(abuseStates), 1);
});

test('one long text to many people is refused, short greetings are not', async () => {
  const user = await (await newMember(805, 'Sara')).row();
  const long = 'سلام عزیزم به کانال من سر بزن';
  assert.deepEqual([await checkMessage(user, long), await checkMessage(user, `${long}!!`), await checkMessage(user, long), await checkMessage(user, long)], [null, null, null, 'REPEAT']);
  for (let i = 0; i < 6; i++) assert.equal(await checkMessage(user, 'سلام'), null);
});

test('switching it off stops everything; an unreachable step is refused', async () => {
  const user = await (await newMember(806, 'Sara')).row();
  await addPoints(user, 'contact');
  await assert.rejects(() => updateSettings({ section: 'antispam', value: { slowAt: 2 } }, OWNER));
  await updateSettings({ section: 'antispam', value: { enabled: false } }, OWNER);
  for (let i = 0; i < 30; i++) assert.equal(await checkMessage(user, 'یک متن بلند و تکراری'), null);
});

test('review: hidden until approved, one refusal message, a changed bio is not approved', async () => {
  const m = await newMember(807, 'Sara');
  await m.say(null, photo('second')).catch(() => {});
  const user = await m.row();
  await db.insert(profileMedia).values([{ userId: user.id, kind: 'photo', fileId: 'f1', fileUniqueId: 'u1' }, { userId: user.id, kind: 'photo', fileId: 'f2', fileUniqueId: 'u2' }]).onConflictDoNothing().run();
  await db.update(users).set({ bio: 'اهل کوه', bioStatus: 'pending' }).where(eq(users.id, user.id)).run();
  const row = async () => db.select().from(users).where(eq(users.id, user.id)).get();
  const seen = async () => { const v = await publicView(await row()); return [(await v.media()).map((x) => x.fileId), v.bio]; };
  assert.deepEqual(await seen(), [[], '']);
  const { items } = await getModeration({ tab: 'profiles' }, OWNER);
  const item = items.find((x) => x.userId === user.id);
  assert.equal(item.bio, 'اهل کوه');
  assert.equal((await getDashboard({}, OWNER)).badges.profiles, items.length);
  const f1 = item.media.find((x) => x.fileId === 'f1');
  const f2 = item.media.find((x) => x.fileId === 'f2');
  // The bio changes while the administrator is reading.
  await db.update(users).set({ bio: 'متن تازه' }).where(eq(users.id, user.id)).run();
  apiCalls.length = 0;
  const media = [{ id: f1.id, ok: true }, { id: f2.id, ok: false }];
  const result = await reviewProfile({ userId: user.id, media, bio: { ok: true, text: 'اهل کوه' } }, OWNER);
  assert.deepEqual([result.approved, result.rejected, result.bio, result.skipped], [1, 1, null, 1]);
  await reviewProfile({ userId: user.id, media }, OWNER);
  assert.equal(textsTo(807).length, 1);
  assert.deepEqual(await seen(), [['f1'], '']);
  await setSetting('moderation', { ...await getSetting('moderation'), profileReview: 'after' });
  assert.deepEqual(await seen(), [['f1'], 'متن تازه'], 'refused stays hidden in both modes');
  assert.doesNotMatch(JSON.stringify(await db.select().from(auditLogs).all()), /اهل کوه|متن تازه/);
  await assert.rejects(() => reviewProfile({ userId: user.id, media: [{ id: 1 }] }, OWNER));
});

test('a withdrawal is never lost between the balance and the request', async () => {
  const user = await (await newMember(808, 'Sara')).row();
  const fund = async (n) => {
    await db.update(users).set({ refBalance: 200_000 }).where(eq(users.id, user.id)).run();
    await db.delete(refWalletTxns).run();
    await db.insert(refWalletTxns).values({ userId: user.id, amountToman: 200_000, balanceAfter: 200_000, txType: 'commission', reference: `c${n}` }).run();
    await db.delete(withdrawalRequests).run();
  };
  const crashAt = async (table) => {
    const insert = db.insert;
    db.insert = (t) => { if (t === table) throw new Error('worker gone'); return insert.call(db, t); };
    await assert.rejects(() => requestWithdrawal(user.id, '6037991234567893')).finally(() => { db.insert = insert; });
    await db.update(withdrawalRequests).set({ createdAt: old }).run();
    await finishWithdrawals();
    assert.equal((await db.select().from(withdrawalRequests).get()).status, 'preparing'); // one look is not enough
    await finishWithdrawals();
  };
  await fund(1);
  await crashAt(refWalletTxns); // the balance was lowered, nothing else written
  let req = await db.select().from(withdrawalRequests).get();
  assert.equal(req.status, 'pending');
  assert.equal((await db.select().from(refWalletTxns).where(eq(refWalletTxns.reference, `wd:${req.id}`)).get()).amountToman, -200_000);
  await fund(2);
  await db.insert(withdrawalRequests).values({ userId: user.id, amountToman: 200_000, destType: 'card', destMasked: 'x', destFull: 'x', status: 'preparing', createdAt: old }).run();
  await finishWithdrawals();
  await finishWithdrawals(); // crashed before the balance was lowered
  assert.equal(await db.$count(withdrawalRequests), 0);
  assert.equal((await db.select().from(users).where(eq(users.id, user.id)).get()).refBalance, 200_000);
  assert.equal((await requestWithdrawal(user.id, '6037991234567893')).request.status, 'pending');
});

test('purchases and payments from before the delivery marks are closed, not repeated', async () => {
  const user = await (await newMember(809, 'Sara')).row();
  const mate = await (await newMember(810, 'Mina')).row();
  await creditCoins(user.id, 2000, 'admin_adjust', { reference: 'fund' });
  const buy = async (payer, sku, extra) => { const { quote } = await createQuote(payer.id, sku, extra); assert.equal((await confirmQuote(payer, quote.id)).ok, true); return quote; };
  await buy(user, 'theme_ocean');
  await buy(user, 'vip30');
  const { chat } = await createChatAtomic(user.id, mate.id);
  await buy(user, 'rose', { recipientId: mate.id, chatId: chat.id });
  const boss = await (await newMember(100001, 'Boss')).row();
  await buy(boss, 'theme_fire');
  const order = await createStarOrder(user.id, 100, 5);
  const paid = { from: { id: 809 }, successful_payment: { invoice_payload: order.payload, total_amount: order.amount, currency: 'XTR', telegram_payment_charge_id: 'charge-legacy' } };
  const settled = await settleStarPayment(paid);
  assert.equal(settled.ok, true, settled.reason);
  // As an older version left them.
  await db.update(memberProfiles).set({ theme: 'garden' }).where(eq(memberProfiles.userId, user.id)).run();
  await db.update(shopQuotes).set({ deliveredAt: null, createdAt: old }).run();
  await db.update(memberGrants).set({ days: null, appliedAt: null }).run();
  await db.update(payments).set({ deliveryStatus: 'pending', deliveredAt: null }).run();
  await db.run(`UPDATE invoice_orders SET paid_at = unixepoch() - 600`);
  const snapshot = async () => JSON.stringify([await db.select().from(users).all(), await db.select().from(memberProfiles).all(), await db.select().from(memberGrants).all(), await db.select().from(giftEvents).all(), await db.all('SELECT id, amount FROM coin_transactions')]);
  const before = await snapshot();
  apiCalls.length = 0;
  await finishQuotes();
  await finishPayments();
  assert.equal(await snapshot(), before);
  assert.deepEqual(apiCalls, []);
  assert.ok((await db.select().from(shopQuotes).all()).every((q) => q.status === 'paid' && q.deliveredAt));
  assert.equal((await db.select().from(payments).get()).deliveryStatus, 'delivered');
});

test('system page: errors by place, open payment problems, no message texts', async () => {
  const { recordError } = await import('../tgcloud/lib/health.js');
  await recordError('message', new Error('متن خصوصی'));
  const page = await getSystem({}, OWNER);
  assert.equal(page.health.errorCount, 1);
  assert.deepEqual([page.health.errors[0].source, page.health.errors[0].area], ['message', 'code']);
  assert.doesNotMatch(JSON.stringify(page), /خصوصی/);
});
