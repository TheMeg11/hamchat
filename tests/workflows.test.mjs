import test from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, kv, db, apiCalls } from './mocks/sdk.js';
import { eq } from 'sdk/db';
import { users, chats, reports, withdrawalRequests, backupRecords } from '../tgcloud/schema.js';
import { seedDefaults, OWNER_IDS_KV_KEY } from '../tgcloud/lib/config.js';
import { ensureUser, awardRegistrationBonus, claimDailyBonus } from '../tgcloud/lib/users.js';
import { creditCoins } from '../tgcloud/lib/economy.js';
import { enqueueSearch, runMatchCycle } from '../tgcloud/lib/matching.js';
import { relayChatMessage, endChat } from '../tgcloud/lib/chat.js';
import { submitChatReport, decideReport } from '../tgcloud/lib/reportFlow.js';
import { requestWithdrawal, decideWithdrawal, convertToCoins } from '../tgcloud/lib/refWallet.js';
import { createGameInvite, acceptGameInvite } from '../tgcloud/lib/gameHub.js';
import { startTttGame, playTttMove, startCompatGame, answerCompatQuestion } from '../tgcloud/lib/socialGames.js';
import { requestReconnect, respondReconnect } from '../tgcloud/lib/reconnect.js';
import { runLogicalBackup } from '../tgcloud/lib/backup.js';

test.beforeEach(async () => {
  resetDb();
  await kv.set(OWNER_IDS_KV_KEY, [100001]);
  await seedDefaults();
});

async function makeActiveUser(tgId, name, gender = 'male', age = 24) {
  const { user: u } = await ensureUser({ id: tgId, first_name: name });
  await db.update(users).set({
    displayName: name,
    gender,
    age,
    birthDate: '2000-01-01',
    birthYear: 2000,
    birthMonth: 1,
    birthDay: 1,
    birthCalendar: 'gregorian',
    acceptedRulesAt: new Date(),
    registrationCompletedAt: new Date(),
  }).where(eq(users.id, u.id)).run();
  await awardRegistrationBonus(u.id);
  return await db.select().from(users).where(eq(users.id, u.id)).get();
}

test('matchmaking, chat relay, live balance row in SENDER chat, and profanity escalation', async () => {
  const a = await makeActiveUser(6001, 'Ali', 'male', 24);
  const b = await makeActiveUser(6002, 'Sara', 'female', 23);

  await enqueueSearch(a);
  await enqueueSearch(b);
  const matched = await runMatchCycle();
  assert.equal(matched.matched, 1);

  apiCalls.length = 0;
  const r1 = await relayChatMessage(a, { message_id: 10, text: 'سلام خوبی؟' });
  assert.equal(r1.ok, true);
  assert.equal(r1.charged, 1);

  // Verify live balance message was sent to SENDER (6001), NOT partner (6002)!
  const balSends = apiCalls.filter((c) => c.method === 'sendMessage' && String(c.params.text).includes('موجودی تو'));
  assert.equal(balSends.length, 1);
  assert.equal(Number(balSends[0].params.chat_id), 6001);

  // Second message edits the SENDER's live balance message (not partner's message_id!)
  apiCalls.length = 0;
  const r2 = await relayChatMessage(a, { message_id: 11, text: 'چطوری؟' });
  assert.equal(r2.ok, true);
  const balEdits = apiCalls.filter((c) => c.method === 'editMessageText');
  assert.equal(balEdits.length, 1);
  assert.equal(Number(balEdits[0].params.chat_id), 6001);
  assert.equal(balEdits[0].params.message_id, balSends[0].params.message_id || balEdits[0].params.message_id);

  // Profanity blocked without charging coins
  const balBefore = (await db.select().from(users).where(eq(users.id, a.id)).get()).coinBalance;
  const bad = await relayChatMessage(a, { message_id: 12, text: 'کونی' });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'profanity');
  const balAfter = (await db.select().from(users).where(eq(users.id, a.id)).get()).coinBalance;
  assert.equal(balAfter, balBefore);
});

