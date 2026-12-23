// Browsing profiles: who is shown next, and what happens on like, skip, block
// and report. Works without anybody being online, which is what gives a new bot
// something to do.
import { cache, db } from 'sdk';
import { eq, and, gte, isNull, sql } from 'sdk/db';
import { anonMessages, blocks, profileLikes, profileViews, reports, users } from '../schema.js';
import { getSetting } from './config.js';
import { tehranDayStart } from './dates.js';
import { addMutualFriend } from './friends.js';
import { allowAction } from './rateGate.js';
import { searchPreference } from './matching.js';
import { checkReporterGates, isTrustedReporter } from './reportFlow.js';
import { addSeconds, nowDate } from './text.js';

const DAY = 86400;
// How long a profile stays out of the deck after each answer.
const HIDE_SECONDS = { skip: 3 * DAY, like: 30 * DAY, message: 30 * DAY, report: 3650 * DAY };
const MEDIA_REVIEW_REPORTS = 3;

// Members nobody may see or contact here: banned, gone, hidden or unregistered.
const LISTED = `u.status = 'active' AND u.bot_blocked = 0 AND u.discover_status = 'on' AND u.registration_completed_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = :me AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = :me))`;
const LIKED_ME = 'EXISTS (SELECT 1 FROM profile_likes l WHERE l.liker_id = u.id AND l.liked_id = :me)';
// Already shown in the viewer's present pass through the profiles.
const NOT_SHOWN = 'NOT EXISTS (SELECT 1 FROM profile_views v WHERE v.viewer_id = :me AND v.target_id = u.id AND v.cycle >= :cycle)';
// A new pass starts by itself, but not before this much time: with few members
// the same faces would otherwise return at once.
const CYCLE_MIN_SECONDS = 12 * 3600;
const NOT_ANSWERED = 'NOT EXISTS (SELECT 1 FROM profile_views v WHERE v.viewer_id = :me AND v.target_id = u.id AND v.hidden_until > :now)';
const LIKES_INBOX = `u.id != :me AND ${LISTED} AND ${LIKED_ME} AND ${NOT_ANSWERED}
  AND NOT EXISTS (SELECT 1 FROM profile_likes m WHERE m.liker_id = :me AND m.liked_id = u.id)`;

// Rows that no longer hide anything are dropped, so the table stays about as
// large as what members really looked at in the last weeks.
export async function pruneProfileViews(limit = 2000) {
  const now = Math.floor(Date.now() / 1000);
  await db.run(sql`DELETE FROM profile_views WHERE id IN (SELECT v.id FROM profile_views v LEFT JOIN users u ON u.id = v.viewer_id
    WHERE v.hidden_until <= ${now} AND (u.id IS NULL OR v.cycle < u.browse_cycle) LIMIT ${limit})`);
}

const params = (user) => ({ ':me': user.id, ':now': Math.floor(Date.now() / 1000) });
const load = async (row) => (row ? await db.select().from(users).where(eq(users.id, Number(row.id))).get() : null);

export async function getVisibleProfile(viewer, targetId) {
  const id = Number(targetId);
  if (!Number.isSafeInteger(id) || id === viewer.id) return null;
  return await load(await db.get(`SELECT u.id FROM users u WHERE u.id = :id AND ${LISTED}`, { ':me': viewer.id, ':id': id })) ?? null;
}

// Most recently active first. last_seen_at is written at most once a minute, so
// people within the same minute are equal, and only then do VIP, a like for the
// viewer and media decide. Without a known activity a profile comes last.
async function findProfile(user, cycle, gender) {
  const now = Math.floor(Date.now() / 1000);
  return await db.get(
    `SELECT u.id FROM users u WHERE u.id != :me AND ${LISTED} AND ${NOT_ANSWERED} AND ${NOT_SHOWN} ${gender ? 'AND u.gender = :gender' : ''}
     ORDER BY COALESCE(u.last_seen_at, 0) / 60 DESC,
       EXISTS (SELECT 1 FROM member_profiles mp WHERE mp.user_id = u.id AND mp.vip_until > :now) DESC,
       ${LIKED_ME} DESC,
       (u.media_hidden = 0 AND u.show_photo = 1 AND EXISTS (SELECT 1 FROM profile_media p WHERE p.user_id = u.id AND p.review_status = 'approved')) DESC,
       u.id DESC LIMIT 1`,
    { ':me': user.id, ':now': now, ':cycle': cycle, ...(gender ? { ':gender': gender } : {}) },
  );
}

