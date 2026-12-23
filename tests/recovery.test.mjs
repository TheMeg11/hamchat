import test from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, kv, db, apiCalls, cache, setApiHandler, BotApiError } from './mocks/sdk.js';
import { asc, eq } from 'sdk/db';
import {
  users, chats, chatParticipants, queueEntries, outboundMessages, broadcastCampaigns,
  broadcastRecipients, taskRuns, analyticsEvents,
} from '../tgcloud/schema.js';
import { seedDefaults, OWNER_IDS_KV_KEY } from '../tgcloud/lib/config.js';
import { ensureUser } from '../tgcloud/lib/users.js';
import { createChatAtomic, enqueueSearch, recoverMatching, runMatchCycle, dequeueSearch } from '../tgcloud/lib/matching.js';
import drainOutbox from '../tgcloud/tasks/drainOutbox.js';
import runBroadcast, { cancelBroadcast } from '../tgcloud/tasks/runBroadcast.js';
import { finishTask, recoverStaleTaskRuns } from '../tgcloud/lib/taskObservability.js';
import { endChat } from '../tgcloud/lib/chat.js';

test.beforeEach(async () => {
  resetDb();
  await kv.set(OWNER_IDS_KV_KEY, [100001]);
  await seedDefaults();
});

test('opposite-side concurrent chat claims leave one active participation set', async () => {
  const results = await Promise.all([
    createChatAtomic(101, 102),
    createChatAtomic(102, 103),
  ]);
  assert.equal(results.filter((result) => result.ok).length, 1);
  assert.equal(results.filter((result) => !result.ok).length, 1);
  const activeChats = await db.select().from(chats).where(eq(chats.status, 'active')).all();
  assert.equal(activeChats.length, 1);
  const activeParticipants = await db.select().from(chatParticipants).where(eq(chatParticipants.status, 'active')).all();
  assert.equal(activeParticipants.length, 2);
  assert.equal(new Set(activeParticipants.map((row) => row.userId)).size, 2);
  assert.ok(activeParticipants.every((row) => row.chatId === activeChats[0].id));
});

test('ending an already-ended chat still closes orphaned participant rows', async () => {
  const created = await createChatAtomic(101, 102);
  assert.equal(created.ok, true);
  await db.update(chats).set({ status: 'ended', endedAt: new Date() }).where(eq(chats.id, created.chat.id)).run();
  apiCalls.length = 0;
  assert.equal(await endChat(created.chat.id, 101, 'retry_cleanup'), null);
  const participants = await db.select().from(chatParticipants).where(eq(chatParticipants.chatId, created.chat.id)).all();
  assert.equal(participants.length, 2);
  assert.ok(participants.every((row) => row.status === 'ended'));
  assert.equal(apiCalls.length, 0);
});

test('a new chat repairs participants orphaned by an already-ended chat', async () => {
  const first = await createChatAtomic(111, 112);
  assert.equal(first.ok, true);
  await db.update(chats).set({ status: 'ended', endedAt: new Date() }).where(eq(chats.id, first.chat.id)).run();
  const second = await createChatAtomic(111, 113);
  assert.equal(second.ok, true);
  const oldParticipants = await db.select().from(chatParticipants).where(eq(chatParticipants.chatId, first.chat.id)).all();
  assert.ok(oldParticipants.every((row) => row.status === 'ended'));
  const activeChats = await db.select().from(chats).where(eq(chats.status, 'active')).all();
  assert.equal(activeChats.length, 1);
  assert.equal(activeChats[0].id, second.chat.id);
});

