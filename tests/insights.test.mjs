// Would You Rather, activity days, funnel and advertising costs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { apiCalls, cache, db, kv, resetDb } from './mocks/sdk.js';
import { eq } from 'sdk/db';
import { activityDays, adSpend, analyticsEvents, socialGames, users, wyrAnswers } from '../tgcloud/schema.js';
import { OWNER_IDS_KV_KEY, seedDefaults } from '../tgcloud/lib/config.js';
import { WYR } from '../tgcloud/lib/banks/wyr.js';
import { endChat } from '../tgcloud/lib/chat.js';
import { createChatAtomic } from '../tgcloud/lib/matching.js';
import { answerWyr, startWyrGame } from '../tgcloud/lib/socialGames.js';
import manageAd from '../tgcloud/endpoints/manageAd.js';
import getAds from '../tgcloud/endpoints/getAds.js';
import getAnalytics from '../tgcloud/endpoints/getAnalytics.js';
import dailyMaintenance from '../tgcloud/tasks/dailyMaintenance.js';
import { member, newMember } from './helpers.mjs';

const OWNER = { initData: { user: { id: 100001 } } };
const textsTo = (tgId) => apiCalls.filter((c) => c.method === 'sendMessage' && Number(c.params.chat_id) === tgId).map((c) => c.params.text);

test.beforeEach(async () => {
  resetDb();
  await kv.set(OWNER_IDS_KV_KEY, [100001]);
  await seedDefaults();
});

async function pair() {
  const [a, b] = [await newMember(901, 'Sara'), await newMember(902, 'Mina')];
  const [ua, ub] = [await a.row(), await b.row()];
  const { chat } = await createChatAtomic(ua.id, ub.id);
  apiCalls.length = 0;
  return { a, b, ua, ub, chat };
}

test('every question has two choices in three languages', () => {
  assert.ok(WYR.length >= 30);
  for (const sides of WYR) {
    assert.equal(sides.length, 2);
    for (const side of sides) assert.ok(side.length === 3 && side.every((text) => text.trim() && text.length <= 60));
  }
});

test('would you rather: answers stay hidden until both have chosen, one answer each', async () => {
  const { a, b, ua, ub } = await pair();
  await a.say('🎲 بازی و سرگرمی');
  await a.tap(/^cgame:wyr/);
  const game = await db.select().from(socialGames).get();
  assert.equal(textsTo(902).length, 1);
  apiCalls.length = 0;
  await a.tapData(`wyr:${game.id}:a`);
  assert.equal(textsTo(902).length, 0, 'the partner learns nothing yet');
  assert.equal((await answerWyr(ua, game.id, 'b')).reason, 'ALREADY_ANSWERED');
  assert.equal((await answerWyr({ id: 999 }, game.id, 'b')).reason, 'NOT_PARTICIPANT');
  await b.tapData(`wyr:${game.id}:b`);
  const choice = WYR[game.state.questionId];
  for (const tgId of [901, 902]) assert.ok(textsTo(tgId).some((t) => t.includes(choice[0][0]) && t.includes(choice[1][0])));
  assert.ok(!textsTo(901).join().includes('٪'), 'no share from two answers');
  assert.equal((await db.select().from(socialGames).get()).status, 'finished');
  assert.equal(await db.$count(wyrAnswers), 2);
  assert.equal((await answerWyr(ub, game.id, 'a')).reason, 'GAME_OVER');
});

test('would you rather: both at once finish it once; unknown questions first; the share comes with enough answers', async () => {
  const { ua, ub, chat } = await pair();
  for (let q = 0; q < WYR.length - 1; q++) await db.insert(wyrAnswers).values({ userId: ua.id, questionId: q, choice: 'a' }).run();
  await db.insert(wyrAnswers).values(Array.from({ length: 28 }, (_, i) => ({ userId: 5000 + i, questionId: WYR.length - 1, choice: i < 20 ? 'a' : 'b' }))).run();
  const first = await startWyrGame(chat, ua.id, ub.id);
  const game = await startWyrGame(chat, ub.id, ua.id);
  assert.equal((await db.select().from(socialGames).where(eq(socialGames.id, first.id)).get()).status, 'cancelled');
  assert.equal(game.state.questionId, WYR.length - 1);
  apiCalls.length = 0;
  const results = await Promise.all([answerWyr(ua, game.id, 'a'), answerWyr(ub, game.id, 'b')]);
  assert.equal(results.filter((r) => r.finished).length, 1);
  assert.equal(textsTo(901).length, 1);
  assert.match(textsTo(901)[0], /۷۰/);
  assert.match(textsTo(902)[0], /۳۰/);
});

