// Matchmaking queue, atomic chat creation, cold-start state, and recovery.
// Database claims and partial unique active-chat indexes are authoritative;
// JavaScript checks are only an optimization, never the sole race guard.
import { db } from 'sdk';
import { eq, and, or, asc, gt, sql } from 'sdk/db';
import { queueEntries, chats, chatParticipants, users, blocks, recentPairs, profileLikes } from '../schema.js';
import { getSetting } from './config.js';
import { debitCoins, creditCoins } from './economy.js';
import { isRegistered } from './users.js';
import { tr, genderLabel } from './i18n.js';
import { chatReplyKeyboard, matchCardKeyboard, inline, btn } from './keyboards.js';
import { sendText, editText, deleteMsgSafe } from './outbox.js';
import { escapeHtml, nowDate, addSeconds, newToken } from './text.js';
import { recordAnalyticsEvent } from './analytics.js';

const CLAIM_LEASE_SEC = 90;

export async function getActiveChat(userId) {
  return await db.select().from(chats)
    .where(and(
      eq(chats.status, 'active'),
      or(eq(chats.userAId, Number(userId)), eq(chats.userBId, Number(userId))),
    ))
    .get();
}

export function partnerIdOf(chat, userId) {
  return chat.userAId === Number(userId) ? chat.userBId : chat.userAId;
}

export async function isBlockedPair(aId, bId) {
  const row = await db.select({ id: blocks.id }).from(blocks)
    .where(or(
      and(eq(blocks.blockerId, Number(aId)), eq(blocks.blockedId, Number(bId))),
      and(eq(blocks.blockerId, Number(bId)), eq(blocks.blockedId, Number(aId))),
    ))
    .get();
  return Boolean(row);
}

export async function getQueueEntry(userId) {
  return await db.select().from(queueEntries).where(eq(queueEntries.userId, Number(userId))).get() ?? null;
}

export async function isInQueue(userId) {
  const entry = await getQueueEntry(userId);
  return entry && ['waiting', 'matching', 'matched'].includes(entry.status) ? entry : null;
}

function unix(date = new Date()) {
  return Math.floor(date.getTime() / 1000);
}

function eligible(user) {
  return Boolean(user && user.status === 'active' && !user.botBlocked && isRegistered(user));
}

async function freshUser(userId) {
  return await db.select().from(users).where(eq(users.id, Number(userId))).get();
}

async function queueCount() {
  const row = await db.get(sql`SELECT COUNT(*) AS count FROM queue_entries WHERE status IN ('waiting', 'matching')`);
  return Number(row?.count ?? 0);
}

export async function enqueueSearch(user, genderFilter = 'everyone') {
  const matching = await getSetting('matching');
  if (matching?.enabled === false) return { ok: false, reason: 'MATCHING_DISABLED' };
  const current = await freshUser(user.id);
  if (!eligible(current)) return { ok: false, reason: 'NOT_REGISTERED' };
  user = current;
  const active = await getActiveChat(user.id);
  if (active) return { ok: false, reason: 'ALREADY_IN_CHAT', chat: active };

  const filter = genderFilter === 'male' || genderFilter === 'female' ? genderFilter : 'everyone';
  if (filter !== 'everyone') {
    const econ = await getSetting('economy');
    const cost = Math.max(0, Number(econ?.genderFilterMatchCost ?? 5));
    const app = await getSetting('app');
    if (app?.enableGenderFilter === false) return { ok: false, reason: 'FILTER_DISABLED' };
    if (cost > 0 && user.coinBalance < cost) return { ok: false, reason: 'INSUFFICIENT_COINS', required: cost };
  }

  const now = nowDate();
  const timeout = Math.max(60, Number(matching?.searchTimeoutSec ?? 300));
  const existing = await getQueueEntry(user.id);
  if (existing && ['waiting', 'matching'].includes(existing.status) && (!existing.expiresAt || existing.expiresAt.getTime() > Date.now())) {
    // Choosing another gender while waiting changes the running search.
    if (existing.status === 'waiting' && existing.genderFilter !== filter) {
      await db.update(queueEntries).set({ genderFilter: filter, updatedAt: now })
        .where(and(eq(queueEntries.id, existing.id), eq(queueEntries.status, 'waiting'))).run();
      existing.genderFilter = filter;
    }
    return { ok: true, alreadyQueued: true, entry: existing };
  }
  if (!existing && await queueCount() >= Number(matching?.maxQueueSize ?? 1000)) {
    return { ok: false, reason: 'QUEUE_FULL' };
  }

  const searchToken = newToken(8);
  const values = {
    userId: user.id,
    gender: user.gender,
    genderFilter: filter,
    createdAt: now,
    updatedAt: now,
    expiresAt: addSeconds(now, timeout),
    status: 'waiting',
    searchToken,
    claimToken: null,
    chatId: null,
    notifiedAt: null,
    statusMsgId: null,
  };
  let entry;
  if (existing) {
    [entry] = await db.update(queueEntries).set(values).where(eq(queueEntries.id, existing.id)).returning();
  } else {
    [entry] = await db.insert(queueEntries).values(values).onConflictDoNothing({ target: queueEntries.userId }).returning();
    if (!entry) entry = await isInQueue(user.id);
  }
  if (!entry) return { ok: false, reason: 'QUEUE_CONFLICT' };
  await recordAnalyticsEvent('search_started', {
    userId: user.id,
    at: now,
    dedupeKey: `search:${user.id}:${searchToken}`,
  });
  return { ok: true, entry, alreadyQueued: false };
}

