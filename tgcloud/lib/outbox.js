// Hybrid Fast-Path + Durable SQLite Outbox for Telegram Bot API calls.
// Respects Telegram flood control without setTimeout/sleep:
// - Urgent acks (answerCallbackQuery, answerPreCheckoutQuery) call api.* directly.
// - Normal sends check the sdk/cache rate gate first; on 429 or throttle they
//   persist into outbound_messages for tasks/drainOutbox.js to deliver safely.
// - On 403 (bot blocked / deactivated), users.bot_blocked is marked true automatically.
import { api, db, tasks, BotApiError } from 'sdk';
import { eq } from 'sdk/db';
import { outboundMessages, users } from '../schema.js';
import { allowAction, allowImmediateSend, setChatCooldown } from './rateGate.js';
import { addSeconds, nowDate } from './text.js';

export async function markUserBlocked(tgId) {
  try {
    await db.update(users)
      .set({ botBlocked: true })
      .where(eq(users.tgId, Number(tgId)))
      .run();
  } catch (e) {
    console.warn('markUserBlocked failed', tgId, e?.message);
  }
}

export async function enqueueOutbound(chatId, method, params, { priority = 5, delaySec = 0, lastError = null } = {}) {
  const nextAt = addSeconds(nowDate(), Math.max(0, delaySec));
  await db.insert(outboundMessages).values({
    chatId: Number(chatId),
    method,
    params,
    priority,
    nextAttemptAt: nextAt,
    status: 'pending',
    lastError,
  }).run();
}

// A member is waiting for this message, so do not leave it to the next cron
// minute. One wake-up per second is enough for everything queued meanwhile.
export async function drainSoon(delay) {
  try {
    if (await allowAction('drain', 'outbox', 1, 1)) await tasks.enqueue('drainOutbox', {}, { delay: Math.min(60, delay + 1) });
  } catch (error) {
    console.warn('drainOutbox wake-up skipped:', error?.message);
  }
}

// Full-screen animations Telegram plays with a message in a private chat.
export const EFFECTS = { party: '5046509860389126442', heart: '5159385139981059251', fire: '5104841245755180586' };

// Without the decoration, or null when there is none to remove.
function plainParams(params) {
  const { message_effect_id: effect, ...rest } = params ?? {};
  let changed = Boolean(effect);
  for (const field of ['text', 'caption']) {
    if (!rest[field]?.includes('<tg-time')) continue;
    rest[field] = rest[field].replace(/<\/?tg-time[^>]*>/g, '');
    changed = true;
  }
  return changed ? rest : null;
}

export async function callApiSafe(method, params, { chatId = null, bulk = false, priority = 5, queueOnThrottle = true } = {}) {
  const targetChat = chatId ?? params?.chat_id;
  if (targetChat && queueOnThrottle) {
    const gate = await allowImmediateSend(targetChat, { bulk });
    if (!gate.ok) {
      const { message_effect_id: _effect, ...queued } = params;
      await enqueueOutbound(targetChat, method, queued, {
        priority: bulk ? 9 : priority,
        delaySec: gate.retryAfter || 1,
        lastError: gate.reason,
      });
      if (!bulk) await drainSoon(gate.retryAfter || 1);
      return { queued: true, message: null };
    }
  }
  try {
    const result = await api[method](params);
    return { queued: false, message: result };
  } catch (e) {
    if (e instanceof BotApiError || typeof e?.code === 'number') {
      if (e.code === 403 && targetChat) {
        await markUserBlocked(targetChat);
        return { queued: false, blocked: true, error: e };
      }
      if (e.code === 429 && targetChat) {
        const retry = Number(e.parameters?.retry_after ?? 2);
        await setChatCooldown(targetChat, retry);
        if (queueOnThrottle) {
          await enqueueOutbound(targetChat, method, params, {
            priority: bulk ? 9 : priority,
            delaySec: retry,
            lastError: `429 retry_after=${retry}`,
          });
          if (!bulk) await drainSoon(retry);
          return { queued: true, message: null, retryAfter: retry };
        }
      }
      if (e.code === 400 && /message is not modified|message to delete not found/i.test(e.description ?? '')) {
        return { queued: false, ignored: true, message: null };
      }
      // Decoration must never cost the message itself.
      const plain = e.code === 400 ? plainParams(params) : null;
      if (plain) return await callApiSafe(method, plain, { chatId, bulk, priority, queueOnThrottle });
    }
    throw e;
  }
}