// Who is next, without changing anything. `restart` means every profile of this
// pass was shown and the answer belongs to a new one.
async function peekProfile(user) {
  const row = await db.get(sql`SELECT browse_cycle AS cycle, browse_cycle_at AS since FROM users WHERE id = ${user.id}`);
  const cycle = Number(row?.cycle ?? 1);
  const { filter, strict } = await searchPreference(user);
  const wishes = filter === 'everyone' ? [null] : strict ? [filter] : [filter, null];
  const old = row?.since && Math.floor(Date.now() / 1000) - Number(row.since) >= CYCLE_MIN_SECONDS;
  for (const pass of old ? [cycle, cycle + 1] : [cycle]) {
    for (const gender of wishes) {
      const found = await findProfile(user, pass, gender);
      if (found) return { id: Number(found.id), cycle: pass, restart: pass > cycle };
    }
  }
  return null;
}

export async function nextProfile(user) {
  return await load(await peekProfile(user));
}

// Picks the next profile and records it as shown. The record is also the claim:
// two quick taps get two different people, never the same card twice.
export async function takeNextProfile(user) {
  for (let i = 0; i < 5; i++) {
    const next = await peekProfile(user);
    if (!next) return null;
    const now = Math.floor(Date.now() / 1000);
    if (next.restart) {
      await db.run(sql`UPDATE users SET browse_cycle = ${next.cycle}, browse_cycle_at = ${now} WHERE id = ${user.id} AND browse_cycle = ${next.cycle - 1}`);
    } else {
      await db.run(sql`UPDATE users SET browse_cycle_at = ${now} WHERE id = ${user.id} AND browse_cycle_at IS NULL`);
    }
    const taken = await db.all(sql`INSERT INTO profile_views (viewer_id, target_id, action, hidden_until, cycle) VALUES (${user.id}, ${next.id}, 'seen', 0, ${next.cycle})
      ON CONFLICT (viewer_id, target_id) DO UPDATE SET cycle = ${next.cycle} WHERE profile_views.cycle < ${next.cycle} RETURNING id`);
    if (taken.length) return await load(next);
  }
  return null;
}

export async function nextLiker(user) {
  return await load(await db.get(`SELECT u.id FROM users u WHERE ${LIKES_INBOX} ORDER BY u.last_seen_at DESC LIMIT 1`, params(user)));
}

export async function countNewLikes(user) {
  const row = await db.get(`SELECT COUNT(*) AS n FROM users u WHERE ${LIKES_INBOX}`, params(user));
  return Number(row?.n ?? 0);
}

export async function markViewed(viewerId, targetId, action) {
  const values = { action, hiddenUntil: addSeconds(nowDate(), HIDE_SECONDS[action]) };
  await db.insert(profileViews).values({ viewerId: Number(viewerId), targetId: Number(targetId), ...values })
    .onConflictDoUpdate({ target: [profileViews.viewerId, profileViews.targetId], set: values }).run();
}

// Unlike the toggle inside chats, tapping ❤️ twice here never removes the like.
export async function likeProfile(user, target) {
  const [created] = await db.insert(profileLikes).values({ likerId: user.id, likedId: target.id, notified: true })
    .onConflictDoNothing().returning();
  await markViewed(user.id, target.id, 'like');
  const back = await db.select({ id: profileLikes.id }).from(profileLikes)
    .where(and(eq(profileLikes.likerId, target.id), eq(profileLikes.likedId, user.id))).get();
  const friendship = back ? await addMutualFriend(user.id, target.id) : null;
  return { created: Boolean(created), mutual: Boolean(back), friends: Boolean(friendship?.ok) };
}

// One like notice per hour is a reason to come back; more would be noise.
export async function mayNotifyLike(userId) {
  return await allowAction('likenotice', userId, 1, 3600);
}