export async function dequeueSearch(userId) {
  const entry = await getQueueEntry(userId);
  if (!entry) return false;
  const now = nowDate();
  const updated = await db.update(queueEntries).set({
    status: 'cancelled',
    claimToken: null,
    updatedAt: now,
  }).where(and(
    eq(queueEntries.id, entry.id),
    sql`${queueEntries.status} IN ('waiting', 'matching', 'matched')`,
  )).returning();
  if (!updated.length) return false;
  const waitingSeconds = Math.max(0, Math.floor(now.getTime() / 1000) - Math.floor(entry.createdAt.getTime() / 1000));
  await recordAnalyticsEvent('search_cancelled', {
    userId: Number(userId), at: now, value: waitingSeconds,
    dedupeKey: `cancel:${entry.id}:${entry.searchToken ?? entry.id}`,
  });
  // If a matcher had already associated a chat, closing it is safer than
  // leaving a cancelled search connected to a partner.
  if (entry.chatId) {
    const { endChat } = await import('./chat.js');
    await endChat(entry.chatId, Number(userId), 'search_cancelled').catch(() => {});
  }
  return true;
}

export function formatPartnerCard(viewerLang, partner, { isFriendRoom = false, title = tr(viewerLang, isFriendRoom ? 'private_room_opened' : 'partner_found') } = {}) {
  const bioLine = partner.bio ? `\n📝 ${escapeHtml(partner.bio)}` : '';
  const cityLine = partner.city ? `\n📍 ${escapeHtml(partner.city)}` : '';
  return `<b>${title}</b>\n\n👤 ${escapeHtml(partner.displayName)}\n🎂 ${tr(viewerLang, 'years_old', { age: Number(partner.age) || 0 })} | ${genderLabel(partner.gender, viewerLang)}${cityLine}${bioLine}`;
}

async function chargeGenderFilterIfNeeded(userId, filter, chatId) {
  if (filter === 'everyone') return { ok: true, charged: 0 };
  const econ = await getSetting('economy');
  const cost = Math.max(0, Number(econ?.genderFilterMatchCost ?? 5));
  if (cost <= 0) return { ok: true, charged: 0 };
  return await debitCoins(userId, cost, 'gender_filter_cost', {
    reference: `gfilter:${chatId}:${userId}`,
    note: `filter=${filter}`,
    applyFeePolicy: false,
  });
}

async function refundGenderFees(chatId, fees) {
  for (const [userId, fee] of fees) {
    if (fee?.charged > 0) {
      await creditCoins(userId, fee.charged, 'gender_filter_refund', {
        reference: `gfref:${chatId}:${userId}`,
      }).catch(() => {});
    }
  }
}

async function claimQueue(entry, now = nowDate()) {
  const claimToken = newToken(8);
  const claimed = await db.update(queueEntries).set({
    status: 'matching', claimToken, updatedAt: now,
  }).where(and(
    eq(queueEntries.id, entry.id),
    eq(queueEntries.userId, entry.userId),
    eq(queueEntries.status, 'waiting'),
    eq(queueEntries.searchToken, entry.searchToken),
    sql`${queueEntries.expiresAt} > ${unix(now)}`,
  )).returning();
  return claimed[0] ?? null;
}