export async function sendText(chatId, text, extra = {}) {
  const { bulk = false, priority = 5, queueOnThrottle = true, effect = null, ...apiParams } = extra;
  const params = {
    chat_id: Number(chatId),
    text: String(text).slice(0, 4096),
    ...apiParams,
    ...(EFFECTS[effect] ? { message_effect_id: EFFECTS[effect] } : {}),
  };
  return await callApiSafe('sendMessage', params, { chatId, bulk, priority, queueOnThrottle });
}

export async function editText(chatId, messageId, text, extra = {}) {
  const params = {
    chat_id: Number(chatId),
    message_id: Number(messageId),
    text: String(text).slice(0, 4096),
    ...extra,
  };
  try {
    return await api.editMessageText(params);
  } catch (e) {
    if (e instanceof BotApiError || typeof e?.code === 'number') {
      if (e.code === 400 && /message is not modified/i.test(e.description ?? '')) return { message_id: Number(messageId) };
      if (e.code === 400 && /message to edit not found|message can't be edited|no text in the message/i.test(e.description ?? '')) return null;
      if (e.code === 403) {
        await markUserBlocked(chatId);
        return null;
      }
      if (e.code === 429) {
        await setChatCooldown(chatId, e.parameters?.retry_after ?? 2);
        return null;
      }
    }
    throw e;
  }
}

// Best effort: an old or deleted message is not worth an error.
export async function editKeyboard(chatId, messageId, replyMarkup) {
  await api.editMessageReplyMarkup({ chat_id: Number(chatId), message_id: Number(messageId), reply_markup: replyMarkup }).catch(() => {});
}

export async function ackCallback(callbackQueryId, text = '', showAlert = false) {
  try {
    await api.answerCallbackQuery({
      callback_query_id: callbackQueryId,
      ...(text ? { text: String(text).slice(0, 200) } : {}),
      ...(showAlert ? { show_alert: true } : {}),
    });
  } catch (e) {
    if ((e instanceof BotApiError || typeof e?.code === 'number') && e.code === 400) {
      return; // expired callback id
    }
    console.warn('answerCallbackQuery failed:', e?.message);
  }
}

export async function ackPreCheckout(queryId, ok, errorMessage = '') {
  return await api.answerPreCheckoutQuery({
    pre_checkout_query_id: queryId,
    ok: Boolean(ok),
    ...(!ok && errorMessage ? { error_message: String(errorMessage).slice(0, 200) } : {}),
  });
}

export async function deleteMsgSafe(chatId, messageId) {
  if (!chatId || !messageId) return;
  try {
    await api.deleteMessage({ chat_id: Number(chatId), message_id: Number(messageId) });
  } catch (e) {
    if ((e instanceof BotApiError || typeof e?.code === 'number') && e.code === 400) return;
    console.warn('deleteMessage failed:', e?.message);
  }
}

export async function sendMedia(chatId, msgType, fileId, extra = {}) {
  const methodMap = {
    photo: 'sendPhoto',
    video: 'sendVideo',
    voice: 'sendVoice',
    audio: 'sendAudio',
    animation: 'sendAnimation',
    document: 'sendDocument',
    sticker: 'sendSticker',
    video_note: 'sendVideoNote',
  };
  const fieldMap = {
    photo: 'photo',
    video: 'video',
    voice: 'voice',
    audio: 'audio',
    animation: 'animation',
    document: 'document',
    sticker: 'sticker',
    video_note: 'video_note',
  };
  const method = methodMap[msgType];
  const field = fieldMap[msgType];
  if (!method || !field) throw new Error(`Unsupported media type: ${msgType}`);
  const { bulk = false, priority = 5, queueOnThrottle = true, caption, reply_markup, reply_parameters, parse_mode } = extra;
  const params = {
    chat_id: Number(chatId),
    [field]: fileId,
    ...(caption && msgType !== 'sticker' && msgType !== 'video_note' ? { caption: String(caption).slice(0, 1024) } : {}),
    ...(parse_mode && msgType !== 'sticker' && msgType !== 'video_note' ? { parse_mode } : {}),
    ...(reply_markup ? { reply_markup } : {}),
    ...(reply_parameters ? { reply_parameters } : {}),
  };
  return await callApiSafe(method, params, { chatId, bulk, priority, queueOnThrottle });
}
