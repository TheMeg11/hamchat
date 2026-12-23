// Games hub: one-time invite links (/start g<16 hex>, 24h) and private friend rooms.
// Friend rooms are FREE (no message cost), never feed matching history or referral rewards.
import { db } from 'sdk';
import { eq, and } from 'sdk/db';
import { gameInvites, users } from '../schema.js';
import { isBlockedPair, formatPartnerCard, getActiveChat, createChatAtomic } from './matching.js';
import { sendText } from './outbox.js';
import { tr } from './i18n.js';
import { chatReplyKeyboard, matchCardKeyboard } from './keyboards.js';
import { startTttGame, startCompatGame, startWyrGame, sendPromptGame } from './socialGames.js';
import { addSeconds, newToken, nowDate } from './text.js';

export const HUB_GAMES = [
  { key: 'compat', fa: '💞 تست تفاهم', en: '💞 Compatibility test', ru: '💞 Тест совместимости' },
  { key: 'ttt', fa: '❌⭕ دوز', en: '❌⭕ Tic-tac-toe', ru: '❌⭕ Крестики-нолики' },
  { key: 'coop', fa: '🤝 چالش همکاری', en: '🤝 Co-op challenge', ru: '🤝 Кооп-челлендж' },
  { key: 'wyr', fa: '🤔 این یا اون؟', en: '🤔 This or that?', ru: '🤔 То или это?' },
  { key: 'truthdare', fa: '🎯 جرأت یا حقیقت', en: '🎯 Truth or dare', ru: '🎯 Правда или действие' },
  { key: 'icebreaker', fa: '💡 سوال یخ‌شکن', en: '💡 Icebreaker', ru: '💡 Ледокол' },
];

export async function createGameInvite(creatorId, gameKind, { targetId = null } = {}) {
  const token = 'g' + newToken(8);
  const [inv] = await db.insert(gameInvites).values({
    token,
    creatorId: Number(creatorId),
    targetId: targetId ? Number(targetId) : null,
    gameKind,
    status: 'open',
    expiresAt: addSeconds(nowDate(), 24 * 3600),
  }).returning();
  return inv;
}

export async function acceptGameInvite(joiner, token) {
  const inv = await db.select().from(gameInvites).where(eq(gameInvites.token, String(token))).get();
  if (!inv || inv.status !== 'open') return { ok: false, reason: 'INVITE_INVALID' };
  if (inv.expiresAt && inv.expiresAt.getTime() < Date.now()) {
    await db.update(gameInvites).set({ status: 'expired' }).where(eq(gameInvites.id, inv.id)).run();
    return { ok: false, reason: 'INVITE_EXPIRED' };
  }
  if (inv.creatorId === joiner.id) return { ok: false, reason: 'SELF_INVITE' };
  if (inv.targetId && inv.targetId !== joiner.id) return { ok: false, reason: 'WRONG_USER' };
  if (await isBlockedPair(inv.creatorId, joiner.id)) return { ok: false, reason: 'BLOCKED' };

  const [busyA, busyB] = await Promise.all([
    getActiveChat(inv.creatorId),
    getActiveChat(joiner.id),
  ]);
  if (busyA || busyB) return { ok: false, reason: 'ALREADY_IN_CHAT' };

  const claimed = await db.update(gameInvites)
    .set({ status: 'accepted' })
    .where(and(eq(gameInvites.id, inv.id), eq(gameInvites.status, 'open')))
    .returning();
  if (!claimed.length) return { ok: false, reason: 'INVITE_INVALID' };

  const created = await createChatAtomic(inv.creatorId, joiner.id, {
    kind: 'friend', meta: { gameKind: inv.gameKind },
  });
  if (!created.ok) {
    await db.update(gameInvites).set({ status: 'open' }).where(eq(gameInvites.id, inv.id)).run();
    return { ok: false, reason: created.reason };
  }
  const chat = created.chat;

  await db.update(gameInvites).set({ chatId: chat.id }).where(eq(gameInvites.id, inv.id)).run();

  const creator = await db.select().from(users).where(eq(users.id, inv.creatorId)).get();
  if (creator && !creator.botBlocked) {
    await sendText(creator.tgId, await formatPartnerCard(creator.language, joiner, { isFriendRoom: true }), {
      parse_mode: 'HTML',
      reply_markup: matchCardKeyboard(creator.language, chat.id, { isFriendRoom: true }),
    });
    await sendText(creator.tgId, tr(creator.language, 'room_opened'), {
      reply_markup: chatReplyKeyboard(creator.language, { isFriendRoom: true }),
    });
  }
  await sendText(joiner.tgId, await formatPartnerCard(joiner.language, creator ?? joiner, { isFriendRoom: true }), {
    parse_mode: 'HTML',
    reply_markup: matchCardKeyboard(joiner.language, chat.id, { isFriendRoom: true }),
  });
  await sendText(joiner.tgId, tr(joiner.language, 'room_opened'), {
    reply_markup: chatReplyKeyboard(joiner.language, { isFriendRoom: true }),
  });

  if (inv.gameKind === 'ttt') {
    await startTttGame(chat, inv.creatorId, joiner.id);
  } else if (inv.gameKind === 'compat') {
    await startCompatGame(chat, inv.creatorId, joiner.id);
  } else if (inv.gameKind === 'wyr') {
    await startWyrGame(chat, inv.creatorId, joiner.id);
  } else {
    await sendPromptGame(chat, inv.gameKind);
  }

  return { ok: true, chat, invite: inv };
}
