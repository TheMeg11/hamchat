// Spam guard. Fixed rules add points, points fade with time, and the score
// decides the answer: a reminder, slower sending, a pause, and at last a member
// on the administrators' list. It never bans anybody; that stays with people
// and with the reports and word-filter rules an administrator configured.
import { db } from 'sdk';
import { eq, sql } from 'sdk/db';
import { cache } from 'sdk/cache';
import { abuseStates } from '../schema.js';
import { getAdminRole } from './adminCore.js';
import { getSetting } from './config.js';
import { liveTime, tr } from './i18n.js';
import { sendText } from './outbox.js';
import { allowAction } from './rateGate.js';
import { nowUnixSec, sha256Hex } from './text.js';

const LEVELS = [['reviewAt', 4], ['pauseAt', 3], ['slowAt', 2], ['warnAt', 1]];
const levelOf = (cfg, score) => LEVELS.find(([key]) => score >= cfg[key])?.[1] ?? 0;
const secondsOf = (value) => (value instanceof Date ? Math.floor(value.getTime() / 1000) : Number(value ?? 0));
const faded = (cfg, row, now) => Math.max(0, row.score - Math.floor(((now - secondsOf(row.updatedAt)) * cfg.fadePerHour) / 3600));

// null, or why this member cannot write right now.
export async function restriction(user, { sending = false } = {}) {
  const cfg = await getSetting('antispam');
  if (!cfg.enabled) return null;
  const row = await db.select().from(abuseStates).where(eq(abuseStates.userId, user.id)).get();
  if (!row) return null;
  const now = nowUnixSec();
  if (secondsOf(row.restrictedUntil) > now) return 'PAUSED';
  if (sending && levelOf(cfg, faded(cfg, row, now)) >= 2 && !await allowAction('slow', user.id, 1, cfg.slowSeconds)) return 'SLOW';
  return null;
}

// Adds the points of one rule and tells the member once per step upwards.
export async function addPoints(user, rule) {
  const cfg = await getSetting('antispam');
  const points = Number(cfg[`${rule}Points`] ?? 0);
  if (!cfg.enabled || !points || await getAdminRole(user.tgId)) return 0;
  const now = nowUnixSec();
  // One statement, so points added at the same moment all count.
  const [row] = await db.all(sql`INSERT INTO abuse_states (user_id, score, level, last_rule, updated_at) VALUES (${user.id}, ${points}, 0, ${rule}, ${now})
    ON CONFLICT (user_id) DO UPDATE SET last_rule = ${rule}, updated_at = ${now},
      score = MAX(0, abuse_states.score - CAST((${now} - abuse_states.updated_at) * ${cfg.fadePerHour} / 3600 AS INTEGER)) + ${points}
    RETURNING score`);
  const level = levelOf(cfg, Number(row.score));
  const until = level >= 3 ? now + cfg.pauseMinutes * 60 : null;
  // A pause that is over starts again with the next offence; any other step is told once.
  const [changed] = await db.all(sql`UPDATE abuse_states SET level = ${level}, restricted_until = ${until} WHERE user_id = ${user.id}
    AND (level < ${level} OR (${level} >= 3 AND COALESCE(restricted_until, 0) <= ${now})) RETURNING id`);
  if (!changed) {
    // The score faded in between: the next step upwards must be told again.
    await db.run(sql`UPDATE abuse_states SET level = ${level} WHERE user_id = ${user.id} AND level > ${level} AND COALESCE(restricted_until, 0) <= ${now}`);
    return level;
  }
  const lang = user.language;
  if (level) {
    await sendText(user.tgId, level >= 3 ? tr(lang, 'spam_paused', { until: liveTime(lang, new Date(until * 1000)) })
      : tr(lang, level === 2 ? 'spam_slow' : 'spam_warn', { seconds: cfg.slowSeconds }), { parse_mode: 'HTML' }).catch(() => {});
  }
  return level;
}

// Called before a message is charged and passed on. `strangerId` is the receiver
// of a first message outside a chat. Returns null or the reason of the refusal.
export async function checkMessage(user, text, { strangerId = null } = {}) {
  const cfg = await getSetting('antispam');
  if (!cfg.enabled) return null;
  const refused = await restriction(user, { sending: true });
  if (refused) return refused;

  const window = Math.floor(nowUnixSec() / cfg.floodSeconds);
  const sent = await cache.incr(`flood:${user.id}:${window}`, 1, { ttl: cfg.floodSeconds * 2 });
  if (sent > cfg.floodMessages) {
    // Points once per window, not for each message of the same burst.
    if (sent === cfg.floodMessages + 1) await addPoints(user, 'flood');
    return 'RATE';
  }

  // «سلام» and the like repeat naturally; only longer texts count.
  const plain = String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  if (plain.length >= 12) {
    const same = await cache.incr(`same:${user.id}:${(await sha256Hex(plain)).slice(0, 24)}`, 1, { ttl: 600 });
    if (same > cfg.repeatMessages) {
      await addPoints(user, 'repeat');
      return 'REPEAT';
    }
  }

  if (strangerId && !await allowAction('strangers', user.id, cfg.strangersPerHour, 3600)) {
    await addPoints(user, 'strangers');
    return 'RATE';
  }
  return null;
}

// An administrator looked at it: the member starts from zero.
export async function clearAbuse(userId) {
  const rows = await db.delete(abuseStates).where(eq(abuseStates.userId, Number(userId))).returning();
  return rows[0] ?? null;
}
