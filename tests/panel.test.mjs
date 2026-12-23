import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resetDb, kv, db, apiCalls } from './mocks/sdk.js';
import { eq } from 'sdk/db';
import { adClicks, auditLogs, bans, botAdmins, chatMessages, chats, payments, profileMedia, reports, rolePermissions, users, withdrawalRequests } from '../tgcloud/schema.js';
import { getSetting, seedDefaults, OWNER_IDS_KV_KEY } from '../tgcloud/lib/config.js';
import { getProductPrice } from '../tgcloud/lib/commerce.js';
import { reconnectCoinCost } from '../tgcloud/lib/reconnect.js';
import { ensureUser, getActiveBan } from '../tgcloud/lib/users.js';
import { createStarOrder, getMessageCost, settleStarPayment } from '../tgcloud/lib/economy.js';

const endpoints = {};
for (const file of fs.readdirSync(new URL('../tgcloud/endpoints/', import.meta.url))) {
  endpoints[file.slice(0, -3)] = (await import(`../tgcloud/endpoints/${file}`)).default;
}
const as = (id) => ({ initData: { user: { id } } });
const OWNER = as(100001);
const code = (expected) => (error) => { assert.equal(error.code, expected, error.stack); return true; };
const account = async (id, name = 'کاربر') => (await ensureUser({ id, first_name: name })).user;
const row = (table, id) => db.select().from(table).where(eq(table.id, id)).get();
const audited = (action) => db.$count(auditLogs, eq(auditLogs.action, action));

test.beforeEach(async () => {
  resetDb();
  await kv.set(OWNER_IDS_KV_KEY, [100001]);
  await seedDefaults();
});

test('every panel endpoint rejects anonymous callers and non-admins before doing anything', async () => {
  await account(5001);
  for (const [name, endpoint] of Object.entries(endpoints)) {
    await assert.rejects(() => endpoint({}, {}), undefined, `${name} accepted an anonymous call`);
    await assert.rejects(() => endpoint({}, as(5001)), (e) => /FORBIDDEN|OWNER_ONLY/.test(e.code), `${name} accepted a non-admin`);
  }
});

test('owner-only operations stay closed to every role, even with a stale permission row', async () => {
  await db.insert(botAdmins).values({ tgId: 6001, role: 'senior_admin', active: true, addedById: 100001 }).run();
  await db.insert(rolePermissions).values({ role: 'senior_admin', permissions: ['dashboard.view', 'payments.refund', 'chats.view_all', 'admins.manage'] })
    .onConflictDoUpdate({ target: rolePermissions.role, set: { permissions: ['dashboard.view', 'payments.refund', 'chats.view_all', 'admins.manage'] } }).run();
  for (const name of ['getChats', 'getChatMessages', 'manageChat', 'getAdmins', 'manageAdmin', 'refundPayment', 'exportUserMessages']) {
    await assert.rejects(() => endpoints[name]({ id: 1, paymentId: 1, userId: 1 }, as(6001)), code('OWNER_ONLY'), name);
  }
  const dash = await endpoints.getDashboard({}, as(6001));
  assert.deepEqual(dash.permissions, ['dashboard.view']);
});

test('owner reads a private chat only with an audit record', async () => {
  const a = await account(5001);
  const b = await account(5002);
  const [chat] = await db.insert(chats).values({ kind: 'anon', status: 'ended', userAId: a.id, userBId: b.id }).returning();
  await db.insert(chatMessages).values({ chatId: chat.id, senderId: a.id, msgType: 'text', textContent: 'سلام' }).run();
  const res = await endpoints.getChatMessages({ id: chat.id }, OWNER);
  assert.equal(res.messages[0].text, 'سلام');
  assert.equal(await audited('chats.conversation_viewed'), 1);
  assert.equal((await endpoints.getChats({}, OWNER)).total, 1);
  assert.equal(await audited('chats.list_viewed'), 1);
});

test('coin changes need a preview, a reason, and apply once per operation id', async () => {
  const user = await account(5001);
  const before = (await row(users, user.id)).coinBalance;
  const input = { userId: user.id, action: 'adjust_coins', delta: 30 };
  const preview = await endpoints.updateUser(input, OWNER);
  assert.equal(preview.preview, true);
  assert.equal(preview.nextBalance, before + 30);
  assert.equal((await row(users, user.id)).coinBalance, before);
  await assert.rejects(() => endpoints.updateUser({ ...input, confirm: true, opId: 'operation-1' }, OWNER), code('REASON_REQUIRED'));
  const confirmed = { ...input, confirm: true, opId: 'operation-1', reason: 'جبران' };
  assert.equal((await endpoints.updateUser(confirmed, OWNER)).balance, before + 30);
  assert.equal((await endpoints.updateUser(confirmed, OWNER)).duplicate, true);
  assert.equal((await row(users, user.id)).coinBalance, before + 30);
  // Each confirmation leaves "started" and its outcome; the repeat is marked as one.
  const trail = await db.select().from(auditLogs).where(eq(auditLogs.action, 'users.coins_adjusted')).all();
  assert.deepEqual(trail.map((entry) => entry.result), ['started', 'ok', 'started', 'ok']);
  assert.deepEqual([trail[1].before, trail[1].after], [{ balance: before }, { balance: before + 30 }]);
  assert.equal(trail[1].detail.duplicate, undefined);
  assert.equal(trail[3].detail.duplicate, true);
  assert.equal(new Set(trail.map((entry) => entry.correlationId)).size, 1);
});

