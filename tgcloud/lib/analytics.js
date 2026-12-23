// Privacy-conscious analytics event ledger and bounded aggregate queries.
// Events contain internal IDs and numeric operational values only; message text,
// profile content, payment charge IDs, and support bodies are never recorded.
import { db } from 'sdk';
import { sql } from 'sdk/db';
import { activityDays, analyticsEvents } from '../schema.js';

export const ANALYTICS_EVENT_NAMES = new Set([
  'registration_started', 'registration_completed', 'registration_abandoned',
  'search_started', 'search_cancelled', 'search_expired', 'search_abandoned',
  'match_found', 'match_accepted', 'match_rejected', 'match_error', 'chat_ended',
  'payment_succeeded', 'refund_requested', 'refund_completed', 'refund_failed',
  'task_failed', 'broadcast_failed', 'telegram_api_error', 'database_error',
]);

const FORBIDDEN_METADATA = /(text|content|message|phone|email|password|secret|token|charge|body|bio|name|username|iban|card|note|reason|error|detail|resolution)/i;

function number(value) {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export function utcDay(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? utcDay() : date.toISOString().slice(0, 10);
}

function cleanMetadata(metadata) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const out = {};
  for (const [key, value] of Object.entries(metadata).slice(0, 20)) {
    if (FORBIDDEN_METADATA.test(key)) continue;
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) out[key] = value;
  }
  return Object.keys(out).length ? out : null;
}

export async function recordAnalyticsEvent(event, { userId = null, at = new Date(), value = null, metadata = null, dedupeKey = null } = {}) {
  if (!ANALYTICS_EVENT_NAMES.has(event)) return { ok: false, reason: 'UNKNOWN_EVENT' };
  const date = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(date.getTime())) return { ok: false, reason: 'INVALID_DATE' };
  const numeric = value === null ? null : Math.trunc(Number(value));
  if (numeric !== null && !Number.isSafeInteger(numeric)) return { ok: false, reason: 'INVALID_VALUE' };
  const key = dedupeKey ? String(dedupeKey).slice(0, 160) : null;
  let query = db.insert(analyticsEvents).values({
    event,
    occurredAt: date,
    day: utcDay(date),
    userId: userId ? Number(userId) : null,
    value: numeric,
    metadata: cleanMetadata(metadata),
    dedupeKey: key,
  });
  if (key) query = query.onConflictDoNothing({ target: analyticsEvents.dedupeKey });
  const inserted = await query.returning({ id: analyticsEvents.id });
  return { ok: true, recorded: inserted.length > 0 };
}

function parseRange({ from = null, to = null } = {}) {
  const strictDay = (value, label) => {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) throw new Error(`INVALID_DATE_RANGE:${label}`);
    return date.toISOString().slice(0, 10);
  };
  const end = to ? new Date(`${strictDay(to, 'to')}T23:59:59.999Z`) : new Date();
  const endDay = utcDay(end);
  const startDefault = new Date(`${endDay}T00:00:00.000Z`);
  startDefault.setUTCDate(startDefault.getUTCDate() - 29);
  const start = from ? new Date(`${strictDay(from, 'start')}T00:00:00.000Z`) : startDefault;
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    throw new Error('INVALID_DATE_RANGE');
  }
  return {
    fromDay: utcDay(start),
    toDay: endDay,
    fromSec: Math.floor(start.getTime() / 1000),
    toSec: Math.floor(end.getTime() / 1000),
    nowSec: Math.floor(Date.now() / 1000),
  };
}

async function eventRows(range) {
  return await db.all(sql`
    SELECT event, day, COUNT(*) AS count, COALESCE(SUM(value), 0) AS valueSum
    FROM analytics_events
    WHERE occurred_at >= ${range.fromSec} AND occurred_at <= ${range.toSec}
    GROUP BY event, day
    ORDER BY day ASC, event ASC
  `);
}

function groupEvents(rows) {
  const result = {};
  for (const row of rows) {
    const item = result[row.event] ??= { count: 0, valueSum: 0, daily: [] };
    item.count += number(row.count);
    item.valueSum += number(row.valueSum);
    item.daily.push({ day: row.day, count: number(row.count), value: number(row.valueSum) });
  }
  return result;
}

// One row per member and UTC day. Called at most once a minute per member, and
// only when the day is new.
export async function recordActivityDay(userId, at = new Date()) {
  await db.insert(activityDays).values({ userId, day: utcDay(at) }).onConflictDoNothing().run()
    .catch((error) => console.error('activity day not recorded:', error?.message));
}