test('cancellation during a queue claim prevents chat creation', async () => {
  async function queuedUser(tgId, name) {
    const { user } = await ensureUser({ id: tgId, first_name: name });
    await db.update(users).set({
      displayName: name, acceptedRulesAt: new Date(), birthDate: '2000-01-01',
      birthYear: 2000, birthMonth: 1, birthDay: 1, birthCalendar: 'gregorian',
      age: 24, gender: 'male', status: 'active', registrationCompletedAt: new Date(),
    }).where(eq(users.id, user.id)).run();
    const fresh = await db.select().from(users).where(eq(users.id, user.id)).get();
    assert.equal((await enqueueSearch(fresh, 'everyone')).ok, true);
    return fresh;
  }
  const a = await queuedUser(9301, 'CancelA');
  const b = await queuedUser(9302, 'CancelB');

  const originalUpdate = db.update;
  let cancelledDuringClaim = false;
  db.update = (table) => {
    const chain = originalUpdate(table);
    if (table !== queueEntries) return chain;
    const originalSet = chain.set;
    chain.set = (values) => {
      const next = originalSet(values);
      if (values.status === 'matching') {
        const originalReturning = next.returning;
        next.returning = async function (...args) {
          const rows = await originalReturning.apply(this, args);
          if (rows.length && !cancelledDuringClaim) {
            cancelledDuringClaim = true;
            await dequeueSearch(rows[0].userId);
          }
          return rows;
        };
      }
      return next;
    };
    return chain;
  };
  try {
    const result = await runMatchCycle();
    assert.equal(result.matched, 0);
    assert.equal(cancelledDuringClaim, true);
  } finally {
    db.update = originalUpdate;
  }
  assert.equal(await db.$count(chats), 0);
  assert.equal(await db.$count(chatParticipants), 0);
  const cancelled = await db.select().from(queueEntries).where(eq(queueEntries.userId, a.id)).get();
  assert.equal(cancelled.status, 'cancelled');
  const other = await db.select().from(queueEntries).where(eq(queueEntries.userId, b.id)).get();
  assert.notEqual(other.status, 'matched');
});

test('stale attempted outbox sends become ambiguous without a second Telegram call', async () => {
  await db.insert(outboundMessages).values({
    chatId: 9101, method: 'sendMessage', params: { chat_id: 9101, text: 'crash' },
    status: 'processing', attempts: 1, maxAttempts: 5, apiAttempted: true,
    leaseUntil: new Date(Date.now() - 10000), nextAttemptAt: new Date(),
  }).run();
  apiCalls.length = 0;
  const result = await drainOutbox({}, {});
  assert.equal(result.ambiguousRecovered, 1);
  const row = await db.select().from(outboundMessages).get();
  assert.equal(row.status, 'ambiguous');
  assert.equal(row.ambiguous, true);
  assert.equal(apiCalls.length, 0);
  await drainOutbox({}, {});
  assert.equal(apiCalls.length, 0);
});

test('a chat Telegram slowed down does not hold up the messages of others', async () => {
  const due = new Date(Date.now() - 1000);
  await db.insert(outboundMessages).values(Array.from({ length: 40 }, (_, i) => ({ chatId: 9103, params: { chat_id: 9103, text: `${i}` }, nextAttemptAt: due }))).run();
  await db.insert(outboundMessages).values({ chatId: 9104, params: { chat_id: 9104, text: 'other' }, nextAttemptAt: due }).run();
  await cache.set('rl:chatcd:9103', true, { ttl: 3600 });
  await cache.delete('rl:act:drain');
  await drainOutbox({}, {});
  await drainOutbox({}, {});
  assert.deepEqual(apiCalls.filter((c) => c.method === 'sendMessage').map((c) => c.params.text), ['other']);
  assert.equal(await db.$count(outboundMessages, eq(outboundMessages.status, 'pending')), 40);
});

test('people who cannot be matched with each other do not block those behind them', async () => {
  for (let i = 0; i < 90; i++) {
    const back = i >= 88;
    const { user } = await ensureUser({ id: 7000 + i, first_name: `U${i}` });
    await db.update(users).set({ status: 'active', gender: 'male', age: 25, displayName: `U${i}`, birthDate: '2000-05-05', acceptedRulesAt: new Date(), registrationCompletedAt: new Date(),
      filterChosen: true, browseFilter: back ? 'male' : 'female' }).where(eq(users.id, user.id)).run();
    assert.equal((await enqueueSearch(user)).ok, true);
  }
  assert.equal((await runMatchCycle()).matched, 1);
  const matched = await db.select().from(queueEntries).where(eq(queueEntries.status, 'matched')).all();
  assert.equal(matched.length, 2);
  assert.ok(matched.every((row) => row.genderFilter === 'male'));
});

