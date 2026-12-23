// Friends list, friendship invites, free friend DMs, and anonymous profile likes.
import { db } from 'sdk';
import { eq, and, desc } from 'sdk/db';
import { friendRequests, friends, friendshipInvites, profileLikes, users } from '../schema.js';
import { getSetting } from './config.js';
import { tr } from './i18n.js';
import { btn, inline } from './keyboards.js';
import { sendText } from './outbox.js';
import { nowDate } from './text.js';

export async function addMutualFriend(userAId, userBId, sourceChatId = null) {
  if (Number(userAId) === Number(userBId)) return { ok: false, reason: 'SELF' };
  const growth = await getSetting('growth');
  const maxFriends = Math.max(5, Number(growth?.maxFriends ?? 50));
  if (await areFriends(userAId, userBId)) return { ok: true, created: false };
  for (const id of [userAId, userBId]) {
    if (await db.$count(friends, eq(friends.userId, Number(id))) >= maxFriends) return { ok: false, reason: 'LIMIT_REACHED' };
  }

  await db.insert(friends).values([
    { userId: Number(userAId), friendId: Number(userBId), sourceChatId },
    { userId: Number(userBId), friendId: Number(userAId), sourceChatId },
  ]).onConflictDoNothing().run();

  return { ok: true, created: true };
}

// Opening a friend link: its owner sent it, so both sides agree. The owner is told.
export async function befriend(user, otherId, sourceChatId = null) {
  if (await (await import('./matching.js')).isBlockedPair(user.id, Number(otherId))) return { ok: false, reason: 'BLOCKED' };
  const result = await addMutualFriend(user.id, otherId, sourceChatId);
  if (result.created) {
    const other = await db.select().from(users).where(eq(users.id, Number(otherId))).get();
    if (other && !other.botBlocked) {
      await sendText(other.tgId, tr(other.language, 'friend_added_by', { name: user.displayName })).catch(() => {});
    }
  }
  return result;
}

// ---- «افزودن دوست» in a chat: both sides have to agree ----
const ASK_AGAIN_AFTER = 7 * 86400_000;

const findRequest = async (requesterId, targetId) => await db.select().from(friendRequests)
  .where(and(eq(friendRequests.requesterId, Number(requesterId)), eq(friendRequests.targetId, Number(targetId)))).get();

// status: friends (already, or both have now asked), sent, or waiting (asked before).
export async function requestFriend(user, otherId, chatId = null) {
  if (await (await import('./matching.js')).isBlockedPair(user.id, Number(otherId))) return { ok: false, reason: 'BLOCKED' };
  if (await areFriends(user.id, otherId)) return { ok: true, status: 'friends' };
  const other = await db.select().from(users).where(eq(users.id, Number(otherId))).get();
  if (!other || other.status !== 'active' || other.botBlocked) return { ok: false, reason: 'RECIPIENT_UNAVAILABLE' };
  // The other side asked first: this tap is the answer.
  if ((await findRequest(other.id, user.id))?.status === 'pending') {
    const answer = await answerFriendRequest(user, other.id, true);
    return answer.ok ? { ok: true, status: 'friends', told: true } : answer;
  }
  const maxFriends = Math.max(5, Number((await getSetting('growth'))?.maxFriends ?? 50));
  if (await db.$count(friends, eq(friends.userId, user.id)) >= maxFriends) return { ok: false, reason: 'LIMIT_REACHED' };

  const now = nowDate();
  const previous = await findRequest(user.id, other.id);
  // An open or declined request is not repeated for a week, so nobody is pestered.
  if (previous && previous.status !== 'accepted' && now.getTime() - previous.requestedAt.getTime() < ASK_AGAIN_AFTER) return { ok: true, status: 'waiting' };
  const values = { chatId: chatId ? Number(chatId) : null, status: 'pending', requestedAt: now };
  const [saved] = previous
    ? await db.update(friendRequests).set(values)
      .where(and(eq(friendRequests.id, previous.id), eq(friendRequests.requestedAt, previous.requestedAt), eq(friendRequests.status, previous.status))).returning()
    : await db.insert(friendRequests).values({ requesterId: user.id, targetId: other.id, ...values }).onConflictDoNothing().returning();
  if (!saved) return { ok: true, status: 'waiting' };
  await sendText(other.tgId, tr(other.language, 'friend_ask', { name: user.displayName }), { reply_markup: inline([[
    btn(tr(other.language, 'btn_accept'), `fr:ok:${user.id}`), btn(tr(other.language, 'btn_decline'), `fr:no:${user.id}`),
  ]]) });
  return { ok: true, status: 'sent' };
}