// Share of each sign-up day that used the bot on exactly the 1st, 7th and 30th
// day after it. A day counts only when it is over and was recorded at all, so
// "not known yet" is never shown as zero.
async function retentionRows(range) {
  const { first } = await db.get('SELECT MIN(day) AS first FROM activity_days') ?? {};
  const known = sql`date(${range.nowSec}, 'unixepoch')`;
  const eligible = (n) => sql`SUM(CASE WHEN date(cohortDay, ${`+${n} days`}) < ${known} AND date(cohortDay, ${`+${n} days`}) >= ${first ?? '9999-12-31'} THEN 1 ELSE 0 END)`;
  const back = (n) => sql`SUM(CASE WHEN EXISTS (SELECT 1 FROM activity_days d WHERE d.user_id = u.id AND d.day = date(cohortDay, ${`+${n} days`})) THEN 1 ELSE 0 END)`;
  return await db.all(sql`
    SELECT cohortDay, COUNT(*) AS cohort,
           ${eligible(1)} AS day1Eligible, ${back(1)} AS day1,
           ${eligible(7)} AS day7Eligible, ${back(7)} AS day7,
           ${eligible(30)} AS day30Eligible, ${back(30)} AS day30
    FROM (SELECT id, date(registered_at, 'unixepoch') AS cohortDay FROM users
          WHERE registered_at >= ${range.fromSec} AND registered_at <= ${range.toSec}) u
    GROUP BY cohortDay ORDER BY cohortDay ASC
  `);
}

// What became of the people who first came in this period. Every step counts
// only those who also passed the one before; returning and buying are counted
// among completed sign-ups.
async function funnel(range) {
  const row = await db.get(sql`
    SELECT COUNT(*) AS started, SUM(done) AS completed, SUM(done AND searched) AS searched,
           SUM(done AND searched AND matched) AS matched, SUM(done AND searched AND matched AND talked) AS talked,
           SUM(done AND returned) AS returned, SUM(done AND bought) AS bought
    FROM (SELECT registration_completed_at IS NOT NULL AS done,
        EXISTS (SELECT 1 FROM analytics_events e WHERE e.user_id = u.id AND e.event = 'search_started') AS searched,
        (EXISTS (SELECT 1 FROM chats c WHERE c.user_a_id = u.id AND c.kind = 'anon')
          OR EXISTS (SELECT 1 FROM chats c WHERE c.user_b_id = u.id AND c.kind = 'anon')) AS matched,
        (EXISTS (SELECT 1 FROM chats c WHERE c.user_a_id = u.id AND c.kind = 'anon' AND c.message_count > 1)
          OR EXISTS (SELECT 1 FROM chats c WHERE c.user_b_id = u.id AND c.kind = 'anon' AND c.message_count > 1)) AS talked,
        EXISTS (SELECT 1 FROM activity_days d WHERE d.user_id = u.id AND d.day > date(u.registered_at, 'unixepoch')) AS returned,
        EXISTS (SELECT 1 FROM payments p WHERE p.user_id = u.id AND p.status = 'succeeded') AS bought
      FROM users u WHERE registered_at >= ${range.fromSec} AND registered_at <= ${range.toSec})
  `);
  return Object.fromEntries(['started', 'completed', 'searched', 'matched', 'talked', 'returned', 'bought'].map((key) => [key, number(row?.[key])]));
}

// Advertising money of the period against the members and buyers who came
// through a link that cost money. The first cost of a link belongs to the day
// the link was made.
async function advertising(range) {
  const row = await db.get(sql`
    SELECT (SELECT COALESCE(SUM(amount_toman), 0) FROM ad_spend WHERE voided_at IS NULL AND day >= ${range.fromDay} AND day <= ${range.toDay})
         + (SELECT COALESCE(SUM(cost_toman), 0) FROM ad_campaigns WHERE created_at >= ${range.fromSec} AND created_at <= ${range.toSec}) AS spent,
      COUNT(*) AS members, SUM(EXISTS (SELECT 1 FROM payments p WHERE p.user_id = u.id AND p.status = 'succeeded')) AS buyers
    FROM users u WHERE registration_completed_at >= ${range.fromSec} AND registration_completed_at <= ${range.toSec}
      AND ad_campaign_id IN (SELECT id FROM ad_campaigns WHERE cost_toman > 0
        UNION SELECT campaign_id FROM ad_spend WHERE voided_at IS NULL)
  `);
  const [spent, members, buyers] = [number(row?.spent), number(row?.members), number(row?.buyers)];
  return { spentToman: spent, members, buyers, costPerMember: spent && members ? Math.round(spent / members) : null, costPerBuyer: spent && buyers ? Math.round(spent / buyers) : null };
}

