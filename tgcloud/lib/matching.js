// Matchmaking queue, atomic chat creation and recovery.
// A new search looks for its own partner with one query; the minute task serves
// the longest waiting people first.
// Database claims and partial unique active-chat indexes are authoritative;
// JavaScript checks are only an optimization, never the sole race guard.
import { db } from 'sdk';
import { eq, and, or, asc, inArray, sql } from 'sdk/db';
import { queueEntries, chats, chatParticipants, users, blocks, recentPairs, profileLikes } from '../schema.js';
import { getSetting } from './config.js';
import { decorateName, getMemberPerks } from './commerce.js';
import { isRegistered } from './users.js';
import { tr, genderLabel } from './i18n.js';
import { chatReplyKeyboard, matchCardKeyboard } from './keyboards.js';
import { sendText, deleteMsgSafe } from './outbox.js';
import { escapeHtml, nowDate, addSeconds, newToken } from './text.js';
import { publicView } from './profile.js';
import { recordAnalyticsEvent } from './analytics.js';
import { applyTheme } from './themes.js';

const CLAIM_LEASE_SEC = 90;
// The least a person gets to go on searching after a match that did not work out.
const REQUEUE_SEC = 60;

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

// Who a member looks for. Nothing chosen yet means the opposite gender first and,
// after a while, everybody; a choice the member made is never widened.
export async function searchPreference(user, override = null) {
  if ((await getSetting('app'))?.enableGenderFilter === false) return { filter: 'everyone', strict: false };
  const wish = override ?? (user.filterChosen ? user.browseFilter : null);
  if (['male', 'female'].includes(wish)) return { filter: wish, strict: true };
  if (wish === 'everyone') return { filter: 'everyone', strict: false };
  return { filter: user.gender === 'female' ? 'male' : user.gender === 'male' ? 'female' : 'everyone', strict: false };
}

export async function enqueueSearch(user, wish = null) {
  const matching = await getSetting('matching');
  if (matching?.enabled === false) return { ok: false, reason: 'MATCHING_DISABLED' };
  const current = await freshUser(user.id);
  if (!eligible(current)) return { ok: false, reason: 'NOT_REGISTERED' };
  user = current;
  const active = await getActiveChat(user.id);
  if (active) return { ok: false, reason: 'ALREADY_IN_CHAT', chat: active };

  const { filter, strict } = await searchPreference(user, wish);
  const now = nowDate();
  const timeout = Math.max(60, Number(matching?.searchTimeoutSec ?? 300));
  const existing = await getQueueEntry(user.id);
  if (existing && ['waiting', 'matching'].includes(existing.status) && (!existing.expiresAt || existing.expiresAt.getTime() > Date.now())) {
    // Choosing another gender while waiting changes the running search and keeps the place in line.
    if (existing.status === 'waiting' && (existing.genderFilter !== filter || existing.genderStrict !== strict)) {
      await db.update(queueEntries).set({ genderFilter: filter, genderStrict: strict, updatedAt: now })
        .where(and(eq(queueEntries.id, existing.id), eq(queueEntries.status, 'waiting'))).run();
      Object.assign(existing, { genderFilter: filter, genderStrict: strict });
    }
    return { ok: true, alreadyQueued: true, entry: existing };
  }
  if (await queueCount() >= Number(matching?.maxQueueSize ?? 1000)) return { ok: false, reason: 'QUEUE_FULL' };

  const searchToken = newToken(8);
  const values = {
    userId: user.id,
    gender: user.gender,
    genderFilter: filter,
    genderStrict: strict,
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
    // Only the state that was read is replaced: two taps at once start one search.
    [entry] = await db.update(queueEntries).set(values).where(and(
      eq(queueEntries.id, existing.id), eq(queueEntries.status, existing.status),
      sql`COALESCE(${queueEntries.searchToken}, '') = ${existing.searchToken ?? ''}`,
    )).returning();
  } else {
    [entry] = await db.insert(queueEntries).values(values).onConflictDoNothing({ target: queueEntries.userId }).returning();
  }
  if (!entry) {
    entry = await isInQueue(user.id);
    return entry ? { ok: true, entry, alreadyQueued: true } : { ok: false, reason: 'QUEUE_CONFLICT' };
  }
  await recordAnalyticsEvent('search_started', {
    userId: user.id,
    at: now,
    dedupeKey: `search:${user.id}:${searchToken}`,
  });
  return { ok: true, entry, alreadyQueued: false };
}