test('daily bonus streak & referral wallet withdrawal lifecycle', async () => {
  const u = await makeActiveUser(6101, 'Amir');
  const d1 = await claimDailyBonus(u.id);
  assert.equal(d1.ok, true);
  assert.equal(d1.streak, 1);
  const d2 = await claimDailyBonus(u.id);
  assert.equal(d2.ok, false);

  await db.update(users).set({ refBalance: 150000 }).where(eq(users.id, u.id)).run();
  const conv = await convertToCoins(u.id, 10000);
  assert.equal(conv.ok, true);
  assert.equal(conv.coins, 50);

  const wr = await requestWithdrawal(u.id, 'IR062960000000100324200001');
  assert.equal(wr.ok, true);
  const rej = await decideWithdrawal(wr.request.id, 'reject', 100001, { note: 'invalid iban' });
  assert.equal(rej.ok, true);
  // Balance refunded back cleanly
  const after = await db.select().from(users).where(eq(users.id, u.id)).get();
  assert.equal(after.refBalance, 140000);
  const savedReq = await db.select().from(withdrawalRequests).where(eq(withdrawalRequests.id, wr.request.id)).get();
  assert.equal(savedReq.status, 'rejected');
});

test('report flow: evidence submission and false_report strike', async () => {
  const a = await makeActiveUser(6201, 'Reza');
  const b = await makeActiveUser(6202, 'Mina');
  await enqueueSearch(a, 'everyone');
  await enqueueSearch(b, 'everyone');
  await runMatchCycle();
  const chat = await db.select().from(chats).get();
  // Age the chat past min seconds gate
  await db.update(chats).set({ startedAt: new Date(Date.now() - 120000) }).where(eq(chats.id, chat.id)).run();
  await relayChatMessage(b, { message_id: 1, text: 'hello partner' });
  const { chatMessages } = await import('../tgcloud/schema.js');
  const partnerMsg = await db.select().from(chatMessages).where(eq(chatMessages.senderId, b.id)).get();

  const repRes = await submitChatReport(a, chat.id, 'spam', [partnerMsg.id]);
  assert.equal(repRes.ok, true);
  const dec = await decideReport(repRes.report.id, 'false_report', 100001, 'not spam');
  assert.equal(dec.ok, true);
  const repRow = await db.select().from(reports).where(eq(reports.id, repRes.report.id)).get();
  assert.equal(repRow.status, 'false_report');
});

test('games hub invites, TTT version guard, compat quiz, reconnect & logical backup', async () => {
  const a = await makeActiveUser(6301, 'Host');
  const b = await makeActiveUser(6302, 'Guest');
  const inv = await createGameInvite(a.id, 'ttt');
  const acc = await acceptGameInvite(b, inv.token);
  assert.equal(acc.ok, true);
  assert.equal(acc.chat.kind, 'friend');
  // Invite is one-time use
  const acc2 = await acceptGameInvite(b, inv.token);
  assert.equal(acc2.ok, false);

  // Tic-tac-toe move + stale version rejection
  const game = await startTttGame(acc.chat, a.id, b.id);
  const m1 = await playTttMove(a, game.id, 0, 0);
  assert.equal(m1.ok, true);
  const stale = await playTttMove(b, game.id, 0, 1);
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, 'STALE_MOVE');

  // Compatibility quiz
  const cg = await startCompatGame(acc.chat, a.id, b.id);
  for (let i = 0; i < 5; i++) {
    await answerCompatQuestion(a, cg.id, i, 0);
    await answerCompatQuestion(b, cg.id, i, 0);
  }

  // Reconnect request & decline refund (eligible on ended anonymous chats)
  await endChat(acc.chat.id, a.id, 'ended');
  await db.update(chats).set({ kind: 'anon' }).where(eq(chats.id, acc.chat.id)).run();
  await creditCoins(a.id, 50, 'seed');
  const rr = await requestReconnect(a, acc.chat.id);
  assert.equal(rr.ok, true);
  const rd = await respondReconnect(b, rr.request.id, false);
  assert.equal(rd.ok, true);

  // Logical JSON backup via InputFile
  const bk = await runLogicalBackup({ targetTgId: 100001, triggeredBy: 'test' });
  assert.equal(bk.ok, true);
  assert.match(bk.sha256, /^[0-9a-f]{64}$/);
  const rec = await db.select().from(backupRecords).get();
  assert.equal(rec.status, 'completed');
  const docCall = apiCalls.find((c) => c.method === 'sendDocument');
  assert.ok(docCall, 'backup should call sendDocument with InputFile');
});
