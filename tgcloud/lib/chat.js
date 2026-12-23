// Active chat message relay (text + all Telegram media), reply mapping,
// moderation/escalation bans, live balance indicator, and chat termination.
import { db } from 'sdk';
import { eq, and, or, sql } from 'sdk/db';
import {
  socialGames,
  chats,
  chatParticipants,
  chatMessages,
  users,
  recentPairs,
  violationLogs,
  memberProfiles,
} from '../schema.js';
import { addPoints, checkMessage } from './abuse.js';
import { allowAction } from './rateGate.js';
import { getSetting, getMediaRules, getModerationDictionary } from './config.js';
import { debitCoins, creditCoins, getMessageCost } from './economy.js';
import { moderateText, sanitizeSnippet } from './moderation.js';
import { getActiveChat, partnerIdOf } from './matching.js';
import { callApiSafe, sendText, sendMedia, editText } from './outbox.js';
import { homeReplyKeyboard, btn, inline } from './keyboards.js';
import { reasonMessage, tr } from './i18n.js';
import { maybeAwardFirstChatReferral } from './users.js';
import { addSeconds, nowDate, formatInt } from './text.js';

export function extractMedia(msg) {
  if (msg.photo?.length) return { msgType: 'photo', fileId: msg.photo[msg.photo.length - 1].file_id, fileSize: msg.photo[msg.photo.length - 1].file_size ?? 0 };
  if (msg.video) return { msgType: 'video', fileId: msg.video.file_id, fileSize: msg.video.file_size ?? 0 };
  if (msg.voice) return { msgType: 'voice', fileId: msg.voice.file_id, fileSize: msg.voice.file_size ?? 0 };
  if (msg.audio) return { msgType: 'audio', fileId: msg.audio.file_id, fileSize: msg.audio.file_size ?? 0 };
  if (msg.animation) return { msgType: 'animation', fileId: msg.animation.file_id, fileSize: msg.animation.file_size ?? 0 };
  if (msg.document) return { msgType: 'document', fileId: msg.document.file_id, fileSize: msg.document.file_size ?? 0 };
  if (msg.sticker) return { msgType: 'sticker', fileId: msg.sticker.file_id, fileSize: msg.sticker.file_size ?? 0 };
  if (msg.video_note) return { msgType: 'video_note', fileId: msg.video_note.file_id, fileSize: msg.video_note.file_size ?? 0 };
  if (msg.location) return { msgType: 'location', fileId: null, location: msg.location, fileSize: 0 };
  if (msg.contact) return { msgType: 'contact', fileId: null, contact: msg.contact, fileSize: 0 };
  return { msgType: 'text', fileId: null, fileSize: 0 };
}

async function applyViolation(user, chatId, reason, matched, snippet) {
  const isProfanity = reason === 'profanity';
  const [updated] = await db.update(users)
    .set(isProfanity
      ? { profanityCount: sql`${users.profanityCount} + 1` }
      : { contactViolationCount: sql`${users.contactViolationCount} + 1` })
    .where(eq(users.id, user.id))
    .returning({ profanityCount: users.profanityCount, contactViolationCount: users.contactViolationCount });

  await db.insert(violationLogs).values({
    userId: user.id,
    chatId: chatId ?? null,
    kind: reason,
    matched,
    snippet: sanitizeSnippet(snippet, 60),
    action: 'block_and_warn',
  }).run();
  // Swearing has its own steps below; contact details count as advertising.
  if (!isProfanity) await addPoints(user, 'contact');

  if (isProfanity && updated) {
    const modCfg = await getSetting('moderation');
    const ladder = Array.isArray(modCfg?.profanityEscalationHours) ? modCfg.profanityEscalationHours : [24, 168, 720, 0];
    const count = updated.profanityCount;
    // Imported here because sanctions.js itself needs endChat from this file.
    const { applyBan, sanctionBlock } = await import('./sanctions.js');
    if (count >= 3 && !(await sanctionBlock(user, null))) {
      const idx = Math.min(ladder.length - 1, count - 3);
      const hours = Number(ladder[idx] ?? 24);
      return { reason: 'auto_profanity', ...await applyBan(user, { hours, reason: 'auto_profanity' }) };
    }
  }
  return null;
}

