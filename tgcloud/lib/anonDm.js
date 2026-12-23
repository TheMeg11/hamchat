// Messages between two members outside a live chat: anonymous ones (c… links),
// messages from a visible profile, and free messages between friends. The
// recipient may be offline. An anonymous message arrives closed and its sender
// learns when it is opened. Moderation, charging and refunds live here.
import { db } from 'sdk';
import { eq, and, desc, sql } from 'sdk/db';
import { anonThreads, anonMessages, users } from '../schema.js';
import { addPoints, checkMessage } from './abuse.js';
import { getSetting, getMediaRules, getModerationDictionary } from './config.js';
import { debitCoins, creditCoins, getMessageCost } from './economy.js';
import { moderateText } from './moderation.js';
import { isBlockedPair } from './matching.js';
import { extractMedia } from './chat.js';
import { freeProfileMessagesLeft } from './discover.js';
import { callApiSafe, deleteMsgSafe, editText, sendText, sendMedia } from './outbox.js';
import { inline, btn } from './keyboards.js';
import { tr } from './i18n.js';
import { allowAction } from './rateGate.js';
import { escapeHtml, nowDate } from './text.js';

// kind of the message being answered -> kind of the answer
const REPLY_KIND = { anon: 'anon', profile: 'profile_reply', profile_reply: 'profile_reply', friend: 'friend' };

async function findThread(ownerId, senderId) {
  const pair = and(eq(anonThreads.ownerId, ownerId), eq(anonThreads.senderId, senderId));
  const existing = await db.select().from(anonThreads).where(pair).get();
  if (existing) return existing;
  const [created] = await db.insert(anonThreads).values({ ownerId, senderId, createdAt: nowDate() }).onConflictDoNothing().returning();
  return created ?? await db.select().from(anonThreads).where(pair).get();
}

// Loads a message only for the member who received it.
export async function getReceivedMessage(user, messageId) {
  const message = await db.select().from(anonMessages).where(eq(anonMessages.id, Number(messageId))).get();
  if (!message || message.senderId === user.id) return null;
  const thread = await db.select().from(anonThreads).where(eq(anonThreads.id, message.threadId)).get();
  return thread && (thread.ownerId === user.id || thread.senderId === user.id) ? message : null;
}

function headerFor(lang, kind, isReply, senderName) {
  const name = escapeHtml(senderName);
  if (kind === 'profile') return tr(lang, 'profile_message_from', { name });
  if (kind === 'profile_reply') return tr(lang, 'profile_reply_from', { name });
  if (kind === 'friend') return tr(lang, 'friend_message_from', { name });
  return tr(lang, isReply ? 'anon_reply_new' : 'anon_new');
}

function keyboardFor(lang, kind, message) {
  const reply = btn(tr(lang, 'btn_reply'), `anon_reply:${message.id}`);
  const safety = [btn(tr(lang, 'btn_report'), `anon_report:${message.id}`), btn(tr(lang, 'btn_block'), `anon_block:${message.id}`)];
  if (kind === 'anon') return inline([[reply], safety]);
  const live = btn(tr(lang, 'btn_live_chat'), `live:${message.senderId}`);
  if (kind === 'friend') return inline([[reply, live]]);
  return inline([[reply, live], [btn(tr(lang, 'btn_view_profile'), `br:view:${message.senderId}`)], safety]);
}

