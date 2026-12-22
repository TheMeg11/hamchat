// Matchmaking queue & pairing engine (atomic DB updates first, network sends AFTER).
import { db } from 'sdk';
import { eq, and, or, asc, gt, sql } from 'sdk/db';
import { queueEntries, chats, users, blocks, recentPairs, profileLikes } from '../schema.js';
import { getSetting } from './config.js';
import { ageGroupFor } from './dates.js';
import { debitCoins, creditCoins } from './economy.js';
import { tr, genderLabel } from './i18n.js';
import { chatReplyKeyboard, matchCardKeyboard } from './keyboards.js';
import { sendText } from './outbox.js';
import { escapeHtml } from './text.js';
import { nowDate, addSeconds } from './text.js';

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

export async function isInQueue(userId) {
  const row = await db.select().from(queueEntries)
    .where(eq(queueEntries.userId, Number(userId))).get();
  return row ?? null;
}

export async function enqueueSearch(user, genderFilter = 'everyone') {
  const matching = await getSetting('matching');
  if (matching?.enabled === false) return { ok: false, reason: 'MATCHING_DISABLED' };

  const active = await getActiveChat(user.id);
  if (active) return { ok: false, reason: 'ALREADY_IN_CHAT', chat: active };

  const already = await isInQueue(user.id);
  if (already) return { ok: true, alreadyQueued: true, entry: already };

  const count = await db.$count(queueEntries);
  if (count >= Number(matching?.maxQueueSize ?? 1000)) {
    return { ok: false, reason: 'QUEUE_FULL' };
  }

  const filter = genderFilter === 'male' || genderFilter === 'female' ? genderFilter : 'everyone';
  if (filter !== 'everyone') {
    const econ = await getSetting('economy');
    const cost = Math.max(0, Number(econ?.genderFilterMatchCost ?? 5));
    const app = await getSetting('app');
    if (app?.enableGenderFilter === false) return { ok: false, reason: 'FILTER_DISABLED' };
    if (cost > 0 && user.coinBalance < cost) {
      return { ok: false, reason: 'INSUFFICIENT_COINS', required: cost };
    }
  }

  const [entry] = await db.insert(queueEntries).values({
    userId: user.id,
    ageGroup: ageGroupFor(user.age),
    gender: user.gender || 'male',
    genderFilter: filter,
  }).onConflictDoNothing({ target: queueEntries.userId }).returning();

  return { ok: true, entry };
}

export async function dequeueSearch(userId) {
  const deleted = await db.delete(queueEntries)
    .where(eq(queueEntries.userId, Number(userId)))
    .returning();
  return deleted.length > 0;
}

export function formatPartnerCard(viewerLang, partner, { isFriendRoom = false } = {}) {
  const title = isFriendRoom
    ? (viewerLang === 'en' ? '🎮 Private game room opened!' : viewerLang === 'ru' ? '🎮 Открыта игровая комната!' : '🎮 اتاق بازی خصوصی باز شد!')
    : (viewerLang === 'en' ? '🎭 Partner found!' : viewerLang === 'ru' ? '🎭 Собеседник найден!' : '🎭 همچت پیدا شد!');
  const bioLine = partner.bio ? `\n📝 ${escapeHtml(partner.bio)}` : '';
  const cityLine = partner.city ? `\n📍 ${escapeHtml(partner.city)}` : '';
  return (
    `<b>${title}</b>\n\n` +
    `👤 ${escapeHtml(partner.displayName)}\n` +
    `🎂 ${partner.age} | ${genderLabel(partner.gender, viewerLang)}` +
    cityLine +
    bioLine
  );
}

async function chargeGenderFilterIfNeeded(userId, filter, chatId) {
  if (filter === 'everyone') return { ok: true, charged: 0 };
  const econ = await getSetting('economy');
  const cost = Math.max(0, Number(econ?.genderFilterMatchCost ?? 5));
  if (cost <= 0) return { ok: true, charged: 0 };
  return await debitCoins(userId, cost, 'gender_filter_cost', {
    reference: `gfilter:${chatId}:${userId}`,
    note: `filter=${filter}`,
  });
}