// Cancels a running search. Safe to repeat: only the call that changes the row
// has any effect. A chat both sides were already told about is not a search any
// more, so an old button cannot end it. `searchToken` limits it to one search.
export async function dequeueSearch(userId, { searchToken = null } = {}) {
  const entry = await getQueueEntry(userId);
  if (!entry || (searchToken && entry.searchToken !== searchToken)) return false;
  const now = nowDate();
  const [cancelled] = await db.update(queueEntries).set({
    status: 'cancelled',
    claimToken: null,
    updatedAt: now,
  }).where(and(
    eq(queueEntries.id, entry.id),
    sql`COALESCE(${queueEntries.searchToken}, '') = ${entry.searchToken ?? ''}`,
    sql`(${queueEntries.status} IN ('waiting', 'matching') OR (${queueEntries.status} = 'matched' AND ${queueEntries.notifiedAt} IS NULL))`,
  )).returning();
  if (!cancelled) return false;
  await recordAnalyticsEvent('search_cancelled', {
    userId: Number(userId), at: now, value: Math.max(0, unix(now) - unix(entry.createdAt)),
    dedupeKey: `cancel:${entry.id}:${entry.searchToken ?? entry.id}`,
  });
  // The row as it was cancelled, not as it was read: a chat may have been
  // attached in between. The other person goes back to their place in line.
  if (cancelled.chatId) await undoMatch(cancelled.chatId, 'search_cancelled_during_match');
  return true;
}

export async function formatPartnerCard(viewerLang, partner, { isFriendRoom = false, title = tr(viewerLang, isFriendRoom ? 'private_room_opened' : 'partner_found') } = {}) {
  const [perks, open] = await Promise.all([getMemberPerks(partner.id), publicView(partner)]);
  const card = [
    `👤 <b>${escapeHtml(decorateName(partner.displayName, perks))}</b>`,
    `🎂 ${tr(viewerLang, 'years_old', { age: Number(partner.age) || 0 })} · ${genderLabel(partner.gender, viewerLang)}`,
    partner.city ? `📍 ${escapeHtml(partner.city)}` : '',
    open.bio ? `📝 ${escapeHtml(open.bio)}` : '',
  ].filter(Boolean).join('\n');
  return `<b>${title}</b>\n\n${applyTheme(perks.theme, card)}`;
}

// Takes both people out of the line in ONE statement, or neither. Everything
// that may have changed since they were chosen is checked again inside it:
// cancellation, expiry, a new search, a ban, a running chat, a block.
async function claimPair(a, b) {
  const token = newToken(8);
  const now = unix();
  const claimed = await db.update(queueEntries).set({ status: 'matching', claimToken: token, updatedAt: nowDate() }).where(and(
    inArray(queueEntries.id, [a.id, b.id]),
    eq(queueEntries.status, 'waiting'),
    sql`(SELECT COUNT(*) FROM queue_entries q JOIN users u ON u.id = q.user_id
      WHERE q.status = 'waiting' AND q.expires_at > ${now} AND u.status = 'active' AND u.bot_blocked = 0
        AND ((q.id = ${a.id} AND q.search_token = ${a.searchToken}) OR (q.id = ${b.id} AND q.search_token = ${b.searchToken}))) = 2`,
    sql`NOT EXISTS (SELECT 1 FROM chat_participants p JOIN chats c ON c.id = p.chat_id
      WHERE p.user_id IN (${a.userId}, ${b.userId}) AND p.status = 'active' AND c.status = 'active')`,
    sql`NOT EXISTS (SELECT 1 FROM blocks k WHERE (k.blocker_id = ${a.userId} AND k.blocked_id = ${b.userId})
      OR (k.blocker_id = ${b.userId} AND k.blocked_id = ${a.userId}))`,
  )).returning({ id: queueEntries.id, userId: queueEntries.userId });
  return claimed.length === 2 ? token : null;
}