async function medianMatchWaiting(range) {
  // Two bounded point lookups compute the exact median without loading the
  // event ledger into the isolate. This remains correct when there are more
  // than 1,000 observations; no random or first-N sample is presented as exact.
  const countRow = await db.get(sql`
    SELECT COUNT(*) AS count FROM analytics_events
    WHERE event = 'match_found' AND value IS NOT NULL
      AND occurred_at >= ${range.fromSec} AND occurred_at <= ${range.toSec}
  `);
  const count = number(countRow?.count);
  if (!count) return null;
  const lowerOffset = Math.floor((count - 1) / 2);
  const upperOffset = Math.floor(count / 2);
  const [lower, upper] = await Promise.all([
    db.get(sql`
      SELECT value FROM analytics_events
      WHERE event = 'match_found' AND value IS NOT NULL
        AND occurred_at >= ${range.fromSec} AND occurred_at <= ${range.toSec}
      ORDER BY value ASC LIMIT 1 OFFSET ${lowerOffset}
    `),
    db.get(sql`
      SELECT value FROM analytics_events
      WHERE event = 'match_found' AND value IS NOT NULL
        AND occurred_at >= ${range.fromSec} AND occurred_at <= ${range.toSec}
      ORDER BY value ASC LIMIT 1 OFFSET ${upperOffset}
    `),
  ]);
  if (lower?.value === null || lower?.value === undefined || upper?.value === null || upper?.value === undefined) return null;
  return (number(lower.value) + number(upper.value)) / 2;
}

