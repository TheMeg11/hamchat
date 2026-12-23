// Consent-based reconnect request (1 per ended chat, 24h expiry).
import { db } from 'sdk';
import { eq, and } from 'sdk/db';
import { reconnectRequests, chats, users } from '../schema.js';
import { getSetting } from './config.js';
import { debitCoins, creditCoins } from './economy.js';
import { isBlockedPair, formatPartnerCard, getActiveChat, createChatAtomic } from './matching.js';
import { sendText } from './outbox.js';
import { liveTime, tr } from './i18n.js';
import { inline, btn, chatReplyKeyboard, matchCardKeyboard } from './keyboards.js';
import { addSeconds, nowDate } from './text.js';

export async function reconnectCoinCost() {
  const mono = await getSetting('monetization');
  if (mono?.reconnectCoins !== null && mono?.reconnectCoins !== undefined) return Math.max(0, Number(mono.reconnectCoins));
  const store = await getSetting('store');
  const toman = Math.max(0, Number(mono?.reconnectToman ?? 1000));
  const tomanPerCoin = Math.max(1, Number(store?.tomanPerCoin ?? 200));
  return Math.max(1, Math.ceil(toman / tomanPerCoin));
}

export async function requestReconnect(requester, chatId) {
  const chat = await db.select().from(chats).where(eq(chats.id, Number(chatId))).get();
  if (!chat || chat.status !== 'ended' || chat.kind !== 'anon') {
    return { ok: false, reason: 'CHAT_NOT_ELIGIBLE' };
  }
  if (chat.userAId !== requester.id && chat.userBId !== requester.id) {
    return { ok: false, reason: 'NOT_PARTICIPANT' };
  }
  const targetId = chat.userAId === requester.id ? chat.userBId : chat.userAId;
  if (await isBlockedPair(requester.id, targetId)) {
    return { ok: false, reason: 'BLOCKED' };
  }
  const existing = await db.select().from(reconnectRequests)
    .where(eq(reconnectRequests.chatId, chat.id)).get();
  if (existing) {
    return { ok: false, reason: 'ALREADY_REQUESTED' };
  }
  const target = await db.select().from(users).where(eq(users.id, targetId)).get();
  if (!target || target.status !== 'active' || target.botBlocked) {
    return { ok: false, reason: 'TARGET_UNAVAILABLE' };
  }

  const cost = await reconnectCoinCost();
  const ref = `recon:${chat.id}:${requester.id}`;
  const debit = await debitCoins(requester.id, cost, 'reconnect_cost', { reference: ref });
  if (!debit.ok) {
    return { ok: false, reason: 'INSUFFICIENT_COINS', required: cost };
  }

  const [req] = await db.insert(reconnectRequests).values({
    chatId: chat.id,
    requesterId: requester.id,
    targetId: target.id,
    status: 'pending',
    costCoins: debit.charged,
    expiresAt: addSeconds(nowDate(), 24 * 3600),
  }).onConflictDoNothing({ target: reconnectRequests.chatId }).returning();

  if (!req) {
    if (debit.charged > 0) {
      await creditCoins(requester.id, debit.charged, 'reconnect_refund', { reference: `ref:${ref}` });
    }
    return { ok: false, reason: 'ALREADY_REQUESTED' };
  }

  await sendText(target.tgId, tr(target.language, 'reconnect_ask', { until: liveTime(target.language, req.expiresAt) }), {
    parse_mode: 'HTML',
    reply_markup: inline([[
      btn(tr(target.language, 'btn_accept'), `recon:accept:${req.id}`),
      btn(tr(target.language, 'btn_decline'), `recon:decline:${req.id}`),
    ]]),
  });
  return { ok: true, request: req, charged: debit.charged };
}

// Closes an unanswered request and gives the coins back. The reference makes the
// refund idempotent, whoever notices the expiry first.
export async function expireReconnect(req) {
  const [claimed] = await db.update(reconnectRequests).set({ status: 'expired' })
    .where(and(eq(reconnectRequests.id, req.id), eq(reconnectRequests.status, 'pending'))).returning();
  if (!claimed) return false;
  if (req.costCoins > 0) {
    await creditCoins(req.requesterId, req.costCoins, 'reconnect_refund', { reference: `reconexp:${req.id}` });
    const requester = await db.select().from(users).where(eq(users.id, req.requesterId)).get();
    if (requester && !requester.botBlocked) {
      await sendText(requester.tgId, tr(requester.language, 'reconnect_expired', { coins: req.costCoins })).catch(() => {});
    }
  }
  return true;
}

export async function respondReconnect(targetUser, reqId, accept) {
  const req = await db.select().from(reconnectRequests).where(eq(reconnectRequests.id, Number(reqId))).get();
  if (!req || req.targetId !== targetUser.id || req.status !== 'pending') {
    return { ok: false, reason: 'NOT_PENDING' };
  }
  if (req.expiresAt && req.expiresAt.getTime() < Date.now()) {
    await expireReconnect(req);
    return { ok: false, reason: 'EXPIRED' };
  }

  if (accept) {
    const [busyA, busyB] = await Promise.all([
      getActiveChat(req.requesterId),
      getActiveChat(req.targetId),
    ]);
    if (busyA || busyB) return { ok: false, reason: 'USER_IN_CHAT' };
  }

  const nextStatus = accept ? 'accepted' : 'declined';
  const claimed = await db.update(reconnectRequests)
    .set({ status: nextStatus })
    .where(and(eq(reconnectRequests.id, req.id), eq(reconnectRequests.status, 'pending')))
    .returning();
  if (!claimed.length) return { ok: false, reason: 'NOT_PENDING' };

  const requester = await db.select().from(users).where(eq(users.id, req.requesterId)).get();
  if (!accept) {
    if (req.costCoins > 0) {
      await creditCoins(req.requesterId, req.costCoins, 'reconnect_refund', { reference: `recondec:${req.id}` });
    }
    if (requester && !requester.botBlocked) {
      await sendText(requester.tgId, tr(requester.language, 'reconnect_declined'));
    }
    return { ok: true, accepted: false };
  }

  const created = await createChatAtomic(req.requesterId, req.targetId, { kind: 'anon' });
  if (!created.ok) {
    // The coins go back below, so the request must not stay open for free.
    await db.update(reconnectRequests).set({ status: 'expired' }).where(eq(reconnectRequests.id, req.id)).run();
    if (req.costCoins > 0) {
      await creditCoins(req.requesterId, req.costCoins, 'reconnect_refund', { reference: `reconfail:${req.id}` });
    }
    return { ok: false, reason: created.reason };
  }
  const newChat = created.chat;

  if (requester && !requester.botBlocked) {
    await sendText(requester.tgId, await formatPartnerCard(requester.language, targetUser), {
      parse_mode: 'HTML',
      reply_markup: matchCardKeyboard(requester.language, newChat.id),
    });
    await sendText(requester.tgId, tr(requester.language, 'chat_instructions'), {
      reply_markup: chatReplyKeyboard(requester.language),
    });
  }
  await sendText(targetUser.tgId, await formatPartnerCard(targetUser.language, requester ?? targetUser), {
    parse_mode: 'HTML',
    reply_markup: matchCardKeyboard(targetUser.language, newChat.id),
  });
  await sendText(targetUser.tgId, tr(targetUser.language, 'chat_instructions'), {
    reply_markup: chatReplyKeyboard(targetUser.language),
  });
  return { ok: true, accepted: true, chat: newChat };
}