async function releaseClaim(token) {
  await db.update(queueEntries).set({ status: 'waiting', claimToken: null, chatId: null, updatedAt: nowDate() })
    .where(and(eq(queueEntries.claimToken, token), eq(queueEntries.status, 'matching'))).run();
}

async function endParticipation(chatId, endedAt = nowDate()) {
  await db.update(chatParticipants).set({ status: 'ended', endedAt })
    .where(and(eq(chatParticipants.chatId, Number(chatId)), eq(chatParticipants.status, 'active'))).run();
}

// Canonical ordering plus the participation ledger make this the final
// database-level single-active-chat guard. The ledger is necessary because two
// independent unique indexes on user_a_id/user_b_id do not catch a user appearing
// on opposite sides of two different rows.
async function repairOrphanedParticipation(a, b) {
  // A prior invocation may have ended the chat row and crashed before closing
  // its participation rows. Only chats of the two people concerned are looked at,
  // both sides of them; rows of a running chat are never touched.
  await db.update(chatParticipants).set({ status: 'ended', endedAt: nowDate() })
    .where(and(
      sql`${chatParticipants.chatId} IN (SELECT chat_id FROM chat_participants WHERE user_id IN (${a}, ${b}) AND status = 'active')`,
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
  await repairOrphanedParticipation(a, b);
  const busy = await db.get(sql`SELECT id FROM chats WHERE status = 'active'
    AND (user_a_id IN (${a}, ${b}) OR user_b_id IN (${a}, ${b})) LIMIT 1`);
  if (busy) return { ok: false, reason: 'ALREADY_IN_CHAT' };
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

// Both rows or nothing counts: one of them missing means a cancellation arrived.
async function markMatched(token, chatId) {
  const rows = await db.update(queueEntries).set({ status: 'matched', chatId, claimToken: null, notifiedAt: null, updatedAt: nowDate() })
    .where(and(eq(queueEntries.claimToken, token), eq(queueEntries.status, 'matching'))).returning({ id: queueEntries.id });
  return rows.length === 2;
}

// Ends a chat nobody was told about and puts the people who still want to search
// back in line at their original place. Returns the ids that are waiting again.
async function undoMatch(chatId, reason) {
  await abortChat(chatId, reason);
  const now = nowDate();
  const back = await db.update(queueEntries).set({
    status: 'waiting', chatId: null, claimToken: null, notifiedAt: null, updatedAt: now,
    // Time lost to the failed match is not taken from them.
    expiresAt: sql`MAX(COALESCE(${queueEntries.expiresAt}, 0), ${unix(now) + REQUEUE_SEC})`,
  }).where(and(
    eq(queueEntries.chatId, Number(chatId)), eq(queueEntries.status, 'matched'),
    sql`EXISTS (SELECT 1 FROM users u WHERE u.id = ${queueEntries.userId} AND u.status = 'active' AND u.bot_blocked = 0)`,
  )).returning({ userId: queueEntries.userId });
  await db.update(queueEntries).set({ status: 'cancelled', claimToken: null, updatedAt: now })
    .where(and(eq(queueEntries.chatId, Number(chatId)), eq(queueEntries.status, 'matched'))).run();
  return back.map((row) => row.userId);
}

// A card about a chat that will not happen is taken back.
async function withdrawCards(sent) {
  for (const [user, result] of sent) if (result?.message?.message_id) await deleteMsgSafe(user.tgId, result.message.message_id);
}

async function deliverMatch(pair) {
  const { chat, aId, bId } = pair;
  const [uA, uB] = await Promise.all([freshUser(aId), freshUser(bId)]);
  if (!uA || !uB) return { ok: false, reason: 'USER_UNAVAILABLE' };
  const running = await db.get(sql`SELECT id FROM chats WHERE id = ${chat.id} AND status = 'active'`);
  if (!running) return { ok: false, reason: 'CHAT_CHANGED' };

  let resA = null;
  let resB = null;
  try {
    const [likeA, likeB] = await Promise.all([
      db.select({ id: profileLikes.id }).from(profileLikes).where(and(eq(profileLikes.likerId, uA.id), eq(profileLikes.likedId, uB.id))).get(),
      db.select({ id: profileLikes.id }).from(profileLikes).where(and(eq(profileLikes.likerId, uB.id), eq(profileLikes.likedId, uA.id))).get(),
    ]);
    resA = await sendText(uA.tgId, await formatPartnerCard(uA.language, uB), {
      parse_mode: 'HTML', reply_markup: matchCardKeyboard(uA.language, chat.id, { liked: Boolean(likeA) }),
    });
    await sendText(uA.tgId, tr(uA.language, 'chat_instructions'), { reply_markup: chatReplyKeyboard(uA.language) });
    resB = await sendText(uB.tgId, await formatPartnerCard(uB.language, uA), {
      parse_mode: 'HTML', reply_markup: matchCardKeyboard(uB.language, chat.id, { liked: Boolean(likeB) }),
    });
    await sendText(uB.tgId, tr(uB.language, 'chat_instructions'), { reply_markup: chatReplyKeyboard(uB.language) });
  } catch (error) {
    await withdrawCards([[uA, resA], [uB, resB]]);
    return { ok: false, reason: 'DELIVERY_ERROR', error: error?.message };
  }
  if (resA?.blocked || resB?.blocked) {
    await withdrawCards([[uA, resA], [uB, resB]]);
    return { ok: false, reason: 'PARTNER_BLOCKED' };
  }

  await db.update(chats).set({ cardMsgA: resA?.message?.message_id ?? null, cardMsgB: resB?.message?.message_id ?? null })
    .where(eq(chats.id, chat.id)).run();
  const told = await db.update(queueEntries).set({ notifiedAt: nowDate(), updatedAt: nowDate() })
    .where(and(eq(queueEntries.chatId, chat.id), eq(queueEntries.status, 'matched'))).returning();
  if (told.length < 2) {
    // Somebody cancelled while the cards were on their way.
    await withdrawCards([[uA, resA], [uB, resB]]);
    return { ok: false, reason: 'CHAT_CHANGED' };
  }
  for (const row of told) if (row.statusMsgId) await deleteMsgSafe(row.userId === aId ? uA.tgId : uB.tgId, row.statusMsgId);
  return { ok: true, resA, resB };
}

const LINE_SIZE = 40;
const LINES = ['male', 'female'].flatMap((gender) => ['everyone', 'male', 'female'].map((filter) => [gender, filter]));

const lineEntry = (row) => ({
  id: Number(row.id), userId: Number(row.userId), gender: row.gender, genderFilter: row.genderFilter,
  strict: Boolean(row.strict), createdSec: Number(row.createdSec), searchToken: row.searchToken,
});
const LINE_COLUMNS = `q.id, q.user_id AS userId, q.gender, q.gender_filter AS genderFilter, q.gender_strict AS strict,
  q.created_at AS createdSec, q.search_token AS searchToken`;
// Somebody who was banned or blocked the bot must not hold a place at the front.
const REACHABLE = "JOIN users u ON u.id = q.user_id AND u.status = 'active' AND u.bot_blocked = 0";

// Does `a` accept `b`? 2 = what they asked for, 1 = only because they waited
// long enough, 0 = no.
function accepts(a, b, now, relaxSec) {
  if (a.genderFilter === 'everyone' || a.genderFilter === b.gender) return 2;
  return !a.strict && now - a.createdSec >= relaxSec ? 1 : 0;
}

// Best partners of one person: both wishes met first, then whoever waited longest.
// One indexed query however long the line is.
async function partnersFor(entry, { now, relaxSec, cooldownCutoff }, limit = 4) {
  const relaxed = !entry.strict && now - entry.createdSec >= relaxSec;
  const wish = entry.genderFilter;
  const rows = await db.all(`SELECT ${LINE_COLUMNS} FROM queue_entries q ${REACHABLE}
    WHERE q.status = 'waiting' AND q.expires_at > :now AND q.user_id != :me
      ${wish === 'everyone' || relaxed ? '' : 'AND q.gender = :wish'}
      AND (q.gender_filter IN ('everyone', :gender) OR (q.gender_strict = 0 AND q.created_at <= :relaxBefore))
      AND NOT EXISTS (SELECT 1 FROM blocks k WHERE (k.blocker_id = :me AND k.blocked_id = q.user_id) OR (k.blocker_id = q.user_id AND k.blocked_id = :me))
      AND NOT EXISTS (SELECT 1 FROM recent_pairs r WHERE r.user_a_id = MIN(:me, q.user_id) AND r.user_b_id = MAX(:me, q.user_id) AND r.ended_at > :cutoff)
    ORDER BY (q.gender_filter IN ('everyone', :gender)) ${wish === 'everyone' ? '' : '+ (q.gender = :wish)'} DESC, q.created_at, q.id LIMIT :lim`, {
    ':now': now, ':me': entry.userId, ':gender': entry.gender ?? '', ':relaxBefore': now - relaxSec, ':cutoff': cooldownCutoff, ':lim': limit,
    ...(wish === 'everyone' ? {} : { ':wish': wish }),
  });
  return rows.map(lineEntry);
}

// The front of each of the six lines (own gender x wanted gender). Reading them
// separately is what prevents starvation: a crowd nobody can be matched with
// fills its own line only and never hides the people behind it.
async function readLines(now) {
  const rows = await db.all(LINES.map(([gender, filter]) => `SELECT * FROM (SELECT ${LINE_COLUMNS} FROM queue_entries q ${REACHABLE}
    WHERE q.status = 'waiting' AND q.gender = '${gender}' AND q.gender_filter = '${filter}' AND q.expires_at > :now
    ORDER BY q.created_at, q.id LIMIT ${LINE_SIZE})`).join(' UNION ALL '), { ':now': now });
  return rows.map(lineEntry).sort((a, b) => a.createdSec - b.createdSec || a.id - b.id);
}

const pairKey = (a, b) => `${Math.min(a, b)}:${Math.max(a, b)}`;

// Blocks and recent chats among the waiting people, in two queries for the whole cycle.
async function forbiddenPairs(cooldownCutoff) {
  const waiting = "(SELECT user_id FROM queue_entries WHERE status = 'waiting')";
  const [blocked, recent] = await Promise.all([
    db.all(`SELECT blocker_id AS a, blocked_id AS b FROM blocks WHERE blocker_id IN ${waiting} AND blocked_id IN ${waiting}`),
    db.all(`SELECT user_a_id AS a, user_b_id AS b FROM recent_pairs WHERE ended_at > :cutoff AND user_a_id IN ${waiting} AND user_b_id IN ${waiting}`, { ':cutoff': cooldownCutoff }),
  ]);
  return new Set([...blocked, ...recent].map((row) => pairKey(Number(row.a), Number(row.b))));
}

// Claim, chat, mark. Any failure leaves both people waiting in their old place.
async function makePair(a, b, now) {
  const token = await claimPair(a, b);
  if (!token) return null;
  // A cancellation that came right after the claim: no chat is made at all.
  const held = await db.get(sql`SELECT COUNT(*) AS n FROM queue_entries WHERE claim_token = ${token} AND status = 'matching'`);
  if (Number(held?.n) !== 2) {
    await releaseClaim(token);
    return null;
  }
  const created = await createChatAtomic(a.userId, b.userId, { kind: 'anon', meta: { matchClaims: [token] } });
  if (!created.ok) {
    await releaseClaim(token);
    if (created.reason === 'CHAT_CREATE_FAILED') await recordAnalyticsEvent('match_error', { at: nowDate() });
    return null;
  }
  const { chat } = created;
  if (!(await markMatched(token, chat.id))) {
    await undoMatch(chat.id, 'search_cancelled_during_match');
    await releaseClaim(token);
    return null;
  }
  // A half-written step must not swallow the first chat message.
  await db.run(sql`UPDATE users SET state = NULL WHERE id IN (${a.userId}, ${b.userId}) AND state NOT LIKE '%"step":"adm_%'`);
  await recordAnalyticsEvent('match_found', {
    at: nowDate(), value: Math.round(Math.max(0, 2 * now - a.createdSec - b.createdSec) / 2), dedupeKey: `match:${chat.id}`,
  });
  return { chat, aId: a.userId, bId: b.userId };
}

async function deliverPair(pair, onRequeue) {
  const result = await deliverMatch(pair);
  if (result.ok) {
    // Only a chat both were told about counts; report trust depends on this number.
    await db.run(sql`UPDATE users SET total_chats = total_chats + 1 WHERE id IN (${pair.aId}, ${pair.bId})`);
    return true;
  }
  await undoMatch(pair.chat.id, result.reason ?? 'delivery_failed');
  await recordAnalyticsEvent('match_rejected', { at: nowDate(), dedupeKey: `matchfailed:${pair.chat.id}` });
  const back = await db.select({ userId: queueEntries.userId }).from(queueEntries)
    .where(and(inArray(queueEntries.userId, [pair.aId, pair.bId]), eq(queueEntries.status, 'waiting'))).all();
  for (const { userId } of back) await onRequeue?.(userId);
  return false;
}

async function matchLimits() {
  const matching = await getSetting('matching');
  const now = unix();
  return {
    enabled: matching?.enabled !== false, now,
    relaxSec: Math.max(0, Number(matching?.preferenceRelaxSec ?? 45)),
    cooldownCutoff: now - Math.max(0, Number(matching?.repeatMatchCooldownMin ?? 30)) * 60,
  };
}

// The moment somebody starts to search: only their own partner is looked for.
// When many arrive together they all want the same longest waiting people; the
// ones who lose that race look again, now in a different order.
export async function matchNow(userId, { onRequeue } = {}) {
  const limits = await matchLimits();
  if (!limits.enabled) return { matched: 0 };
  let attempted = 0;
  for (let round = 0; round < 6; round++) {
    const row = await db.get(`SELECT ${LINE_COLUMNS} FROM queue_entries q WHERE q.user_id = :me AND q.status = 'waiting' AND q.expires_at > :now`,
      { ':me': Number(userId), ':now': limits.now });
    if (!row) break; // matched by somebody else, or cancelled
    const me = lineEntry(row);
    const partners = await partnersFor(me, limits, round ? 12 : 3);
    if (!partners.length) break;
    if (round) partners.sort(() => Math.random() - 0.5);
    for (const partner of partners.slice(0, 3)) {
      const pair = await makePair(me, partner, limits.now);
      if (!pair) continue;
      attempted++;
      if (await deliverPair(pair, onRequeue)) return { matched: 1, attempted };
      return { matched: 0, attempted };
    }
  }
  return { matched: 0, attempted };
}

async function matchLines(limits, maxPairs) {
  const entries = await readLines(limits.now);
  if (entries.length < 2) return [];
  const forbidden = await forbiddenPairs(limits.cooldownCutoff);
  const used = new Set();
  const pairs = [];
  for (const a of entries) {
    if (pairs.length >= maxPairs) break;
    if (used.has(a.userId)) continue;
    const partners = entries.filter((b) => b.userId !== a.userId && !used.has(b.userId) && !forbidden.has(pairKey(a.userId, b.userId)))
      .map((b) => {
        const [mine, theirs] = [accepts(a, b, limits.now, limits.relaxSec), accepts(b, a, limits.now, limits.relaxSec)];
        return { b, fit: mine && theirs ? mine + theirs : 0 };
      })
      .filter(({ fit }) => fit > 0).sort((x, y) => y.fit - x.fit || x.b.createdSec - y.b.createdSec || x.b.id - y.b.id);
    for (const { b } of partners.slice(0, 3)) {
      const pair = await makePair(a, b, limits.now);
      if (!pair) continue;
      used.add(a.userId); used.add(b.userId);
      pairs.push(pair);
      break;
    }
  }
  return pairs;
}

// Every minute: the longest waiting person chooses first. This finds what a new
// search cannot: wishes that have just been widened and cooldowns that ended.
export async function runMatchCycle({ maxPairs = 6, onRequeue } = {}) {
  const limits = await matchLimits();
  if (!limits.enabled) return { matched: 0 };
  const pairs = [];
  let delivered = 0;
  // Each pass sees the front of every line only, so a long line takes several.
  while (pairs.length < maxPairs) {
    const found = await matchLines(limits, maxPairs - pairs.length);
    if (!found.length) break;
    pairs.push(...found);
    // Sent a few at a time, so one slow delivery does not hold up all others.
    for (let i = 0; i < found.length; i += 5) {
      const results = await Promise.all(found.slice(i, i + 5).map((pair) => deliverPair(pair, onRequeue)));
      delivered += results.filter(Boolean).length;
    }
  }
  return { matched: delivered, attempted: pairs.length };
}

// What a crash can leave behind, put right after the lease ends:
//  - claimed, no chat           -> back to waiting
//  - claimed, chat not attached -> the chat is closed, both wait again
//  - matched, never announced   -> announced now, or undone when the chat is gone
export async function recoverMatching({ onRequeue } = {}) {
  const staleSec = unix() - CLAIM_LEASE_SEC;
  const stale = await db.select().from(queueEntries).where(and(
    sql`(${queueEntries.status} = 'matching' OR (${queueEntries.status} = 'matched' AND ${queueEntries.notifiedAt} IS NULL))`,
    sql`${queueEntries.updatedAt} < ${staleSec}`,
  )).orderBy(asc(queueEntries.updatedAt)).limit(40).all();
  const seen = new Set();
  for (const row of stale) {
    if (row.status === 'matched') {
      if (seen.has(row.chatId)) continue;
      seen.add(row.chatId);
      const [chat] = await db.select().from(chats).where(and(eq(chats.id, Number(row.chatId ?? 0)), eq(chats.status, 'active'))).all();
      // Renewing the lease first means a second worker leaves this chat alone.
      const mine = await db.update(queueEntries).set({ updatedAt: nowDate() }).where(and(
        eq(queueEntries.id, row.id), eq(queueEntries.status, 'matched'), sql`${queueEntries.updatedAt} < ${staleSec}`,
      )).returning({ id: queueEntries.id });
      if (!mine.length) continue;
      if (chat) await deliverPair({ chat, aId: chat.userAId, bId: chat.userBId }, onRequeue);
      else if (row.chatId) for (const id of await undoMatch(row.chatId, 'chat_missing')) await onRequeue?.(id);
      continue;
    }
    const orphan = await getActiveChat(row.userId);
    if (orphan?.meta?.matchClaims?.includes(row.claimToken)) await abortChat(orphan.id, 'matching_crashed');
    await db.update(queueEntries).set({
      status: 'waiting', claimToken: null, chatId: null, updatedAt: nowDate(),
      expiresAt: sql`MAX(COALESCE(${queueEntries.expiresAt}, 0), ${unix() + REQUEUE_SEC})`,
    }).where(and(eq(queueEntries.id, row.id), eq(queueEntries.status, 'matching'), eq(queueEntries.claimToken, row.claimToken))).run();
  }
  return stale.length;
}

// Ends searches whose time is up. `onExpired(user, entry)` tells the member.
export async function enforceSearchTimeouts({ limit = 100, onExpired } = {}) {
  const matching = await getSetting('matching');
  const maxSec = Math.max(60, Number(matching?.searchTimeoutSec ?? 300));
  const now = nowDate();
  const nowSec = unix(now);
  const expired = await db.update(queueEntries).set({ status: 'expired', claimToken: null, updatedAt: now })
    .where(and(
      eq(queueEntries.status, 'waiting'),
      sql`${queueEntries.id} IN (SELECT id FROM queue_entries WHERE status = 'waiting' AND expires_at <= ${nowSec} ORDER BY expires_at LIMIT ${limit})`,
    )).returning();
  for (const row of expired) {
    const waitingSeconds = Math.max(0, nowSec - unix(row.createdAt));
    await recordAnalyticsEvent('search_expired', {
      userId: row.userId, at: now, value: waitingSeconds,
      dedupeKey: `expired:${row.id}:${row.searchToken ?? row.id}`,
    });
    const user = await freshUser(row.userId);
    if (!user || user.botBlocked) continue;
    if (user.lastSeenAt && unix(user.lastSeenAt) < nowSec - maxSec) {
      await recordAnalyticsEvent('search_abandoned', { userId: user.id, at: now, value: waitingSeconds });
    }
    await onExpired?.(user, row);
  }
  return expired.length;
}
