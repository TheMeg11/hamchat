// Lease-based durable outbox drainer. A worker crash can only leave a
// processing row until its lease expires; a fenced attempt cannot overwrite a
// newer worker's state. Telegram delivery remains at-least-once, never exactly-once.
import { api, db, BotApiError } from 'sdk';
import { eq, and, or, asc, sql } from 'sdk/db';
import { outboundMessages } from '../schema.js';
import { drainSoon, markUserBlocked } from '../lib/outbox.js';
import { setChatCooldown, isChatCoolingDown } from '../lib/rateGate.js';
import { addSeconds, nowDate } from '../lib/text.js';
import { withTaskObservability } from '../lib/taskObservability.js';
import { recordAnalyticsEvent } from '../lib/analytics.js';

const BATCH_SIZE = 15;
const LEASE_SEC = 300;
const METHODS = new Set([
  'sendMessage', 'sendPhoto', 'sendVideo', 'sendVoice', 'sendAudio', 'sendAnimation',
  'sendDocument', 'sendSticker', 'sendVideoNote', 'sendLocation', 'sendContact',
]);

function unix(date) { return Math.floor(date.getTime() / 1000); }
function staleLease(row, nowSec) {
  return ['processing', 'sending'].includes(row.status)
    && (!row.leaseUntil || unix(row.leaseUntil) <= nowSec);
}
function canClaim(row, nowSec) {
  if (row.ambiguous) return false;
  if (['pending', 'retryable'].includes(row.status)) return unix(row.nextAttemptAt) <= nowSec;
  // An attempted API call with an unknown outcome is never automatically
  // retried. It is moved to `ambiguous` by recoverStaleAttempts below.
  if (staleLease(row, nowSec)) return !row.apiAttempted;
  return false;
}

async function finishAttempt(row, values) {
  // attempts is a fencing token: a late response from an expired worker cannot
  // overwrite a newer lease's result.
  return await db.update(outboundMessages).set({
    ...values, updatedAt: nowDate(),
  }).where(and(
    eq(outboundMessages.id, row.id),
    eq(outboundMessages.status, 'processing'),
    eq(outboundMessages.attempts, row.attempts),
  )).run();
}

async function markAttemptStarted(row) {
  const [started] = await db.update(outboundMessages).set({ apiAttempted: true, updatedAt: nowDate() })
    .where(and(
      eq(outboundMessages.id, row.id), eq(outboundMessages.status, 'processing'),
      eq(outboundMessages.attempts, row.attempts), eq(outboundMessages.apiAttempted, false),
    )).returning({ id: outboundMessages.id });
  return Boolean(started);
}

async function recoverStaleAttempts(nowSec) {
  const stale = await db.select().from(outboundMessages).where(and(
    sql`${outboundMessages.status} IN ('processing', 'sending')`,
    sql`(${outboundMessages.leaseUntil} IS NULL OR ${outboundMessages.leaseUntil} <= ${nowSec})`,
    eq(outboundMessages.apiAttempted, true),
  )).limit(BATCH_SIZE).all();
  let marked = 0;
  for (const row of stale) {
    const [updated] = await db.update(outboundMessages).set({
      status: 'ambiguous', failureKind: 'ambiguous', leaseUntil: null, ambiguous: true,
      lastError: 'Telegram outcome unknown after worker interruption; manual reconciliation required',
      updatedAt: nowDate(),
    }).where(and(
      eq(outboundMessages.id, row.id), sql`${outboundMessages.status} IN ('processing', 'sending')`,
      eq(outboundMessages.attempts, row.attempts),
    )).returning({ id: outboundMessages.id });
    if (updated) {
      marked++;
      await recordAnalyticsEvent('telegram_api_error', {
        at: nowDate(), metadata: { method: row.method, ambiguous: true, recovery: 'manual' },
        dedupeKey: `outboxstale:${row.id}:${row.attempts}`,
      }).catch(() => {});
    }
  }
  return marked;
}