export async function deliverAnonMessage(sender, recipient, msg, { charge = true, replyTo = null, kind: requestedKind = 'anon' } = {}) {
  const isReply = Boolean(replyTo);
  const kind = isReply ? REPLY_KIND[replyTo.kind] ?? 'anon' : requestedKind;
  if (!recipient || recipient.status !== 'active' || recipient.botBlocked) return { ok: false, reason: 'RECIPIENT_UNAVAILABLE' };
  if (sender.id === recipient.id) return { ok: false, reason: 'SELF' };
  if (!isReply && kind === 'anon' && recipient.anonNotify === false) return { ok: false, reason: 'ANON_DISABLED' };
  if (!isReply && kind === 'profile' && recipient.discoverStatus !== 'on') return { ok: false, reason: 'RECIPIENT_UNAVAILABLE' };
  if (await isBlockedPair(sender.id, recipient.id)) return { ok: false, reason: 'BLOCKED' };
  if (!(await allowAction('dm', sender.id, 20, 60))) return { ok: false, reason: 'RATE' };
  const spam = await checkMessage(sender, msg.text ?? msg.caption ?? '', { strangerId: isReply || kind === 'friend' ? null : recipient.id });
  if (spam) return { ok: false, reason: spam };

  const media = extractMedia(msg);
  const textContent = msg.text ?? msg.caption ?? '';
  // Polls, dice and the like have nothing to show later.
  if (media.msgType === 'text' && !textContent) return { ok: false, reason: 'MEDIA_DISABLED' };
  const rule = (await getMediaRules())[media.msgType];
  if (rule && !rule.enabled) return { ok: false, reason: 'MEDIA_DISABLED' };
  if (media.fileSize && rule && media.fileSize > rule.maxBytes) return { ok: false, reason: 'MEDIA_TOO_BIG' };
  if (textContent) {
    const dict = await getModerationDictionary();
    const res = moderateText(textContent, await getSetting('moderation'), dict.words, dict.allow);
    if (!res.ok) {
      if (res.reason !== 'profanity') await addPoints(sender, 'contact');
      return { ok: false, reason: res.reason };
    }
  }

  const thread = isReply
    ? await db.select().from(anonThreads).where(eq(anonThreads.id, Number(replyTo.threadId))).get()
    : await findThread(recipient.id, sender.id);
  if (!thread) return { ok: false, reason: 'RECIPIENT_UNAVAILABLE' };
  if (kind === 'profile') {
    // One opening message per person; more only after they have answered.
    const last = await db.select().from(anonMessages).where(eq(anonMessages.threadId, thread.id)).orderBy(desc(anonMessages.id)).get();
    if (last?.kind === 'profile' && last.senderId === sender.id) return { ok: false, reason: 'WAIT_REPLY' };
  }

  // Free: friends, answers to a profile message, and the daily allowance.
  const free = !charge || kind === 'friend' || kind === 'profile_reply'
    || (kind === 'profile' && await freeProfileMessagesLeft(sender.id) > 0);
  const cost = free ? 0 : await getMessageCost(kind === 'profile' ? 'profile' : 'anon');
  let charged = 0;
  const ref = `anondm:${sender.id}:${recipient.id}:${msg.message_id ?? Date.now()}`;
  if (cost > 0) {
    const debit = await debitCoins(sender.id, cost, 'anon_dm', { reference: ref, applyFeePolicy: false });
    if (!debit.ok) return { ok: false, reason: 'INSUFFICIENT_COINS' };
    charged = debit.charged;
  }

  const [saved] = await db.insert(anonMessages).values({
    threadId: thread.id,
    ownerId: thread.ownerId,
    senderId: sender.id,
    direction: isReply ? 'reply' : 'to_owner',
    kind,
    msgType: media.msgType,
    textContent: textContent || null,
    mediaFileId: media.fileId,
    payload: media.location ?? media.contact ?? null,
    senderMsgId: msg.message_id ?? null,
    replyToId: isReply ? Number(replyTo.id) : null,
  }).returning();

  const undo = async () => {
    // An undelivered message must neither cost coins nor use up the allowance.
    await db.delete(anonMessages).where(eq(anonMessages.id, saved.id)).run();
    if (charged > 0) await creditCoins(sender.id, charged, 'anon_dm_refund', { reference: `refund:${ref}` });
  };

  let delivered;
  try {
    delivered = kind === 'anon' ? await sendNotice(recipient, saved) : await sendContent(recipient, saved, sender.displayName);
  } catch (error) {
    await undo();
    throw error;
  }
  if (delivered?.blocked) {
    await undo();
    return { ok: false, reason: 'RECIPIENT_BLOCKED' };
  }
  if (delivered?.message?.message_id) {
    await db.update(anonMessages).set({ ownerMsgId: delivered.message.message_id }).where(eq(anonMessages.id, saved.id)).run();
  }
  return { ok: true, message: saved, charged, kind };
}