test('a claim whose worker died is released, and a match nobody was told about is announced', async () => {
  const people = [];
  for (const id of [7201, 7202, 7203, 7204]) {
    const { user } = await ensureUser({ id, first_name: `U${id}` });
    await db.update(users).set({ status: 'active', gender: id % 2 ? 'male' : 'female', age: 25, displayName: `U${id}`, birthDate: '2000-05-05', acceptedRulesAt: new Date(), registrationCompletedAt: new Date() }).where(eq(users.id, user.id)).run();
    await enqueueSearch(user);
    people.push(user.id);
  }
  const old = new Date(Date.now() - 200_000);
  const set = (id, values) => db.update(queueEntries).set({ updatedAt: old, ...values }).where(eq(queueEntries.userId, id)).run();
  const { chat } = await createChatAtomic(people[2], people[3]);
  await set(people[0], { status: 'matching', claimToken: 'dead' });
  await set(people[2], { status: 'matched', chatId: chat.id });
  await set(people[3], { status: 'matched', chatId: chat.id });
  apiCalls.length = 0;
  await recoverMatching();
  const states = await db.select().from(queueEntries).orderBy(asc(queueEntries.userId)).all();
  assert.deepEqual(states.map((row) => row.status), ['waiting', 'waiting', 'matched', 'matched']);
  assert.ok(states[2].notifiedAt && states[3].notifiedAt);
  const told = apiCalls.filter((c) => /^send/.test(c.method)).map((c) => Number(c.params.chat_id));
  assert.ok(told.includes(7203) && told.includes(7204) && !told.includes(7201));
  apiCalls.length = 0;
  await recoverMatching();
  assert.equal(apiCalls.length, 0);
});

test('a match that reaches only one of the two is undone and counts for nobody', async () => {
  for (const id of [7301, 7302]) {
    const { user } = await ensureUser({ id, first_name: `U${id}` });
    await db.update(users).set({ status: 'active', gender: id % 2 ? 'male' : 'female', age: 25, displayName: `U${id}`, birthDate: '2000-05-05', acceptedRulesAt: new Date(), registrationCompletedAt: new Date() }).where(eq(users.id, user.id)).run();
    await enqueueSearch(user);
  }
  setApiHandler((method, params) => { if (Number(params?.chat_id) === 7302) throw new BotApiError(403, 'blocked'); });
  assert.equal((await runMatchCycle({ maxPairs: 1 })).matched, 0);
  const rows = await db.select().from(users).orderBy(asc(users.id)).all();
  assert.deepEqual(rows.map((row) => row.totalChats), [0, 0]);
  assert.equal(await db.$count(chats, eq(chats.status, 'active')), 0);
  assert.equal((await db.select().from(queueEntries).where(eq(queueEntries.userId, rows[0].id)).get()).status, 'waiting');
});

test('outbox throttle retries are bounded by maxAttempts', async () => {
  await db.insert(outboundMessages).values({
    chatId: 9102, method: 'sendMessage', params: { chat_id: 9102, text: 'throttle' },
    status: 'pending', attempts: 0, maxAttempts: 2, nextAttemptAt: new Date(Date.now() - 1000),
  }).run();
  setApiHandler(() => { throw new BotApiError(429, 'slow down', { retry_after: 1 }); });
  for (let attempt = 1; attempt <= 2; attempt++) {
    await cache.delete('rl:chatcd:9102');
    await db.update(outboundMessages).set({ nextAttemptAt: new Date(Date.now() - 1000) }).run();
    await drainOutbox({}, {});
    const row = await db.select().from(outboundMessages).get();
    assert.equal(row.attempts, attempt);
    assert.equal(row.status, attempt === 1 ? 'retryable' : 'dead_letter');
  }
  assert.equal(apiCalls.filter((call) => call.method === 'sendMessage').length, 2);
});

test('interrupted broadcast recipient forces review instead of false completion', async () => {
  const { user } = await ensureUser({ id: 9201, first_name: 'Broadcast' });
  const [campaign] = await db.insert(broadcastCampaigns).values({
    createdByTgId: 100001, audience: 'all', kind: 'text', textContent: 'hello',
    status: 'running', totalTarget: 1, cursorUserId: 0,
  }).returning();
  await db.insert(broadcastRecipients).values({
    campaignId: campaign.id, userId: user.id, status: 'processing', attempts: 1,
    apiAttempted: true, leaseUntil: new Date(Date.now() - 10000), nextAttemptAt: new Date(),
  }).run();
  apiCalls.length = 0;
  const result = await runBroadcast({ campaignId: campaign.id }, { task: { name: 'runBroadcast' } });
  assert.equal(result.needsReview, true);
  assert.equal(result.ambiguousCount, 1);
  const savedCampaign = await db.select().from(broadcastCampaigns).where(eq(broadcastCampaigns.id, campaign.id)).get();
  const recipient = await db.select().from(broadcastRecipients).get();
  assert.equal(savedCampaign.status, 'failed');
  assert.equal(savedCampaign.ambiguousCount, 1);
  assert.equal(recipient.status, 'ambiguous');
  assert.equal(apiCalls.filter((call) => call.method === 'sendMessage').length, 0);
});