test('would you rather: each in their own language; a question of an ended chat is closed', async () => {
  const { a, ua, ub, chat } = await pair();
  await db.update(users).set({ language: 'ru' }).where(eq(users.id, ub.id)).run();
  const game = await startWyrGame(chat, ua.id, ub.id);
  assert.match(textsTo(901)[0], /این یا اون/);
  assert.match(textsTo(902)[0], /То или это/);
  await answerWyr(ua, game.id, 'a');
  await endChat(chat.id, ub.id);
  assert.equal((await answerWyr(ub, game.id, 'b')).reason, 'GAME_OVER');
  apiCalls.length = 0;
  await a.tapData(`cgame:wyr:${chat.id}`);
  assert.equal(await db.$count(socialGames), 1);
  assert.equal(textsTo(902).length, 0);
});

test('old events and activity are removed, what the reports need stays', async () => {
  const ago = (days) => new Date(Date.now() - days * 86400_000);
  for (const days of [100, 130, 200]) {
    await db.insert(analyticsEvents).values({ event: 'search_started', occurredAt: ago(days), createdAt: ago(days), day: ago(days).toISOString().slice(0, 10), userId: 1 }).run();
    await db.insert(activityDays).values({ userId: 1, day: ago(days).toISOString().slice(0, 10) }).run();
  }
  await dailyMaintenance({}, {});
  assert.deepEqual([await db.$count(analyticsEvents), await db.$count(activityDays)], [1, 2]);
  await cache.set('restore:closed', 1);
  assert.equal((await dailyMaintenance({}, {})).skipped, true);
  await cache.delete('restore:closed');
});

test('one activity row per member and day', async () => {
  const m = await newMember(903, 'Sara');
  const { id } = await m.row();
  assert.equal(await db.$count(activityDays, eq(activityDays.userId, id)), 1);
  await db.update(users).set({ lastSeenAt: new Date(Date.now() - 2 * 86400_000) }).where(eq(users.id, id)).run();
  await m.say('/start');
  await db.update(users).set({ lastSeenAt: new Date(Date.now() - 2 * 86400_000) }).where(eq(users.id, id)).run();
  await m.say('/start');
  assert.equal(await db.$count(activityDays, eq(activityDays.userId, id)), 1);
});

test('funnel: each step counts only people who passed the one before', async () => {
  const { ua, ub, chat } = await pair();
  await member(904).say('/start');
  await db.run('UPDATE chats SET message_count = 5');
  await db.run(`INSERT INTO analytics_events (event, occurred_at, day, user_id) VALUES ('search_started', unixepoch(), date('now'), ${ua.id})`);
  const { funnel, retention } = await getAnalytics({ days: 7 }, OWNER);
  assert.deepEqual(funnel, { started: 3, completed: 2, searched: 1, matched: 1, talked: 1, returned: 0, bought: 0 });
  assert.equal(retention.at(-1).day1, null, 'tomorrow is not known yet');
  assert.ok(chat.id && ub.id);
});

test('advertising: later costs add up, a repeat is one entry, a voided one is gone', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const { id } = await manageAd({ action: 'create', code: 'winter', costToman: 1000 }, OWNER);
  const m = member(905);
  await m.say('/start winter');
  await db.update(users).set({ registrationCompletedAt: new Date() }).where(eq(users.tgId, 905)).run();
  const spend = { action: 'add_spend', id, day: today, amountToman: 5000, opId: 'op-12345678' };
  assert.equal((await manageAd(spend, OWNER)).duplicate, false);
  assert.equal((await manageAd(spend, OWNER)).duplicate, true);
  let page = await getAds({ id }, OWNER);
  assert.equal(page.campaign.stats.spent, 5000);
  const { advertising } = await getAnalytics({ days: 7 }, OWNER);
  assert.deepEqual(advertising, { spentToman: 6000, members: 1, buyers: 0, costPerMember: 6000, costPerBuyer: null });
  await manageAd({ action: 'void_spend', id, spendId: page.spending[0].id }, OWNER);
  await assert.rejects(() => manageAd({ action: 'void_spend', id, spendId: page.spending[0].id }, OWNER));
  page = await getAds({ id }, OWNER);
  assert.deepEqual([page.campaign.stats.spent, page.spending.length, await db.$count(adSpend)], [0, 0, 1]);
  for (const bad of [{ day: '2026-13-40' }, { amountToman: 0 }, { opId: 'x' }]) await assert.rejects(() => manageAd({ ...spend, opId: 'op-87654321', ...bad }, OWNER));
});