// Points at the recipient's own message that is being answered, if there is one.
async function replyContext(message) {
  if (!message.replyToId) return {};
  const parent = await db.select({ senderMsgId: anonMessages.senderMsgId }).from(anonMessages).where(eq(anonMessages.id, message.replyToId)).get();
  return parent?.senderMsgId ? { reply_parameters: { message_id: parent.senderMsgId, allow_sending_without_reply: true } } : {};
}

// An anonymous message arrives closed; its content appears after the tap on Open.
async function sendNotice(recipient, message) {
  const lang = recipient.language;
  return await sendText(recipient.tgId, tr(lang, 'anon_notice'), {
    reply_markup: inline([[btn(tr(lang, 'btn_anon_open'), `anon_open:${message.id}`)]]), ...await replyContext(message),
  });
}

async function sendContent(recipient, message, senderName = '', noticeId = null) {
  const lang = recipient.language;
  const { kind, msgType, mediaFileId, payload } = message;
  const header = `<b>${headerFor(lang, kind, message.direction === 'reply', senderName)}</b>`;
  const body = message.textContent ? `${header}\n\n${escapeHtml(message.textContent)}` : header;
  const extra = { parse_mode: 'HTML', reply_markup: keyboardFor(lang, kind, message) };

  // Text takes the place of the notice; other content needs a message of its own.
  if (msgType === 'text' && noticeId && await editText(recipient.tgId, noticeId, body, extra)) return { edited: true };
  if (kind === 'anon') Object.assign(extra, await replyContext(message));

  let delivered;
  if (msgType === 'text') {
    delivered = await sendText(recipient.tgId, body, extra);
  } else if (['location', 'contact', 'sticker', 'video_note'].includes(msgType)) {
    // These cannot carry a caption, so the sender line goes first.
    delivered = await sendText(recipient.tgId, header, extra);
    const to = { chat_id: recipient.tgId };
    if (delivered?.blocked) { /* the caller handles it */ } else if (msgType === 'location') {
      await callApiSafe('sendLocation', { ...to, latitude: payload.latitude, longitude: payload.longitude }, { chatId: recipient.tgId });
    } else if (msgType === 'contact') {
      await callApiSafe('sendContact', { ...to, phone_number: payload.phone_number, first_name: payload.first_name }, { chatId: recipient.tgId });
    } else {
      await sendMedia(recipient.tgId, msgType, mediaFileId);
    }
  } else {
    delivered = await sendMedia(recipient.tgId, msgType, mediaFileId, { ...extra, caption: body });
  }
  if (noticeId && !delivered?.blocked) await deleteMsgSafe(recipient.tgId, noticeId);
  return delivered;
}

// The recipient taps Open: show the message and tell the sender, once.
export async function openAnonMessage(user, message, noticeId) {
  if (message.kind !== 'anon') return;
  const [first] = await db.update(anonMessages).set({ seenAt: nowDate() })
    .where(and(eq(anonMessages.id, message.id), sql`${anonMessages.seenAt} IS NULL`)).returning();
  // A double tap is still being answered by the first one.
  if (!first && (!message.seenAt || Date.now() - message.seenAt.getTime() < 5000)) return;
  try {
    await sendContent(user, message, '', noticeId);
  } catch (error) {
    if (first) await db.update(anonMessages).set({ seenAt: null }).where(eq(anonMessages.id, message.id)).run();
    throw error;
  }
  if (!first) return;
  const sender = await getMessageSender(message);
  if (!sender || sender.botBlocked || sender.status !== 'active' || await isBlockedPair(user.id, sender.id)) return;
  await sendText(sender.tgId, tr(sender.language, 'anon_seen'), message.senderMsgId
    ? { reply_parameters: { message_id: message.senderMsgId, allow_sending_without_reply: true } } : {})
    .catch((error) => console.warn('Seen notice failed:', error?.message));
}

export async function getMessageSender(message) {
  return await db.select().from(users).where(eq(users.id, message.senderId)).get();
}