export async function getAnalyticsMetrics(options = {}) {
  const range = parseRange(options);
  const [eventData, registration, retentionData, activity, economy, reliability, medianWaiting, funnelData, ads] = await Promise.all([
    eventRows(range),
    db.get(sql`
      SELECT (SELECT COUNT(*) FROM users) AS allTime,
             COUNT(*) AS total,
             COALESCE(SUM(CASE WHEN referred_by_id IS NOT NULL THEN 1 ELSE 0 END), 0) AS referral,
             COALESCE(SUM(CASE WHEN registration_completed_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS completed
      FROM users WHERE registered_at >= ${range.fromSec} AND registered_at <= ${range.toSec}
    `),
    retentionRows(range),
    db.get(sql`
      SELECT
        (SELECT COUNT(*) FROM users WHERE last_seen_at >= ${range.fromSec} AND last_seen_at <= ${range.toSec}) AS activeUsers,
        (SELECT COUNT(*) FROM queue_entries WHERE status = 'waiting' AND expires_at > ${range.nowSec}) AS activeSearchers,
        (SELECT COUNT(*) FROM chats WHERE status = 'active') AS activeChats,
        (SELECT COUNT(DISTINCT id) FROM users WHERE last_seen_at >= ${range.toSec - 86400} AND last_seen_at <= ${range.toSec}) AS dau,
        (SELECT COUNT(DISTINCT id) FROM users WHERE last_seen_at >= ${range.toSec - 604800} AND last_seen_at <= ${range.toSec}) AS wau,
        (SELECT COUNT(DISTINCT id) FROM users WHERE last_seen_at >= ${range.toSec - 2592000} AND last_seen_at <= ${range.toSec}) AS mau
    `),
    db.get(sql`
      SELECT
        (SELECT COUNT(*) FROM payments WHERE created_at >= ${range.fromSec} AND created_at <= ${range.toSec} AND status IN ('succeeded', 'refunded')) AS purchases,
        (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE created_at >= ${range.fromSec} AND created_at <= ${range.toSec} AND status IN ('succeeded', 'refunded')) AS grossStars,
        (SELECT COUNT(*) FROM refunds WHERE requested_at >= ${range.fromSec} AND requested_at <= ${range.toSec} AND status = 'completed') AS refunds,
        (SELECT COALESCE(SUM(p.amount), 0) FROM refunds r INNER JOIN payments p ON p.id = r.payment_id WHERE r.requested_at >= ${range.fromSec} AND r.requested_at <= ${range.toSec} AND r.status = 'completed') AS refundStars,
        (SELECT COALESCE(SUM(amount), 0) FROM coin_transactions WHERE created_at >= ${range.fromSec} AND created_at <= ${range.toSec} AND amount > 0) AS issuedCoins,
        (SELECT COALESCE(SUM(ABS(amount)), 0) FROM coin_transactions WHERE created_at >= ${range.fromSec} AND created_at <= ${range.toSec} AND amount < 0) AS consumedCoins,
        (SELECT COALESCE(SUM(amount), 0) FROM coin_transactions WHERE created_at >= ${range.fromSec} AND created_at <= ${range.toSec} AND amount > 0 AND tx_type IN ('registration_bonus', 'daily_bonus', 'birthday_reward', 'referral_reward', 'daily_question', 'ad_gift', 'superadmin_free_coins', 'superadmin_free_gift')) AS freeCoins,
        (SELECT COALESCE(SUM(amount), 0) FROM coin_transactions WHERE created_at >= ${range.fromSec} AND created_at <= ${range.toSec} AND amount > 0 AND tx_type IN ('star_purchase', 'gift_coins_received')) AS paidCoins
    `),
    db.get(sql`
      SELECT
        (SELECT COUNT(*) FROM task_runs WHERE started_at >= ${range.fromSec} AND started_at <= ${range.toSec} AND status = 'failed') AS failedTasks,
        (SELECT COUNT(*) FROM outbound_messages WHERE status IN ('processing', 'sending') AND (lease_until IS NULL OR lease_until < ${range.nowSec})) AS stuckOutbox,
        (SELECT COUNT(*) FROM outbound_messages WHERE status = 'ambiguous' AND created_at >= ${range.fromSec} AND created_at <= ${range.toSec}) AS ambiguousOutbox,
        (SELECT COUNT(*) FROM outbound_messages WHERE status = 'dead_letter' AND created_at >= ${range.fromSec} AND created_at <= ${range.toSec}) AS deadOutbox,
        (SELECT COUNT(*) FROM broadcast_campaigns WHERE status = 'failed' AND created_at >= ${range.fromSec} AND created_at <= ${range.toSec}) AS failedBroadcasts,
        (SELECT COUNT(*) FROM security_events WHERE severity = 'error' AND created_at >= ${range.fromSec} AND created_at <= ${range.toSec}) AS apiOrDatabaseErrors
    `),
    medianMatchWaiting(range),
    funnel(range),
    advertising(range),
  ]);

  const events = groupEvents(eventData);
  const grossStars = number(economy?.grossStars);
  const refundStars = number(economy?.refundStars);
  const retention = retentionData.map((row) => {
    const ratio = (numerator, denominator) => number(denominator) > 0
      ? number(numerator) / number(denominator) : null;
    return {
      day: row.cohortDay,
      cohort: number(row.cohort),
      day1: ratio(row.day1, row.day1Eligible),
      day7: ratio(row.day7, row.day7Eligible),
      day30: ratio(row.day30, row.day30Eligible),
    };
  });
  const averageWaiting = events.match_found?.count
    ? events.match_found.valueSum / events.match_found.count : null;

  return {
    range: { from: range.fromDay, to: range.toDay },
    acquisition: {
      totalRegistrations: number(registration?.total),
      referralRegistrations: number(registration?.referral),
      completedRegistrations: number(registration?.completed),
      completionRate: number(registration?.total) ? number(registration?.completed) / number(registration?.total) : 0,
      daily: retention.map((row) => ({ day: row.day, registrations: row.cohort })),
    },
    activity: {
      activeUsers: number(activity?.activeUsers),
      activeSearchers: number(activity?.activeSearchers),
      activeChats: number(activity?.activeChats),
      successfulMatches: events.match_found?.count ?? 0,
      dau: number(activity?.dau),
      wau: number(activity?.wau),
      mau: number(activity?.mau),
    },
    retention,
    funnel: funnelData,
    advertising: ads,
    matchmaking: {
      searchesStarted: events.search_started?.count ?? 0,
      successfulMatches: events.match_found?.count ?? 0,
      cancelledSearches: events.search_cancelled?.count ?? 0,
      expiredSearches: events.search_expired?.count ?? 0,
      abandonedSearches: events.search_abandoned?.count ?? 0,
      cancellationRate: events.search_started?.count ? (events.search_cancelled?.count ?? 0) / events.search_started.count : 0,
      averageWaitingSeconds: averageWaiting,
      medianWaitingSeconds: medianWaiting,
      matchSuccessRate: events.search_started?.count ? (events.match_found?.count ?? 0) / events.search_started.count : 0,
      failedMatchmakingAttempts: events.match_rejected?.count ?? 0,
    },
    economy: {
      grossStars,
      successfulPurchases: number(economy?.purchases),
      refundCount: number(economy?.refunds),
      refundStars,
      netStars: grossStars - refundStars,
      coinIssuance: number(economy?.issuedCoins),
      coinConsumption: number(economy?.consumedCoins),
      freePromotionalCoinIssuance: number(economy?.freeCoins),
      paidCoinIssuance: number(economy?.paidCoins),
    },
    reliability: {
      failedTasks: number(reliability?.failedTasks),
      stuckOutboxRecords: number(reliability?.stuckOutbox),
      ambiguousOutboxRecords: number(reliability?.ambiguousOutbox),
      deadLetterOutboxRecords: number(reliability?.deadOutbox),
      broadcastFailures: number(reliability?.failedBroadcasts),
      telegramApiOrDatabaseErrors: number(reliability?.apiOrDatabaseErrors),
    },
    events,
  };
}