export async function freeProfileMessagesLeft(userId) {
  const econ = await getSetting('economy');
  const used = await db.$count(anonMessages, and(
    eq(anonMessages.senderId, Number(userId)), eq(anonMessages.kind, 'profile'), gte(anonMessages.createdAt, tehranDayStart()),
  ));
  return Math.max(0, Number(econ?.freeProfileMessages ?? 10) - used);
}

export async function blockMember(userId, targetId) {
  await db.insert(blocks).values({ blockerId: Number(userId), blockedId: Number(targetId) }).onConflictDoNothing().run();
}

export async function reportProfile(reporter, target, reason) {
  const gate = await checkReporterGates(reporter.id);
  if (!gate.ok) return gate;
  const previous = await db.select({ id: reports.id }).from(reports).where(and(
    eq(reports.reporterId, reporter.id), eq(reports.reportedId, target.id), eq(reports.status, 'pending'),
    isNull(reports.chatId), isNull(reports.anonMessageId),
  )).get();
  if (previous) return { ok: false, reason: 'ALREADY_REPORTED' };

  const [report] = await db.insert(reports).values({
    reporterId: reporter.id,
    reportedId: target.id,
    reason,
    evidence: { kind: 'profile', displayName: target.displayName, bio: target.bio ?? '' },
    trusted: await isTrustedReporter(reporter, true),
    status: 'pending',
  }).returning();
  await db.update(users).set({ reportsSent: sql`${users.reportsSent} + 1` }).where(eq(users.id, reporter.id)).run();
  await db.update(users).set({ reportsReceived: sql`${users.reportsReceived} + 1` }).where(eq(users.id, target.id)).run();
  await markViewed(reporter.id, target.id, 'report');

  // Different people complaining hides the media until an admin has looked.
  const row = await db.get(`SELECT COUNT(DISTINCT reporter_id) AS n FROM reports
    WHERE reported_id = :id AND status = 'pending' AND chat_id IS NULL AND anon_message_id IS NULL`, { ':id': target.id });
  if (Number(row?.n ?? 0) >= MEDIA_REVIEW_REPORTS) {
    await db.update(users).set({ mediaHidden: true }).where(eq(users.id, target.id)).run();
  }
  return { ok: true, report };
}

// ---- live chat invitations between two members who already know each other ----
const LIVE_TTL = 3600;
const liveKey = (from, to) => `live:${from}:${to}`;

export async function haveTalked(a, b) {
  return Boolean(await db.get(`SELECT m.id FROM anon_messages m JOIN anon_threads t ON t.id = m.thread_id
    WHERE ((t.owner_id = :a AND t.sender_id = :b) OR (t.owner_id = :b AND t.sender_id = :a))
      AND m.kind IN ('profile', 'profile_reply') LIMIT 1`, { ':a': Number(a), ':b': Number(b) }));
}

export async function saveLiveInvite(fromId, toId) {
  await cache.set(liveKey(fromId, toId), true, { ttl: LIVE_TTL });
}

export async function hasLiveInvite(fromId, toId) {
  return Boolean(await cache.get(liveKey(fromId, toId)));
}

export async function clearLiveInvites(a, b) {
  await cache.delete(liveKey(a, b));
  await cache.delete(liveKey(b, a));
}

// ---- "tell me when somebody comes" ----
export async function requestOnlineAlert(userId) {
  await db.update(users).set({ onlineAlertAt: nowDate() }).where(eq(users.id, Number(userId))).run();
}

// Takes up to `limit` waiting requests; each member is notified once.
export async function takeOnlineAlerts(searcher, limit = 5) {
  const rows = await db.all(`SELECT u.id FROM users u WHERE u.online_alert_at > :since AND u.id != :me
    AND u.status = 'active' AND u.bot_blocked = 0
    AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = :me AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = :me))
    AND NOT EXISTS (SELECT 1 FROM chat_participants c WHERE c.user_id = u.id AND c.status = 'active')
    ORDER BY u.online_alert_at DESC LIMIT :lim`, { ':me': searcher.id, ':since': Math.floor(Date.now() / 1000) - 2 * DAY, ':lim': limit });
  const taken = [];
  for (const { id } of rows) {
    const [user] = await db.update(users).set({ onlineAlertAt: null })
      .where(and(eq(users.id, Number(id)), sql`${users.onlineAlertAt} IS NOT NULL`)).returning();
    if (user) taken.push(user);
  }
  return taken;
}