async function drain() {
  const now = nowDate();
  const nowSec = unix(now);
  const ambiguousRecovered = await recoverStaleAttempts(nowSec);
  const candidates = await db.select().from(outboundMessages)
    .where(or(
      and(sql`${outboundMessages.status} IN ('pending', 'retryable')`, sql`${outboundMessages.nextAttemptAt} <= ${nowSec}`, eq(outboundMessages.ambiguous, false)),
      and(sql`${outboundMessages.status} IN ('processing', 'sending')`, sql`(${outboundMessages.leaseUntil} IS NULL OR ${outboundMessages.leaseUntil} <= ${nowSec})`, eq(outboundMessages.apiAttempted, false), eq(outboundMessages.ambiguous, false)),
    ))
    .orderBy(asc(outboundMessages.priority), asc(outboundMessages.id)).limit(BATCH_SIZE * 2).all();
  let delivered = 0;
  let retried = 0;
  let failed = 0;

  for (const candidate of candidates) {
    if (!canClaim(candidate, nowSec)) continue;
    if (await isChatCoolingDown(candidate.chatId)) {
      // Out of the way for a moment. Left in front, a few busy chats would fill
      // every batch and nobody else's messages would ever be sent.
      await db.update(outboundMessages).set({ nextAttemptAt: addSeconds(now, 5) }).where(and(
        eq(outboundMessages.chatId, candidate.chatId), sql`${outboundMessages.status} IN ('pending', 'retryable')`,
        sql`${outboundMessages.nextAttemptAt} <= ${nowSec}`,
      )).run();
      continue;
    }
    const leaseUntil = addSeconds(now, LEASE_SEC);
    const [row] = await db.update(outboundMessages).set({
      status: 'processing', leaseUntil,
      attempts: candidate.attempts + 1,
      apiAttempted: false, ambiguous: false, updatedAt: now,
    }).where(and(
      eq(outboundMessages.id, candidate.id),
      eq(outboundMessages.attempts, candidate.attempts),
      or(
        and(sql`${outboundMessages.status} IN ('pending', 'retryable')`, sql`${outboundMessages.nextAttemptAt} <= ${nowSec}`, eq(outboundMessages.ambiguous, false)),
        and(sql`${outboundMessages.status} IN ('processing', 'sending')`, sql`(${outboundMessages.leaseUntil} IS NULL OR ${outboundMessages.leaseUntil} <= ${nowSec})`, eq(outboundMessages.apiAttempted, false), eq(outboundMessages.ambiguous, false)),
      ),
    )).returning();
    if (!row) continue;
    if (!METHODS.has(row.method) || typeof api[row.method] !== 'function') {
      await finishAttempt(row, { status: 'failed', failureKind: 'permanent', lastError: 'Unsupported outbox method', leaseUntil: null, apiAttempted: false });
      failed++;
      continue;
    }
    // Persist the attempt boundary before calling Telegram. If the process dies
    // after this point, the stale worker is marked ambiguous instead of sending
    // a possible duplicate on the next run.
    if (!await markAttemptStarted(row)) continue;

    try {
      await api[row.method](row.params);
      await finishAttempt(row, { status: 'sent', failureKind: null, lastError: null, leaseUntil: null, apiAttempted: false, ambiguous: false });
      delivered++;
    } catch (error) {
      const botError = error instanceof BotApiError || typeof error?.code === 'number';
      if (botError && error.code === 403) {
        await markUserBlocked(row.chatId);
        await finishAttempt(row, { status: 'dead_letter', failureKind: 'permanent', lastError: '403 blocked', leaseUntil: null, deadAt: nowDate(), apiAttempted: false, ambiguous: false });
        failed++;
        continue;
      }
      if (botError && error.code === 429) {
        const requestedRetry = Number(error.parameters?.retry_after ?? 5);
        const retry = Number.isFinite(requestedRetry)
          ? Math.min(3600, Math.max(2, Math.trunc(requestedRetry))) : 5;
        const exhausted = row.attempts >= Math.max(1, row.maxAttempts);
        await setChatCooldown(row.chatId, retry);
        await finishAttempt(row, {
          status: exhausted ? 'dead_letter' : 'retryable', failureKind: 'rate_limit',
          nextAttemptAt: addSeconds(nowDate(), retry),
          lastError: exhausted ? `429 retry limit exhausted after retry_after=${retry}` : `429 retry_after=${retry}`,
          leaseUntil: null, apiAttempted: false, ambiguous: false,
          ...(exhausted ? { deadAt: nowDate() } : {}),
        });
        if (exhausted) failed++; else retried++;
        continue;
      }
      const permanent = botError && error.code >= 400 && error.code < 500 && error.code !== 429;
      const unknown = !botError || (botError && error.code >= 500);
      const attemptsExhausted = row.attempts >= Math.max(1, row.maxAttempts);
      const status = unknown ? 'ambiguous' : permanent ? 'failed' : attemptsExhausted ? 'dead_letter' : 'retryable';
      await finishAttempt(row, {
        status, failureKind: unknown ? 'ambiguous' : permanent ? 'permanent' : 'temporary',
        nextAttemptAt: addSeconds(nowDate(), Math.min(3600, 15 * (2 ** Math.min(row.attempts, 6)))),
        lastError: String(error?.message ?? error).slice(0, 300),
        leaseUntil: null, apiAttempted: !unknown ? false : true, ambiguous: unknown,
        ...(status === 'dead_letter' ? { deadAt: nowDate() } : {}),
      });
      if (status === 'retryable') retried++; else failed++;
      if (unknown) {
        await recordAnalyticsEvent('telegram_api_error', {
          at: nowDate(), metadata: { method: row.method, ambiguous: true },
          dedupeKey: `outboxambiguous:${row.id}:${row.attempts}`,
        }).catch(() => {});
      }
    }
  }
  // A full batch means there is more; do not leave it to the next minute.
  if (candidates.length === BATCH_SIZE * 2) await drainSoon(1);
  return { ok: true, delivered, retried, failed, ambiguousRecovered };
}

export default async function (_input, _ctx) {
  return await withTaskObservability('drainOutbox', drain);
}