// The asking side hears only good news; a refusal stays private.
export async function answerFriendRequest(user, requesterId, accept) {
  const request = await findRequest(requesterId, user.id);
  if (request?.status !== 'pending') return { ok: false, reason: 'NOT_PENDING' };
  const setStatus = async (from, to) => (await db.update(friendRequests).set({ status: to })
    .where(and(eq(friendRequests.id, request.id), eq(friendRequests.status, from))).returning()).length > 0;
  if (!accept) return await setStatus('pending', 'declined') ? { ok: true, accepted: false } : { ok: false, reason: 'NOT_PENDING' };

  const requester = await db.select().from(users).where(eq(users.id, Number(requesterId))).get();
  if (!requester || requester.status !== 'active') return { ok: false, reason: 'RECIPIENT_UNAVAILABLE' };
  if (await (await import('./matching.js')).isBlockedPair(user.id, requester.id)) return { ok: false, reason: 'BLOCKED' };
  if (!await setStatus('pending', 'accepted')) return { ok: false, reason: 'NOT_PENDING' };
  const result = await addMutualFriend(user.id, requester.id, request.chatId);
  if (!result.ok) {
    // A full list can be tidied up, so the request stays open.
    await setStatus('accepted', 'pending');
    return result;
  }
  for (const [me, friend] of [[user, requester], [requester, user]]) {
    if (me.botBlocked) continue;
    await sendText(me.tgId, tr(me.language, 'friend_now', { name: friend.displayName }), {
      reply_markup: inline([[btn(tr(me.language, 'btn_message'), `frdm:${friend.id}`)]]), effect: 'heart',
    }).catch(() => {});
  }
  return { ok: true, accepted: true };
}

export async function removeMutualFriend(userAId, userBId) {
  await db.delete(friends)
    .where(and(eq(friends.userId, Number(userAId)), eq(friends.friendId, Number(userBId))))
    .run();
  await db.delete(friends)
    .where(and(eq(friends.userId, Number(userBId)), eq(friends.friendId, Number(userAId))))
    .run();
}

export async function listFriends(userId, limit = 50) {
  const rows = await db.select().from(friends)
    .where(eq(friends.userId, Number(userId)))
    .orderBy(desc(friends.createdAt))
    .limit(limit)
    .all();
  const out = [];
  for (const row of rows) {
    const u = await db.select({
      id: users.id,
      tgId: users.tgId,
      publicId: users.publicId,
      displayName: users.displayName,
      age: users.age,
      gender: users.gender,
      status: users.status,
      lastSeenAt: users.lastSeenAt,
    }).from(users).where(eq(users.id, row.friendId)).get();
    if (u && u.status === 'active') out.push(u);
  }
  return out;
}

export async function areFriends(userAId, userBId) {
  const row = await db.select({ id: friends.id }).from(friends)
    .where(and(eq(friends.userId, Number(userAId)), eq(friends.friendId, Number(userBId))))
    .get();
  return Boolean(row);
}

export async function getFriendInviteOwner(code) {
  const row = await db.select().from(friendshipInvites)
    .where(eq(friendshipInvites.code, String(code))).get();
  if (!row) return null;
  return await db.select().from(users).where(eq(users.id, row.ownerId)).get();
}

// Toggle anonymous like (1 per pair, withdrawable, notified once per pair).
export async function toggleProfileLike(likerId, likedId, chatId = null) {
  if (Number(likerId) === Number(likedId)) return { ok: false, reason: 'SELF' };
  const existing = await db.select().from(profileLikes)
    .where(and(eq(profileLikes.likerId, Number(likerId)), eq(profileLikes.likedId, Number(likedId))))
    .get();
  if (existing) {
    await db.delete(profileLikes).where(eq(profileLikes.id, existing.id)).run();
    const total = await db.$count(profileLikes, eq(profileLikes.likedId, Number(likedId)));
    return { ok: true, liked: false, total };
  }
  const [created] = await db.insert(profileLikes).values({
    likerId: Number(likerId),
    likedId: Number(likedId),
    chatId: chatId ? Number(chatId) : null,
    notified: true,
    createdAt: nowDate(),
  }).onConflictDoNothing().returning();

  const total = await db.$count(profileLikes, eq(profileLikes.likedId, Number(likedId)));
  const back = created ? await db.select({ id: profileLikes.id }).from(profileLikes)
    .where(and(eq(profileLikes.likerId, Number(likedId)), eq(profileLikes.likedId, Number(likerId)))).get() : null;
  if (back) return { ok: true, liked: true, total, mutual: true, friends: (await addMutualFriend(likerId, likedId, chatId)).ok };
  if (created) {
    const likedUser = await db.select().from(users).where(eq(users.id, Number(likedId))).get();
    if (likedUser) await (await import('./randomChat.js')).notifyLike(likedUser);
  }
  return { ok: true, liked: true, total };
}

export async function countLikesReceived(userId) {
  return await db.$count(profileLikes, eq(profileLikes.likedId, Number(userId)));
}
