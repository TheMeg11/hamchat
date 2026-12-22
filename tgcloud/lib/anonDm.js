// Anonymous-message hub (/msg, deep links /start a<code>), text + media,
// moderation, coin charging with auto-refund on failure, and reply/report/block.
import { db } from 'sdk';
import { eq, and } from 'sdk/db';
import { anonThreads, anonMessages, users } from '../schema.js';
import { getSetting, getMediaRules, getModerationDictionary } from './config.js';
import { debitCoins, creditCoins } from './economy.js';
import { moderateText } from './moderation.js';
import { isBlockedPair } from './matching.js';
import { extractMedia } from './chat.js';
import { sendText, sendMedia } from './outbox.js';
import { inline, btn } from './keyboards.js';
import { escapeHtml, nowDate } from './text.js';

export async function deliverAnonMessage(sender, recipient, msg, { charge = true, isReply = false, replyThreadId = null } = {}) {
  if (!recipient || recipient.status !== 'active' || recipient.botBlocked) {
    return { ok: false, reason: 'RECIPIENT_UNAVAILABLE' };
  }
  if (sender.id === recipient.id) {
    return { ok: false, reason: 'SELF' };
  }
  if (!isReply && recipient.anonNotify === false) {
    return { ok: false, reason: 'ANON_DISABLED' };
  }
  if (await isBlockedPair(sender.id, recipient.id)) {
    return { ok: false, reason: 'BLOCKED' };
  }

  const media = extractMedia(msg);
  const textContent = msg.text ?? msg.caption ?? '';

  const mediaRules = await getMediaRules();
  const rule = mediaRules[media.msgType];
  if (rule && !rule.enabled) return { ok: false, reason: 'MEDIA_DISABLED' };
  if (media.fileSize && rule && media.fileSize > rule.maxBytes) return { ok: false, reason: 'MEDIA_TOO_BIG' };

  if (textContent) {
    const modCfg = await getSetting('moderation');
    const dict = await getModerationDictionary();
    const res = moderateText(textContent, modCfg, dict.words, dict.allow);
    if (!res.ok) return { ok: false, reason: res.reason };
  }

  let charged = 0;
  let ref = null;
  if (charge) {
    const econ = await getSetting('economy');
    const cost = Math.max(0, Number(econ?.messageCost ?? 1));
    if (cost > 0) {
      ref = `anondm:${sender.id}:${recipient.id}:${msg.message_id ?? Date.now()}`;
      const debit = await debitCoins(sender.id, cost, 'anon_dm', { reference: ref, applyFeePolicy: false });
      if (!debit.ok) return { ok: false, reason: 'INSUFFICIENT_COINS' };
      charged = debit.charged;
    }
  }

  let thread;
  if (replyThreadId) {
    thread = await db.select().from(anonThreads).where(eq(anonThreads.id, Number(replyThreadId))).get();
  }
  if (!thread) {
    const ownerId = isReply ? sender.id : recipient.id;
    const sndId = isReply ? recipient.id : sender.id;
    thread = await db.select().from(anonThreads)
      .where(and(eq(anonThreads.ownerId, ownerId), eq(anonThreads.senderId, sndId))).get();
    if (!thread) {
      [thread] = await db.insert(anonThreads)
        .values({ ownerId, senderId: sndId, createdAt: nowDate() })
        .onConflictDoNothing()
        .returning();
      if (!thread) {
        thread = await db.select().from(anonThreads)
          .where(and(eq(anonThreads.ownerId, ownerId), eq(anonThreads.senderId, sndId))).get();
      }
    }
  }

  const [saved] = await db.insert(anonMessages).values({
    threadId: thread.id,
    ownerId: thread.ownerId,
    senderId: sender.id,
    direction: isReply ? 'reply' : 'to_owner',
    msgType: media.msgType,
    textContent: textContent || null,
    mediaFileId: media.fileId,
  }).returning();

  const header = isReply
    ? (recipient.language === 'en' ? '💌 Reply to your anonymous message:' : '💌 پاسخ به پیام ناشناس تو:')
    : (recipient.language === 'en' ? '💌 New anonymous message:' : '💌 پیام ناشناس جدید داری:');

  const kb = isReply
    ? inline([[btn(recipient.language === 'en' ? '↩️ Reply again' : '↩️ پاسخ دوباره', `anon_send:${sender.id}`)]])
    : inline([
      [btn(recipient.language === 'en' ? '↩️ Reply' : '↩️ پاسخ', `anon_reply:${saved.id}`)],
      [
        btn(recipient.language === 'en' ? '🚩 Report' : '🚩 گزارش', `anon_report:${saved.id}`),
        btn(recipient.language === 'en' ? '🚫 Block' : '🚫 بلاک', `anon_block:${saved.id}`),
      ],
    ]);

  let delivered;
  try {
    if (media.msgType === 'text') {
      delivered = await sendText(recipient.tgId, `<b>${header}</b>\n\n${escapeHtml(textContent)}`, {
        parse_mode: 'HTML',
        reply_markup: kb,
      });
    } else if (media.msgType === 'location' || media.msgType === 'contact') {
      const { callApiSafe } = await import('./outbox.js');
      await sendText(recipient.tgId, `<b>${header}</b>`, { parse_mode: 'HTML', reply_markup: kb });
      if (media.msgType === 'location') {
        delivered = await callApiSafe('sendLocation', {
          chat_id: recipient.tgId,
          latitude: media.location.latitude,
          longitude: media.location.longitude,
        }, { chatId: recipient.tgId });
      } else {
        delivered = await callApiSafe('sendContact', {
          chat_id: recipient.tgId,
          phone_number: media.contact.phone_number,
          first_name: media.contact.first_name,
        }, { chatId: recipient.tgId });
      }
    } else {
      const caption = textContent ? `${header}\n\n${textContent}` : header;
      delivered = await sendMedia(recipient.tgId, media.msgType, media.fileId, {
        caption,
        reply_markup: kb,
      });
    }
  } catch (e) {
    if (charged > 0 && ref) {
      await creditCoins(sender.id, charged, 'anon_dm_refund', { reference: `refund:${ref}` });
    }
    throw e;
  }

  if (delivered?.blocked) {
    if (charged > 0 && ref) {
      await creditCoins(sender.id, charged, 'anon_dm_refund', { reference: `refund:${ref}` });
    }
    return { ok: false, reason: 'RECIPIENT_BLOCKED' };
  }

  if (delivered?.message?.message_id) {
    await db.update(anonMessages)
      .set({ ownerMsgId: delivered.message.message_id })
      .where(eq(anonMessages.id, saved.id))
      .run();
  }

  return { ok: true, message: saved, charged };
}

export async function getAnonOwnerByCode(code) {
  return await db.select().from(users).where(eq(users.anonLinkCode, String(code))).get();
}