async function releaseClaim(claim, { cancel = false } = {}) {
  if (!claim) return;
  await db.update(queueEntries).set({
    status: cancel ? 'cancelled' : 'waiting',
    claimToken: null,
    chatId: null,
    updatedAt: nowDate(),
  }).where(and(
    eq(queueEntries.id, claim.id),
    eq(queueEntries.claimToken, claim.claimToken),
    eq(queueEntries.status, 'matching'),
  )).run();
}

async function compatiblePair(a, b, { cooldownCutoff, cooldownMin }) {
  if (a.genderFilter !== 'everyone' && a.genderFilter !== b.gender) return false;
  if (b.genderFilter !== 'everyone' && b.genderFilter !== a.gender) return false;
  if (await isBlockedPair(a.userId, b.userId)) return false;
  if (cooldownMin > 0) {
    const lo = Math.min(a.userId, b.userId);
    const hi = Math.max(a.userId, b.userId);
    const recent = await db.select({ id: recentPairs.id }).from(recentPairs)
      .where(and(eq(recentPairs.userAId, lo), eq(recentPairs.userBId, hi), gt(recentPairs.endedAt, cooldownCutoff))).get();
    if (recent) return false;
  }
  return true;
}

async function endParticipation(chatId, endedAt = nowDate()) {
  await db.update(chatParticipants).set({ status: 'ended', endedAt })
    .where(and(eq(chatParticipants.chatId, Number(chatId)), eq(chatParticipants.status, 'active'))).run();
}

// Canonical ordering plus the participation ledger make this the final
// database-level single-active-chat guard. The ledger is necessary because two
// independent unique indexes on user_a_id/user_b_id do not catch a user appearing
// on opposite sides of two different rows.
async function repairOrphanedParticipation() {
  // A prior invocation may have ended the chat row and crashed before closing
  // its participation rows. Close every row whose chat is not active, including
  // the former partner's row; rows for a newly inserted active chat are never
  // touched by this statement.
  await db.update(chatParticipants).set({ status: 'ended', endedAt: nowDate() })
    .where(and(
      eq(chatParticipants.status, 'active'),
      sql`NOT EXISTS (SELECT 1 FROM chats WHERE chats.id = chat_participants.chat_id AND chats.status = 'active')`,
    )).run();
}

export async function createChatAtomic(userAId, userBId, { kind = 'anon', meta = null } = {}) {
  const a = Number(userAId);
  const b = Number(userBId);
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a <= 0 || b <= 0 || a === b) {
    return { ok: false, reason: 'INVALID_PARTICIPANTS' };
  }
  await repairOrphanedParticipation();
  const [userA, userB] = await Promise.all([getActiveChat(a), getActiveChat(b)]);
  if (userA || userB) return { ok: false, reason: 'ALREADY_IN_CHAT' };
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  let chat = null;
  try {
    [chat] = await db.insert(chats).values({
      kind,
      userAId: lo,
      userBId: hi,
      status: 'active',
      startedAt: nowDate(),
      lastMessageAt: nowDate(),
      meta: meta && typeof meta === 'object' ? { ...meta, participationLedger: true } : { participationLedger: true },
    }).onConflictDoNothing().returning();
    if (!chat) return { ok: false, reason: 'ALREADY_IN_CHAT' };

    const participants = await db.insert(chatParticipants).values([
      { chatId: chat.id, userId: lo, status: 'active' },
      { chatId: chat.id, userId: hi, status: 'active' },
    ]).onConflictDoNothing().returning();
    if (participants.length !== 2) {
      // A competing worker won at least one user's active participation claim.
      // Close only the chat created by this invocation and release our rows.
      await db.update(chats).set({ status: 'ended', endedAt: nowDate(), endReason: 'active_participant_conflict' })
        .where(and(eq(chats.id, chat.id), eq(chats.status, 'active'))).run();
      await endParticipation(chat.id);
      return { ok: false, reason: 'ALREADY_IN_CHAT' };
    }
    return { ok: true, chat };
  } catch (error) {
    if (chat) {
      await db.update(chats).set({ status: 'ended', endedAt: nowDate(), endReason: 'participation_create_failed' })
        .where(and(eq(chats.id, chat.id), eq(chats.status, 'active'))).run().catch(() => {});
      await endParticipation(chat.id).catch(() => {});
    }
    const message = String(error?.message ?? error);
    if (/UNIQUE|constraint/i.test(message)) return { ok: false, reason: 'ALREADY_IN_CHAT' };
    return { ok: false, reason: 'CHAT_CREATE_FAILED', error: message };
  }
}