test('withdrawal payout is previewed first and settled once', async () => {
  const user = await account(5001);
  const [request] = await db.insert(withdrawalRequests).values({ userId: user.id, amountToman: 150000, destType: 'card', destMasked: '6037****', destFull: '6037000000000000', status: 'pending' }).returning();
  const list = await endpoints.getWithdrawals({}, OWNER);
  assert.equal('destFull' in list.items[0], false);
  assert.equal((await endpoints.decideWithdrawal({ requestId: request.id, action: 'pay' }, OWNER)).preview, true);
  assert.equal((await row(withdrawalRequests, request.id)).status, 'pending');
  const confirmed = { requestId: request.id, action: 'pay', confirm: true, reason: 'واریز شد' };
  await endpoints.decideWithdrawal(confirmed, OWNER);
  assert.equal((await row(withdrawalRequests, request.id)).status, 'paid');
  await assert.rejects(() => endpoints.decideWithdrawal(confirmed, OWNER), code('NOT_PENDING'));
});

test('Stars refund preview never contacts Telegram; confirmation refunds once', async () => {
  const user = await account(5001);
  const order = await createStarOrder(user.id, 100, 5, { packageId: 'pack_test' });
  await settleStarPayment({ from: { id: 5001 }, successful_payment: { currency: 'XTR', total_amount: 5, invoice_payload: order.payload, telegram_payment_charge_id: 'charge_panel' } });
  const payment = await db.select().from(payments).where(eq(payments.chargeId, 'charge_panel')).get();
  const refundCalls = () => apiCalls.filter((c) => c.method === 'refundStarPayment').length;
  apiCalls.length = 0;
  assert.equal((await endpoints.refundPayment({ paymentId: payment.id }, OWNER)).preview, true);
  await assert.rejects(() => endpoints.refundPayment({ paymentId: payment.id, confirm: true }, OWNER), code('REASON_REQUIRED'));
  assert.equal(refundCalls(), 0);
  await endpoints.refundPayment({ paymentId: payment.id, confirm: true, reason: 'درخواست کاربر' }, OWNER);
  await assert.rejects(() => endpoints.refundPayment({ paymentId: payment.id, confirm: true, reason: 'درخواست کاربر' }, OWNER));
  assert.equal(refundCalls(), 1);
  assert.equal((await row(payments, payment.id)).status, 'refunded');
});

test('an expired short ban does not lift a longer one', async () => {
  const user = await account(5001);
  await endpoints.updateUser({ userId: user.id, action: 'ban', hours: 0, reason: 'تخلف جدی' }, OWNER);
  await db.insert(bans).values({ userId: user.id, reason: 'short', active: true, expiresAt: new Date(Date.now() - 60000) }).run();
  const active = await getActiveBan(user.id);
  assert.equal(active?.expiresAt ?? null, null);
  assert.ok(active);
  assert.equal((await row(users, user.id)).status, 'banned');
  await endpoints.updateUser({ userId: user.id, action: 'unban' }, OWNER);
  assert.equal((await row(users, user.id)).status, 'active');
});

test('owner manages admins and role permissions; owner-only permissions cannot be granted', async () => {
  await account(6001);
  await endpoints.manageAdmin({ action: 'add', user: '6001', role: 'support' }, OWNER);
  await assert.rejects(() => endpoints.getBroadcasts({}, as(6001)), code('FORBIDDEN'));
  const res = await endpoints.manageAdmin({ action: 'set_permissions', role: 'support', permissions: ['broadcast.send', 'payments.refund', 'chats.view_all'] }, OWNER);
  assert.deepEqual(res.permissions, ['dashboard.view', 'broadcast.send']);
  await endpoints.getBroadcasts({}, as(6001));
  const { admins } = await endpoints.getAdmins({}, OWNER);
  await endpoints.manageAdmin({ action: 'update', id: admins[0].id, active: false }, OWNER);
  await assert.rejects(() => endpoints.getDashboard({}, as(6001)), code('FORBIDDEN'));
  await assert.rejects(() => endpoints.manageAdmin({ action: 'add', user: '100001', role: 'support' }, OWNER), code('TARGET_IS_OWNER'));
});

