// Friends list, friendship invites, free friend DMs, and anonymous profile likes.
import { db } from 'sdk';
import { eq, and, desc } from 'sdk/db';
import { friends, friendshipInvites, profileLikes, users } from '../schema.js';
import { getSetting } from './config.js';
import { sendText } from './outbox.js';
import { nowDate } from './text.js';

export async function addMutualFriend(userAId, userBId, sourceChatId = null) {
  if (Number(userAId) === Number(userBId)) return { ok: false, reason: 'SELF' };
  const growth = await getSetting('growth');
  const maxFriends = Math.max(5, Number(growth?.maxFriends ?? 50));
  const countA = await db.$count(friends, eq(friends.userId, Number(userAId)));
  if (countA >= maxFriends) return { ok: false, reason: 'LIMIT_REACHED' };

  await db.insert(friends).values([
    { userId: Number(userAId), friendId: Number(userBId), sourceChatId },
    { userId: Number(userBId), friendId: Number(userAId), sourceChatId },
  ]).onConflictDoNothing().run();

  return { ok: true };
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
  if (created) {
    const likedUser = await db.select().from(users).where(eq(users.id, Number(likedId))).get();
    if (likedUser && !likedUser.botBlocked) {
      await sendText(likedUser.tgId, likedUser.language === 'en'
        ? `❤️ Someone liked your profile! Total likes: ${total}`
        : likedUser.language === 'ru'
          ? `❤️ Кто-то лайкнул ваш профиль! Всего лайков: ${total}`
          : `❤️ یکی پروفایلت رو لایک کرد! مجموع لایک‌ها: ${total}`);
    }
  }
  return { ok: true, liked: true, total };
}

export async function countLikesReceived(userId) {
  return await db.$count(profileLikes, eq(profileLikes.likedId, Number(userId)));
}