async function abortChat(chatId, reason = 'matching_aborted') {
  const [chat] = await db.update(chats).set({
    status: 'ended', endedAt: nowDate(), endReason: reason,
  }).where(and(eq(chats.id, Number(chatId)), eq(chats.status, 'active'))).returning();
  if (!chat) return null;
  await endParticipation(chat.id, chat.endedAt ?? nowDate());
  const lo = Math.min(chat.userAId, chat.userBId);
  const hi = Math.max(chat.userAId, chat.userBId);
  await db.insert(recentPairs).values({ userAId: lo, userBId: hi, endedAt: nowDate() })
    .onConflictDoUpdate({ target: [recentPairs.userAId, recentPairs.userBId], set: { endedAt: nowDate() } }).run();
  return chat;
}

async function markQueuesMatched(claims, chatId) {
  const results = [];
  for (const claim of claims) {
    const [row] = await db.update(queueEntries).set({
      status: 'matched', chatId, claimToken: null, notifiedAt: null, updatedAt: nowDate(),
    }).where(and(
      eq(queueEntries.id, claim.id),
      eq(queueEntries.claimToken, claim.claimToken),
      eq(queueEntries.status, 'matching'),
    )).returning();
    results.push(row ?? null);
  }
  return results;
}

async function cancelMatchedQueues(chatId) {
  await db.update(queueEntries).set({ status: 'cancelled', claimToken: null, updatedAt: nowDate() })
    .where(and(eq(queueEntries.chatId, Number(chatId)), sql`${queueEntries.status} IN ('matched', 'matching')`)).run();
}

async function deliverMatch(pair) {
  const { chat, aId, bId, feeA, feeB } = pair;
  const [uA, uB] = await Promise.all([freshUser(aId), freshUser(bId)]);
  if (!uA || !uB) return { ok: false, reason: 'USER_UNAVAILABLE' };
  const currentA = await getActiveChat(aId);
  const currentB = await getActiveChat(bId);
  if (currentA?.id !== chat.id || currentB?.id !== chat.id) return { ok: false, reason: 'CHAT_CHANGED' };

  let resA = null;
  let resB = null;
  const { wrapDisplayName } = await import('./commerce.js');
  try {
    const [nameA, nameB] = await Promise.all([wrapDisplayName(uA.id, uA.displayName), wrapDisplayName(uB.id, uB.displayName)]);
    const [likeA, likeB] = await Promise.all([
      db.select({ id: profileLikes.id }).from(profileLikes).where(and(eq(profileLikes.likerId, uA.id), eq(profileLikes.likedId, uB.id))).get(),
      db.select({ id: profileLikes.id }).from(profileLikes).where(and(eq(profileLikes.likerId, uB.id), eq(profileLikes.likedId, uA.id))).get(),
    ]);
    resA = await sendText(uA.tgId, formatPartnerCard(uA.language, { ...uB, displayName: nameB }), {
      parse_mode: 'HTML', reply_markup: matchCardKeyboard(uA.language, chat.id, { liked: Boolean(likeA) }),
    });
    await sendText(uA.tgId, tr(uA.language, 'chat_instructions'), { reply_markup: chatReplyKeyboard(uA.language) });
    resB = await sendText(uB.tgId, formatPartnerCard(uB.language, { ...uA, displayName: nameA }), {
      parse_mode: 'HTML', reply_markup: matchCardKeyboard(uB.language, chat.id, { liked: Boolean(likeB) }),
    });
    await sendText(uB.tgId, tr(uB.language, 'chat_instructions'), { reply_markup: chatReplyKeyboard(uB.language) });
  } catch (error) {
    return { ok: false, reason: 'DELIVERY_ERROR', error: error?.message };
  }
  if (resA?.blocked || resB?.blocked) return { ok: false, reason: 'PARTNER_BLOCKED' };

  await db.update(chats).set({ cardMsgA: resA?.message?.message_id ?? null, cardMsgB: resB?.message?.message_id ?? null })
    .where(eq(chats.id, chat.id)).run();
  const matchedRows = await db.update(queueEntries).set({ notifiedAt: nowDate() }).where(eq(queueEntries.chatId, chat.id)).returning();
  for (const row of matchedRows) {
    if (row.statusMsgId) await deleteMsgSafe(row.userId === aId ? uA.tgId : uB.tgId, row.statusMsgId);
  }
  return { ok: true, resA, resB, feeA, feeB };
}