test('each admin has their own switches, independent of the role and of other admins', async () => {
  await account(6001);
  await account(6002);
  const { id } = await endpoints.manageAdmin({ action: 'add', user: '6001', role: 'support' }, OWNER);
  await endpoints.manageAdmin({ action: 'add', user: '6002', role: 'support' }, OWNER);
  const flip = (permission, on) => endpoints.manageAdmin({ action: 'set_permission', id, permission, on }, OWNER);

  await assert.rejects(() => endpoints.getAds({}, as(6001)), code('FORBIDDEN'));
  await flip('ads.manage', true);
  await endpoints.getAds({}, as(6001));
  await assert.rejects(() => endpoints.getAds({}, as(6002)), code('FORBIDDEN'));

  // A switch brings the page it needs, and closing the page closes its actions.
  assert.ok((await flip('reports.resolve', true)).permissions.includes('reports.view'));
  assert.equal((await flip('reports.view', false)).permissions.includes('reports.resolve'), false);
  await flip('users.view', false);
  await assert.rejects(() => endpoints.getUsers({}, as(6001)), code('FORBIDDEN'));
  assert.equal((await endpoints.getDashboard({}, as(6001))).permissions.includes('users.view'), false);

  for (const permission of ['payments.refund', 'chats.view_all', 'admins.manage', '*', 'dashboard.view']) {
    await assert.rejects(() => flip(permission, true), code('INVALID_INPUT'), permission);
  }
  await assert.rejects(() => endpoints.manageAdmin({ action: 'set_permission', id, permission: 'users.view', on: true }, as(6001)), code('OWNER_ONLY'));

  // The role's defaults no longer reach a customised admin until they are reset.
  await endpoints.manageAdmin({ action: 'set_permissions', role: 'support', permissions: ['broadcast.send'] }, OWNER);
  await assert.rejects(() => endpoints.getBroadcasts({}, as(6001)), code('FORBIDDEN'));
  await endpoints.getBroadcasts({}, as(6002));
  await endpoints.manageAdmin({ action: 'reset_permissions', id }, OWNER);
  await endpoints.getBroadcasts({}, as(6001));

  // Editing the note keeps the switches; a new role starts from its own defaults.
  await flip('ads.manage', true);
  await endpoints.manageAdmin({ action: 'update', id, role: 'support', note: 'شیفت شب' }, OWNER);
  assert.equal((await row(botAdmins, id)).permissions.includes('ads.manage'), true);
  await endpoints.manageAdmin({ action: 'update', id, role: 'moderator' }, OWNER);
  assert.equal((await row(botAdmins, id)).permissions, null);
});

test('a stale owner-only permission on one admin never opens anything', async () => {
  await db.insert(botAdmins).values({ tgId: 6001, role: 'support', permissions: ['*', 'chats.view_all', 'dashboard.view'], active: true, addedById: 100001 }).run();
  assert.deepEqual((await endpoints.getDashboard({}, as(6001))).permissions, ['dashboard.view']);
  await assert.rejects(() => endpoints.getChats({}, as(6001)), code('OWNER_ONLY'));
});

test('the owner sets every price, and one price never moves another', async () => {
  const save = (section, value) => endpoints.updateSettings({ section, value }, OWNER);
  await save('monetization', { rose: 9, teddy: 20, heart: 70, vip30: 0 });
  assert.deepEqual(await Promise.all(['rose', 'teddy', 'heart', 'vip30'].map(getProductPrice)), [9, 20, 70, 0]);

  assert.equal(await reconnectCoinCost(), (await endpoints.getCommerce({}, OWNER)).monetization.reconnectCoins);
  await save('monetization', { reconnectCoins: 0 });
  assert.equal(await reconnectCoinCost(), 0);

  await save('economy', { messageCost: 3 });
  assert.deepEqual(await Promise.all(['chat', 'anon', 'profile'].map(getMessageCost)), [3, 1, 1]);
  await save('economy', { anonMessageCost: 4, profileMessageCost: 0 });
  assert.deepEqual(await Promise.all(['chat', 'anon', 'profile'].map(getMessageCost)), [3, 4, 0]);
  const { settings } = await endpoints.getSettings({}, OWNER);
  assert.equal(settings.economy.anonMessageCost, 4);
});