// Run one matching pass. Commits all DB changes first, sends cards AFTER.
export async function runMatchCycle({ maxPairs = 6 } = {}) {
  const matching = await getSetting('matching');
  if (matching?.enabled === false) return { matched: 0 };
  const ageSep = Boolean(matching?.ageGroupSeparation);
  const cooldownMin = Math.max(0, Number(matching?.repeatMatchCooldownMin ?? 30));
  const cooldownCutoff = addSeconds(nowDate(), -cooldownMin * 60);

  const entries = await db.select().from(queueEntries)
    .orderBy(asc(queueEntries.createdAt))
    .limit(60)
    .all();
  if (entries.length < 2) return { matched: 0 };

  const used = new Set();
  const createdPairs = [];

  for (let i = 0; i < entries.length && createdPairs.length < maxPairs; i++) {
    const a = entries[i];
    if (used.has(a.userId)) continue;
    for (let j = i + 1; j < entries.length; j++) {
      const b = entries[j];
      if (used.has(b.userId)) continue;
      if (ageSep && a.ageGroup !== b.ageGroup) continue;
      if (a.genderFilter !== 'everyone' && a.genderFilter !== b.gender) continue;
      if (b.genderFilter !== 'everyone' && b.genderFilter !== a.gender) continue;
      if (await isBlockedPair(a.userId, b.userId)) continue;

      if (cooldownMin > 0) {
        const lo = Math.min(a.userId, b.userId);
        const hi = Math.max(a.userId, b.userId);
        const recent = await db.select().from(recentPairs)
          .where(and(
            eq(recentPairs.userAId, lo),
            eq(recentPairs.userBId, hi),
            gt(recentPairs.endedAt, cooldownCutoff),
          )).get();
        if (recent) continue;
      }

      // Atomically remove both from queue so concurrent runs cannot double-match
      const delA = await db.delete(queueEntries).where(eq(queueEntries.userId, a.userId)).returning();
      if (!delA.length) {
        used.add(a.userId);
        break;
      }
      const delB = await db.delete(queueEntries).where(eq(queueEntries.userId, b.userId)).returning();
      if (!delB.length) {
        // Restore A back to queue
        await db.insert(queueEntries).values({
          userId: a.userId,
          ageGroup: a.ageGroup,
          gender: a.gender,
          genderFilter: a.genderFilter,
          createdAt: a.createdAt,
        }).onConflictDoNothing({ target: queueEntries.userId }).run();
        continue;
      }

      const [chat] = await db.insert(chats).values({
        kind: 'anon',
        userAId: a.userId,
        userBId: b.userId,
        status: 'active',
        startedAt: nowDate(),
        lastMessageAt: nowDate(),
      }).returning();

      // Charge gender filter fees (refund cleanly if user went dry)
      const feeA = await chargeGenderFilterIfNeeded(a.userId, a.genderFilter, chat.id);
      const feeB = await chargeGenderFilterIfNeeded(b.userId, b.genderFilter, chat.id);
      if (!feeA.ok || !feeB.ok) {
        if (feeA.charged > 0) await creditCoins(a.userId, feeA.charged, 'gender_filter_refund', { reference: `gfref:${chat.id}:${a.userId}` });
        if (feeB.charged > 0) await creditCoins(b.userId, feeB.charged, 'gender_filter_refund', { reference: `gfref:${chat.id}:${b.userId}` });
        await db.delete(chats).where(eq(chats.id, chat.id)).run();
        used.add(a.userId);
        used.add(b.userId);
        break;
      }

      // Preserve adm_* input steps (v2.20 fix: matching never wipes admin steps!)
      for (const uid of [a.userId, b.userId]) {
        const u = await db.select({ state: users.state }).from(users).where(eq(users.id, uid)).get();
        const step = u?.state?.step ?? '';
        if (step && !String(step).startsWith('adm_')) {
          await db.update(users).set({ state: null }).where(eq(users.id, uid)).run();
        }
        await db.update(users)
          .set({ totalChats: sql`${users.totalChats} + 1` })
          .where(eq(users.id, uid))
          .run();
      }

      used.add(a.userId);
      used.add(b.userId);
      createdPairs.push({ chat, aId: a.userId, bId: b.userId });
      break;
    }
  }

  // Send match cards AFTER DB state is committed
  for (const { chat, aId, bId } of createdPairs) {
    const [uA, uB] = await Promise.all([
      db.select().from(users).where(eq(users.id, aId)).get(),
      db.select().from(users).where(eq(users.id, bId)).get(),
    ]);
    if (!uA || !uB) continue;

    const [likeA, likeB] = await Promise.all([
      db.select({ id: profileLikes.id }).from(profileLikes)
        .where(and(eq(profileLikes.likerId, uA.id), eq(profileLikes.likedId, uB.id))).get(),
      db.select({ id: profileLikes.id }).from(profileLikes)
        .where(and(eq(profileLikes.likerId, uB.id), eq(profileLikes.likedId, uA.id))).get(),
    ]);

    const resA = await sendText(uA.tgId, formatPartnerCard(uA.language, uB), {
      parse_mode: 'HTML',
      reply_markup: matchCardKeyboard(uA.language, chat.id, { liked: Boolean(likeA) }),
    });
    await sendText(uA.tgId, tr(uA.language, 'chat_started_hint') || '💬 پیامت رو بنویس!', {
      reply_markup: chatReplyKeyboard(uA.language),
    });

    const resB = await sendText(uB.tgId, formatPartnerCard(uB.language, uA), {
      parse_mode: 'HTML',
      reply_markup: matchCardKeyboard(uB.language, chat.id, { liked: Boolean(likeB) }),
    });
    await sendText(uB.tgId, tr(uB.language, 'chat_started_hint') || '💬 پیامت رو بنویس!', {
      reply_markup: chatReplyKeyboard(uB.language),
    });

    await db.update(chats)
      .set({
        cardMsgA: resA?.message?.message_id ?? null,
        cardMsgB: resB?.message?.message_id ?? null,
      })
      .where(eq(chats.id, chat.id))
      .run();
  }

  return { matched: createdPairs.length };
}

export async function enforceSearchTimeouts() {
  const matching = await getSetting('matching');
  const maxSec = Math.max(60, Number(matching?.searchTimeoutSec ?? 300));
  const cutoff = addSeconds(nowDate(), -maxSec);

  const expired = await db.select().from(queueEntries)
    .where(sql`${queueEntries.createdAt} < ${Math.floor(cutoff.getTime() / 1000)}`)
    .limit(10)
    .all();

  for (const row of expired) {
    const del = await db.delete(queueEntries).where(eq(queueEntries.id, row.id)).returning();
    if (!del.length) continue;
    const u = await db.select().from(users).where(eq(users.id, row.userId)).get();
    if (u && !u.botBlocked) {
      await sendText(u.tgId, u.language === 'en'
        ? '⌛ Search timed out. Tap Search to try again!'
        : u.language === 'ru'
          ? '⌛ Время поиска истекло. Нажмите Поиск ещё раз!'
          : '⌛ زمان جستجو به پایان رسید. هر وقت خواستی دوباره امتحان کن!');
    }
  }
  return expired.length;
}