async function recoverFailedDelivery(pair, reason) {
  await abortChat(pair.chat.id, reason);
  await cancelMatchedQueues(pair.chat.id);
  await refundGenderFees(pair.chat.id, [[pair.aId, pair.feeA], [pair.bId, pair.feeB]]);
  await recordAnalyticsEvent('match_rejected', { at: nowDate(), dedupeKey: `matchfailed:${pair.chat.id}:${reason}` });
  // Return eligible users to a fresh, persisted search instead of leaving them
  // stuck in a matched/cancelled row. Blocked users are not requeued.
  for (const userId of [pair.aId, pair.bId]) {
    const user = await freshUser(userId);
    if (eligible(user) && !(await getActiveChat(userId))) await enqueueSearch(user).catch(() => {});
  }
}

export async function runMatchCycle({ maxPairs = 6 } = {}) {
  const matching = await getSetting('matching');
  if (matching?.enabled === false) return { matched: 0 };
  const cooldownMin = Math.max(0, Number(matching?.repeatMatchCooldownMin ?? 30));
  const cooldownCutoff = addSeconds(nowDate(), -cooldownMin * 60);
  const nowSec = unix();
  const entries = await db.select().from(queueEntries)
    .where(and(eq(queueEntries.status, 'waiting'), sql`${queueEntries.expiresAt} > ${nowSec}`))
    .orderBy(asc(queueEntries.createdAt)).limit(60).all();
  if (entries.length < 2) return { matched: 0 };

  const used = new Set();
  const pairs = [];
  for (let i = 0; i < entries.length && pairs.length < maxPairs; i++) {
    const a = entries[i];
    if (used.has(a.userId)) continue;
    for (let j = i + 1; j < entries.length; j++) {
      const b = entries[j];
      if (used.has(b.userId)) continue;
      if (!await compatiblePair(a, b, { cooldownCutoff, cooldownMin })) continue;
      const [userA, userB] = await Promise.all([freshUser(a.userId), freshUser(b.userId)]);
      if (!eligible(userA) || !eligible(userB)) continue;

      const claimA = await claimQueue(a);
      if (!claimA) { used.add(a.userId); break; }
      const claimB = await claimQueue(b);
      if (!claimB) {
        await releaseClaim(claimA);
        used.add(b.userId);
        continue;
      }
      // Revalidate both participants and their claims immediately before the
      // atomic chat insert. Cancellation in this window invalidates the match.
      const [freshA, freshB, queueA, queueB, busyA, busyB] = await Promise.all([
        freshUser(a.userId), freshUser(b.userId),
        db.select().from(queueEntries).where(eq(queueEntries.id, claimA.id)).get(),
        db.select().from(queueEntries).where(eq(queueEntries.id, claimB.id)).get(),
        getActiveChat(a.userId), getActiveChat(b.userId),
      ]);
      if (!eligible(freshA) || !eligible(freshB) || busyA || busyB
        || queueA?.status !== 'matching' || queueB?.status !== 'matching'
        || queueA?.claimToken !== claimA.claimToken || queueB?.claimToken !== claimB.claimToken) {
        await releaseClaim(claimA); await releaseClaim(claimB);
        used.add(a.userId); used.add(b.userId);
        continue;
      }

      const created = await createChatAtomic(a.userId, b.userId, {
        kind: 'anon', meta: { matchClaims: [claimA.claimToken, claimB.claimToken] },
      });
      if (!created.ok) {
        await releaseClaim(claimA); await releaseClaim(claimB);
        used.add(a.userId); used.add(b.userId);
        continue;
      }
      const chat = created.chat;
      const marked = await markQueuesMatched([claimA, claimB], chat.id);
      if (marked.some((row) => !row)) {
        await abortChat(chat.id, 'search_cancelled_during_match');
        await cancelMatchedQueues(chat.id);
        await releaseClaim(claimA); await releaseClaim(claimB);
        used.add(a.userId); used.add(b.userId);
        continue;
      }

      const feeA = await chargeGenderFilterIfNeeded(a.userId, a.genderFilter, chat.id);
      const feeB = await chargeGenderFilterIfNeeded(b.userId, b.genderFilter, chat.id);
      if (!feeA.ok || !feeB.ok) {
        await abortChat(chat.id, 'filter_payment_failed');
        await cancelMatchedQueues(chat.id);
        await refundGenderFees(chat.id, [[a.userId, feeA], [b.userId, feeB]]);
        used.add(a.userId); used.add(b.userId);
        continue;
      }
      for (const uid of [a.userId, b.userId]) {
        const u = await db.select({ state: users.state }).from(users).where(eq(users.id, uid)).get();
        if (u?.state?.step && !String(u.state.step).startsWith('adm_')) {
          await db.update(users).set({ state: null }).where(eq(users.id, uid)).run();
        }
        await db.update(users).set({ totalChats: sql`${users.totalChats} + 1` }).where(eq(users.id, uid)).run();
      }
      const waitA = Math.max(0, nowSec - unix(a.createdAt));
      const waitB = Math.max(0, nowSec - unix(b.createdAt));
      await recordAnalyticsEvent('match_found', {
        at: nowDate(), value: Math.round((waitA + waitB) / 2), dedupeKey: `match:${chat.id}`,
      });
      used.add(a.userId); used.add(b.userId);
      pairs.push({ chat, aId: a.userId, bId: b.userId, feeA, feeB });
      break;
    }
  }

  let delivered = 0;
  for (const pair of pairs) {
    const result = await deliverMatch(pair);
    if (result.ok) delivered++;
    else await recoverFailedDelivery(pair, result.reason ?? 'delivery_failed');
  }
  return { matched: delivered, attempted: pairs.length };
}