test('limited admins cannot sanction another admin or the owner', async () => {
  const owner = await account(100001);
  const peer = await account(6002);
  await db.insert(botAdmins).values([{ tgId: 6001, role: 'senior_admin', active: true, addedById: 100001 }, { tgId: 6002, role: 'support', active: true, addedById: 100001 }]).run();
  await assert.rejects(() => endpoints.updateUser({ userId: owner.id, action: 'ban', reason: 'تست' }, as(6001)), code('TARGET_IS_OWNER'));
  await assert.rejects(() => endpoints.updateUser({ userId: peer.id, action: 'ban', reason: 'تست' }, as(6001)), code('TARGET_IS_ADMIN'));
});

test('settings are partial, validated, and accept prices without a stored default', async () => {
  await endpoints.updateSettings({ section: 'monetization', value: { vip30: 150, unknown: 1 } }, OWNER);
  const saved = await getSetting('monetization');
  assert.equal(saved.vip30, 150);
  assert.equal(saved.teddy, 50);
  assert.equal('unknown' in saved, false);
  await assert.rejects(() => endpoints.updateSettings({ section: 'matching', value: { searchTimeoutSec: 5 } }, OWNER), code('INVALID_CONFIG:matching.searchTimeoutSec'));
});

test('reported profile media: visible to moderators, restored by dismissal, removed by an admin', async () => {
  const [reporter, reported] = [await account(5001), await account(5002)];
  await db.insert(profileMedia).values({ userId: reported.id, kind: 'photo', fileId: 'F1', fileUniqueId: 'U1' }).run();
  await db.update(users).set({ mediaHidden: true, photoFileId: 'F1' }).where(eq(users.id, reported.id)).run();
  const [report] = await db.insert(reports).values({ reporterId: reporter.id, reportedId: reported.id, reason: 'sexual' }).returning();

  const opened = await endpoints.getReportConversation({ reportId: report.id }, OWNER);
  assert.equal(opened.kind, 'profile');
  assert.deepEqual(opened.profile.media, [{ kind: 'photo', fileId: 'F1' }]);
  assert.equal(opened.profile.mediaHidden, true);
  assert.equal((await endpoints.decideReport({ reportId: report.id, action: 'dismiss' }, OWNER)).ok, true);
  assert.equal((await row(users, reported.id)).mediaHidden, false);

  await db.update(users).set({ mediaHidden: true }).where(eq(users.id, reported.id)).run();
  await endpoints.updateUser({ userId: reported.id, action: 'restore_media' }, OWNER);
  assert.equal((await row(users, reported.id)).mediaHidden, false);

  assert.equal((await endpoints.getUserDetail({ userId: reported.id }, OWNER)).media.length, 1);
  await endpoints.updateUser({ userId: reported.id, action: 'reset_profile', field: 'photo' }, OWNER);
  assert.equal((await endpoints.getUserDetail({ userId: reported.id }, OWNER)).media.length, 0);
  assert.equal((await row(users, reported.id)).photoFileId, null);
});

test('advertising links: names are checked against member links and used links cannot be deleted', async () => {
  const user = await account(5001);
  await db.update(users).set({ referralCode: 'Eza', anonLinkCode: 'Eza', linkMode: 'code' }).where(eq(users.id, user.id)).run();
  const create = (input) => endpoints.manageAd({ action: 'create', ...input }, OWNER);
  await assert.rejects(() => create({ code: 'سلام' }), code('INVALID_AD_CODE'));
  await assert.rejects(() => create({ code: 'reza' }), code('AD_CODE_IS_MEMBER_LINK'));
  await assert.rejects(() => create({ code: 'test', costToman: -1 }), code('INVALID_AMOUNT'));
  const { id } = await create({ code: 'Test', costToman: 500000, giftCoins: 20, note: 'کانال' });
  await assert.rejects(() => create({ code: 'test' }), code('AD_CODE_TAKEN'));
  await endpoints.manageAd({ action: 'update', id, costToman: 600000 }, OWNER);

  const { items } = await endpoints.getAds({}, OWNER);
  assert.equal(items[0].code, 'test');
  assert.equal(items[0].costToman, 600000);
  assert.match(items[0].link, /start=test$|^test$/);

  const { id: unused } = await create({ code: 'unused' });
  await endpoints.manageAd({ action: 'delete', id: unused }, OWNER);
  await db.insert(adClicks).values({ campaignId: id, userId: user.id }).run();
  await assert.rejects(() => endpoints.manageAd({ action: 'delete', id }, OWNER), code('AD_HAS_RESULTS'));
  await endpoints.manageAd({ action: 'set_active', id, active: false }, OWNER);
  const detail = await endpoints.getAds({ id }, OWNER);
  assert.equal(detail.campaign.active, false);
  assert.equal(detail.campaign.stats.people, 1);
  assert.equal(detail.daily.length, 30);
  assert.equal(await audited('ads.created'), 2);
});