async function updateLiveBalanceRow(chat, user) {
  const isA = chat.userAId === user.id;
  const balanceText = user.language === 'en'
    ? `💰 Your balance: ${formatInt(user.coinBalance)} coins`
    : user.language === 'ru'
      ? `💰 Ваш баланс: ${formatInt(user.coinBalance)} монет`
      : `💰 موجودی تو: ${formatInt(user.coinBalance)} سکه`;
  const prevMsgId = isA ? chat.liveBalMsgA : chat.liveBalMsgB;
  const prevText = isA ? chat.liveBalTextA : chat.liveBalTextB;
  if (prevMsgId && prevText === balanceText) return;

  if (prevMsgId) {
    const edited = await editText(user.tgId, prevMsgId, balanceText).catch(() => null);
    if (edited) {
      await db.update(chats)
        .set(isA ? { liveBalTextA: balanceText } : { liveBalTextB: balanceText })
        .where(eq(chats.id, chat.id))
        .run();
      return;
    }
  }
  const sent = await sendText(user.tgId, balanceText).catch(() => null);
  const newMsgId = sent?.message?.message_id ?? null;
  if (newMsgId) {
    await db.update(chats)
      .set(isA
        ? { liveBalMsgA: newMsgId, liveBalTextA: balanceText }
        : { liveBalMsgB: newMsgId, liveBalTextB: balanceText })
      .where(eq(chats.id, chat.id))
      .run();
  }
}