// Edits the waiting members' status message so the elapsed time stays true.
export async function refreshSearchStatuses(render, limit = 40) {
  const nowSec = unix();
  const rows = await db.select().from(queueEntries)
    .where(and(eq(queueEntries.status, 'waiting'), sql`${queueEntries.statusMsgId} IS NOT NULL`, sql`${queueEntries.expiresAt} > ${nowSec}`))
    .orderBy(asc(queueEntries.createdAt)).limit(limit).all();
  for (const row of rows) {
    const user = await freshUser(row.userId);
    if (!user || user.botBlocked) continue;
    const { text, extra } = render(user, row);
    await editText(user.tgId, row.statusMsgId, text, extra).catch(() => {});
  }
  return rows.length;
}

export async function enforceSearchTimeouts() {
  const matching = await getSetting('matching');
  const maxSec = Math.max(60, Number(matching?.searchTimeoutSec ?? 300));
  const now = nowDate();
  const nowSec = unix(now);
  const expired = await db.select().from(queueEntries)
    .where(and(eq(queueEntries.status, 'waiting'), sql`${queueEntries.expiresAt} <= ${nowSec}`))
    .limit(10).all();
  // A crashed matcher must not leave a queue row permanently in `matching`.
  const staleClaims = await db.select().from(queueEntries)
    .where(and(eq(queueEntries.status, 'matching'), sql`${queueEntries.updatedAt} < ${nowSec - CLAIM_LEASE_SEC}`))
    .limit(10).all();
  for (const row of [...expired, ...staleClaims]) {
    const updated = await db.update(queueEntries).set({ status: 'expired', claimToken: null, updatedAt: now })
      .where(and(eq(queueEntries.id, row.id), sql`${queueEntries.status} IN ('waiting', 'matching')`)).returning();
    if (!updated.length) continue;
    const waitingSeconds = Math.max(0, nowSec - unix(row.createdAt));
    await recordAnalyticsEvent('search_expired', {
      userId: row.userId, at: now, value: waitingSeconds,
      dedupeKey: `expired:${row.id}:${row.searchToken ?? row.id}`,
    });
    const user = await freshUser(row.userId);
    if (user && !user.botBlocked) {
      const abandoned = user.lastSeenAt && unix(user.lastSeenAt) < nowSec - maxSec;
      if (abandoned) await recordAnalyticsEvent('search_abandoned', { userId: user.id, at: now, value: waitingSeconds });
      await deleteMsgSafe(user.tgId, row.statusMsgId);
      await sendText(user.tgId, tr(user.language, 'search_timeout'), { reply_markup: inline([
        [btn(tr(user.language, 'btn_notify_me'), 'alert:on')],
        [btn(tr(user.language, 'btn_browse'), 'br:start'), btn(tr(user.language, 'btn_search_again'), 'search')],
      ]) }).catch(() => {});
    }
  }
  return expired.length + staleClaims.length;
}
