// Volatile sdk/cache rate gate — replaces in-memory Python token buckets & limiters.
// Safe across V8 isolates: never relies on module-scoped timers or setTimeout.
import { cache } from 'sdk';
import { nowUnixSec } from './text.js';

const CHAT_COOLDOWN_PREFIX = 'rl:chatcd:';
const CHAT_SEC_PREFIX = 'rl:chatsec:';
const GLOBAL_SEC_PREFIX = 'rl:globsec:';
const USER_ACT_PREFIX = 'rl:act:';

export async function isChatCoolingDown(chatId) {
  const val = await cache.get(`${CHAT_COOLDOWN_PREFIX}${chatId}`);
  return Boolean(val);
}

export async function setChatCooldown(chatId, retryAfterSec = 1) {
  const ttl = Math.max(1, Math.min(3600, Math.ceil(Number(retryAfterSec) || 1)));
  await cache.set(`${CHAT_COOLDOWN_PREFIX}${chatId}`, true, { ttl });
}

// Narrowest-first check: cooldown -> per-chat (short bursts of 5) -> global (~25/s safe ceiling).
export async function allowImmediateSend(chatId, { bulk = false } = {}) {
  if (await isChatCoolingDown(chatId)) {
    return { ok: false, reason: 'chat_cooldown', retryAfter: 2 };
  }
  const sec = nowUnixSec();
  const chatCount = await cache.incr(`${CHAT_SEC_PREFIX}${chatId}:${sec}`, 1, { ttl: 3 });
  if (chatCount > (bulk ? 1 : 5)) {
    return { ok: false, reason: 'chat_rate', retryAfter: 1 };
  }
  const globalCap = bulk ? 15 : 25;
  const globCount = await cache.incr(`${GLOBAL_SEC_PREFIX}${sec}`, 1, { ttl: 3 });
  if (globCount > globalCap) {
    return { ok: false, reason: 'global_rate', retryAfter: 1 };
  }
  return { ok: true, reason: null, retryAfter: 0 };
}

// Fixed-window action rate limiter (e.g., search spam, report spam, invite spam).
export async function allowAction(scope, id, maxCount, windowSec) {
  const bucket = Math.floor(nowUnixSec() / Math.max(1, windowSec));
  const key = `${USER_ACT_PREFIX}${scope}:${id}:${bucket}`;
  const count = await cache.incr(key, 1, { ttl: Math.min(2592000, windowSec + 2) });
  return count <= maxCount;
}