test('broadcast resumes a pre-send crash without repeating a successful recipient', async () => {
  const { user } = await ensureUser({ id: 9401, first_name: 'ResumeBroadcast' });
  const [campaign] = await db.insert(broadcastCampaigns).values({
    createdByTgId: 100001, audience: 'all', kind: 'text', textContent: 'resume',
    status: 'running', totalTarget: 1, cursorUserId: 0,
  }).returning();
  await db.insert(broadcastRecipients).values({
    campaignId: campaign.id, userId: user.id, status: 'processing', attempts: 1,
    apiAttempted: false, leaseUntil: new Date(Date.now() - 10000), nextAttemptAt: new Date(),
  }).run();
  apiCalls.length = 0;
  const result = await runBroadcast({ campaignId: campaign.id }, { task: { name: 'runBroadcast' } });
  assert.equal(result.ok, true);
  const recipient = await db.select().from(broadcastRecipients).get();
  assert.equal(recipient.status, 'sent');
  assert.equal(apiCalls.filter((call) => call.method === 'sendMessage').length, 1);
});

test('broadcast cancellation distinguishes unsent and attempted recipients', async () => {
  const recipients = [];
  for (const [index, tgId] of [9411, 9412, 9413].entries()) {
    const { user } = await ensureUser({ id: tgId, first_name: `Cancel${index}` });
    recipients.push(user);
  }
  const [campaign] = await db.insert(broadcastCampaigns).values({
    createdByTgId: 100001, audience: 'all', kind: 'text', textContent: 'cancel',
    status: 'running', totalTarget: 3, cursorUserId: 0,
  }).returning();
  await db.insert(broadcastRecipients).values([
    { campaignId: campaign.id, userId: recipients[0].id, status: 'pending' },
    { campaignId: campaign.id, userId: recipients[1].id, status: 'processing', attempts: 1, apiAttempted: true, leaseUntil: new Date(Date.now() + 60000) },
    { campaignId: campaign.id, userId: recipients[2].id, status: 'processing', attempts: 1, apiAttempted: false, leaseUntil: new Date(Date.now() + 60000) },
  ]).run();
  apiCalls.length = 0;
  const result = await cancelBroadcast(campaign.id, 100001);
  assert.equal(result.ok, true);
  const saved = await db.select().from(broadcastRecipients).orderBy(asc(broadcastRecipients.userId)).all();
  assert.deepEqual(saved.map((row) => row.status), ['cancelled', 'ambiguous', 'cancelled']);
  assert.equal(saved[1].ambiguous, true);
  assert.equal(apiCalls.length, 0);
  const savedCampaign = await db.select().from(broadcastCampaigns).where(eq(broadcastCampaigns.id, campaign.id)).get();
  assert.equal(savedCampaign.status, 'cancelled');
  assert.equal(savedCampaign.ambiguousCount, 1);
});

test('expired task leases are closed as failed and cannot be finished twice', async () => {
  const [run] = await db.insert(taskRuns).values({
    taskName: 'crashed', status: 'running', startedAt: new Date(Date.now() - 1000000),
    leaseUntil: new Date(Date.now() - 1000), attempts: 1,
  }).returning();
  assert.equal(await recoverStaleTaskRuns(), 1);
  const failed = await db.select().from(taskRuns).where(eq(taskRuns.id, run.id)).get();
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /lease expired/);
  assert.equal(await recoverStaleTaskRuns(), 0);
  const eventsBeforeLateFinish = await db.$count(analyticsEvents);
  assert.equal(await finishTask(failed, new Error('late worker completion')), null);
  assert.equal(await db.$count(analyticsEvents), eventsBeforeLateFinish);
});