export async function relayChatMessage(sender, msg) {
  const chat = await getActiveChat(sender.id);
  if (!chat) return { ok: false, reason: 'NO_ACTIVE_CHAT' };

  const partnerId = partnerIdOf(chat, sender.id);
  const partner = await db.select().from(users).where(eq(users.id, partnerId)).get();
  if (!partner || partner.status !== 'active' || partner.botBlocked) {
    await endChat(chat.id, sender.id, 'partner_unavailable');
    return { ok: false, reason: 'PARTNER_UNAVAILABLE' };
  }

  const media = extractMedia(msg);
  const textContent = msg.text ?? msg.caption ?? '';

  // Admin media-type switches
  const mediaRules = await getMediaRules();
  const rule = mediaRules[media.msgType];
  if (rule && !rule.enabled) {
    await sendText(sender.tgId, reasonMessage(sender.language, 'MEDIA_DISABLED'));
    return { ok: false, reason: 'MEDIA_DISABLED' };
  }
  if (media.fileSize && rule && media.fileSize > rule.maxBytes) {
    await sendText(sender.tgId, tr(sender.language, 'msg_rejected_media_big'));
    return { ok: false, reason: 'MEDIA_TOO_BIG' };
  }

  const appCfg = await getSetting('app');
  const maxLen = Math.max(100, Number(appCfg?.maxMessageLength ?? 4000));
  if (textContent.length > maxLen) {
    await sendText(sender.tgId, tr(sender.language, 'msg_too_long', { max: maxLen }));
    return { ok: false, reason: 'TOO_LONG' };
  }

  // Before the word filter and before any charge.
  const spam = await checkMessage(sender, textContent);
  if (spam) {
    if (await allowAction('spamnote', sender.id, 1, 5)) await sendText(sender.tgId, reasonMessage(sender.language, spam));
    return { ok: false, reason: spam };
  }

  // Profanity & contact moderation
  if (textContent) {
    const modCfg = await getSetting('moderation');
    const dict = await getModerationDictionary();
    const res = moderateText(textContent, modCfg, dict.words, dict.allow);
    if (!res.ok) {
      await db.insert(chatMessages).values({
        chatId: chat.id,
        senderId: sender.id,
        recipientId: partner.id,
        msgType: media.msgType,
        textContent: sanitizeSnippet(textContent, 500),
        mediaFileId: media.fileId,
        srcMsgId: msg.message_id ?? 0,
        filtered: true,
        filterReason: res.reason,
        createdAt: nowDate(),
      }).run();
      const ban = await applyViolation(sender, chat.id, res.reason, res.matched, textContent);
      if (ban) {
        const { bannedText } = await import('./reportFlow.js');
        await sendText(sender.tgId, bannedText(sender, ban), { parse_mode: 'HTML' });
      } else {
        await sendText(sender.tgId, reasonMessage(sender.language, res.reason));
      }
      return { ok: false, reason: res.reason };
    }
  }

  // Polls, dice and the like cannot be passed on.
  if (media.msgType === 'text' && !textContent) {
    await sendText(sender.tgId, reasonMessage(sender.language, 'MEDIA_DISABLED'));
    return { ok: false, reason: 'MEDIA_DISABLED' };
  }

  // Economy: friend rooms are FREE; message pass holders are FREE; owners ARE charged (v2.22!)
  let charged = 0;
  let chargeRef = null;
  if (chat.kind !== 'friend') {
    const prof = await db.select({ messagePassUntil: memberProfiles.messagePassUntil })
      .from(memberProfiles).where(eq(memberProfiles.userId, sender.id)).get();
    const hasPass = Boolean(prof?.messagePassUntil && prof.messagePassUntil.getTime() > Date.now());
    if (!hasPass) {
      const cost = await getMessageCost();
      if (cost > 0) {
        chargeRef = `msg:${chat.id}:${msg.message_id ?? Date.now()}:${sender.id}`;
        const debit = await debitCoins(sender.id, cost, 'message_cost', {
          reference: chargeRef,
          applyFeePolicy: false, // v2.22: message_cost is NEVER waived for superadmin!
        });
        if (!debit.ok) {
          await sendText(sender.tgId, tr(sender.language, 'low_coins_chat'), {
            reply_markup: inline([[btn(tr(sender.language, 'btn_get_coins'), 'wallet')]]),
          });
          return { ok: false, reason: 'INSUFFICIENT_COINS' };
        }
        charged = debit.charged;
        sender.coinBalance = debit.balance;
      }
    }
  }

  // Reply-to message mapping (keep Telegram replies linked!)
  let replyParameters;
  if (msg.reply_to_message?.message_id) {
    const targetSrcId = Number(msg.reply_to_message.message_id);
    const linked = await db.select().from(chatMessages)
      .where(and(
        eq(chatMessages.chatId, chat.id),
        or(eq(chatMessages.dstMsgId, targetSrcId), eq(chatMessages.srcMsgId, targetSrcId)),
      )).get();
    if (linked) {
      const targetMsgId = linked.senderId === sender.id ? linked.dstMsgId : linked.srcMsgId;
      if (targetMsgId) {
        replyParameters = { message_id: targetMsgId, allow_sending_without_reply: true };
      }
    }
  }

  let delivered;
  try {
    if (media.msgType === 'text') {
      delivered = await sendText(partner.tgId, textContent, { reply_parameters: replyParameters });
    } else if (media.msgType === 'location') {
      delivered = await callApiSafe('sendLocation', {
        chat_id: partner.tgId,
        latitude: media.location.latitude,
        longitude: media.location.longitude,
        ...(replyParameters ? { reply_parameters: replyParameters } : {}),
      }, { chatId: partner.tgId });
    } else if (media.msgType === 'contact') {
      delivered = await callApiSafe('sendContact', {
        chat_id: partner.tgId,
        phone_number: media.contact.phone_number,
        first_name: media.contact.first_name,
        ...(replyParameters ? { reply_parameters: replyParameters } : {}),
      }, { chatId: partner.tgId });
    } else {
      delivered = await sendMedia(partner.tgId, media.msgType, media.fileId, {
        caption: textContent || undefined,
        reply_parameters: replyParameters,
      });
    }
  } catch (e) {
    if (charged > 0 && chargeRef) {
      await creditCoins(sender.id, charged, 'message_refund', { reference: `refund:${chargeRef}` });
    }
    throw e;
  }

  if (delivered?.blocked) {
    if (charged > 0 && chargeRef) {
      await creditCoins(sender.id, charged, 'message_refund', { reference: `refund:${chargeRef}` });
    }
    await endChat(chat.id, sender.id, 'partner_blocked_bot');
    return { ok: false, reason: 'PARTNER_BLOCKED' };
  }

  const dstMsgId = delivered?.message?.message_id ?? null;
  await db.insert(chatMessages).values({
    chatId: chat.id,
    senderId: sender.id,
    recipientId: partner.id,
    msgType: media.msgType,
    textContent: textContent || null,
    mediaFileId: media.fileId,
    srcMsgId: msg.message_id ?? 0,
    dstMsgId,
    createdAt: nowDate(),
  }).run();

  await db.update(chats)
    .set({
      lastMessageAt: nowDate(),
      messageCount: sql`${chats.messageCount} + 1`,
    })
    .where(eq(chats.id, chat.id))
    .run();

  await db.update(users)
    .set({ totalMessages: sql`${users.totalMessages} + 1` })
    .where(eq(users.id, sender.id))
    .run();

  if (charged > 0) {
    await updateLiveBalanceRow(chat, sender).catch(() => {});
  }

  return { ok: true, charged, dstMsgId, queued: Boolean(delivered?.queued) };
}

export async function endChat(chatId, actorUserId = null, reason = 'ended') {
  const endedAt = nowDate();
  const claimed = await db.update(chats)
    .set({
      status: 'ended',
      endedAt,
      endedById: actorUserId ? Number(actorUserId) : null,
      endReason: reason,
    })
    .where(and(eq(chats.id, Number(chatId)), eq(chats.status, 'active')))
    .returning();
  if (!claimed.length) {
    // A previous invocation may have ended the chat row and crashed before its
    // participation rows were closed. Finish that cleanup without sending
    // duplicate end notifications or awarding a second first-chat reward.
    const existing = await db.select({ id: chats.id, endedAt: chats.endedAt }).from(chats)
      .where(eq(chats.id, Number(chatId))).get();
    if (existing) {
      await db.update(chatParticipants).set({ status: 'ended', endedAt: existing.endedAt ?? endedAt })
        .where(and(eq(chatParticipants.chatId, existing.id), eq(chatParticipants.status, 'active'))).run();
    }
    return null;
  }
  const chat = claimed[0];
  await db.update(chatParticipants).set({ status: 'ended', endedAt: chat.endedAt ?? endedAt })
    .where(and(eq(chatParticipants.chatId, chat.id), eq(chatParticipants.status, 'active'))).run();
  // Otherwise a late move would still reach somebody who left or blocked.
  await db.update(socialGames).set({ status: 'cancelled', updatedAt: endedAt })
    .where(and(eq(socialGames.chatId, chat.id), eq(socialGames.status, 'active'))).run();

  // Record recent pair for anti-repeat cooldown (only anonymous chats)
  if (chat.kind === 'anon') {
    const lo = Math.min(chat.userAId, chat.userBId);
    const hi = Math.max(chat.userAId, chat.userBId);
    await db.insert(recentPairs)
      .values({ userAId: lo, userBId: hi, endedAt: nowDate() })
      .onConflictDoUpdate({
        target: [recentPairs.userAId, recentPairs.userBId],
        set: { endedAt: nowDate() },
      })
      .run();

    // Mark first chat completion & fire referral rewards if eligible
    for (const uid of [chat.userAId, chat.userBId]) {
      const u = await db.select({ firstChatCompletedAt: users.firstChatCompletedAt }).from(users)
        .where(eq(users.id, uid)).get();
      if (u && !u.firstChatCompletedAt && chat.messageCount >= 2) {
        await db.update(users).set({ firstChatCompletedAt: nowDate() }).where(eq(users.id, uid)).run();
        await maybeAwardFirstChatReferral(uid).catch(() => {});
      }
    }
  }

  const [uA, uB] = await Promise.all([
    db.select().from(users).where(eq(users.id, chat.userAId)).get(),
    db.select().from(users).where(eq(users.id, chat.userBId)).get(),
  ]);

  const cost = chat.kind === 'anon' ? await (await import('./reconnect.js')).reconnectCoinCost() : 0;
  for (const u of [uA, uB]) {
    // A banned member has already been told why.
    if (!u || u.botBlocked || u.status === 'banned') continue;
    const key = reason === 'idle_timeout' ? 'chat_ended_idle'
      : Number(actorUserId) === u.id ? 'chat_ended_you' : 'chat_ended_partner';
    await sendText(u.tgId, tr(u.language, key), { reply_markup: homeReplyKeyboard(u.language) });
    // The one who pressed "next" is already being connected to somebody else.
    if (reason === 'next' && Number(actorUserId) === u.id) continue;
    const rows = [[btn(tr(u.language, 'btn_search'), 'search', { style: 'success' })]];
    if (chat.kind === 'anon' && !['blocked', 'banned'].includes(reason)) rows.push([btn(tr(u.language, 'btn_reconnect', { cost }), `m:recon:${chat.id}`)]);
    await sendText(u.tgId, tr(u.language, 'what_next'), { reply_markup: inline(rows) });
  }
  return chat;
}

export async function enforceIdleChats() {
  const matching = await getSetting('matching');
  const maxSec = Math.max(120, Number(matching?.idleTimeoutSec ?? 900));
  const cutoff = addSeconds(nowDate(), -maxSec);

  const stale = await db.select().from(chats)
    .where(and(
      eq(chats.status, 'active'),
      sql`${chats.lastMessageAt} < ${Math.floor(cutoff.getTime() / 1000)}`,
    ))
    .limit(5)
    .all();

  for (const chat of stale) {
    await endChat(chat.id, null, 'idle_timeout');
  }
  return stale.length;
}
