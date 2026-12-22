// Recipient-leased, resumable broadcast runner. Campaign and recipient rows are
// durable; a retry never assumes that an ambiguous Telegram response was unsent.
import { api, db, tasks, BotApiError } from 'sdk';
import { eq, and, or, asc, sql } from 'sdk/db';
import { broadcastCampaigns, broadcastRecipients, users } from '../schema.js';
import { listBroadcastAudienceIds, countBroadcastAudience } from '../lib/adminCore.js';
import { markUserBlocked } from '../lib/outbox.js';
import { nowDate, addSeconds } from '../lib/text.js';
import { withTaskObservability } from '../lib/taskObservability.js';
import { recordAnalyticsEvent } from '../lib/analytics.js';

const BATCH_SIZE = 15;
const LEASE_SEC = 60;
const MAX_ATTEMPTS = 5;

function unix(date) { return Math.floor(date.getTime() / 1000); }
function staleLease(row, nowSec) {
  return row.status === 'processing' && (!row.leaseUntil || unix(row.leaseUntil) <= nowSec);
}

async function refreshCounts(campaignId) {
  const counts = await db.get(sql`
    SELECT
      SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
      SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) AS blocked,
      SUM(CASE WHEN status = 'ambiguous' THEN 1 ELSE 0 END) AS ambiguous,
      SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled
    FROM broadcast_recipients WHERE campaign_id = ${Number(campaignId)}
  `);
  const summary = {
    sent: Number(counts?.sent ?? 0),
    failed: Number(counts?.failed ?? 0),
    blocked: Number(counts?.blocked ?? 0),
    ambiguous: Number(counts?.ambiguous ?? 0),
    cancelled: Number(counts?.cancelled ?? 0),
  };
  await db.update(broadcastCampaigns).set({
    sentCount: summary.sent,
    failedCount: summary.failed,
    blockedCount: summary.blocked,
    ambiguousCount: summary.ambiguous,
    updatedAt: nowDate(),
  }).where(eq(broadcastCampaigns.id, Number(campaignId))).run();
  return summary;
}

async function seedAudience(campaign) {
  const targets = await listBroadcastAudienceIds(campaign.audience, {
    afterUserId: campaign.cursorUserId,
    limit: BATCH_SIZE * 2,
  });
  for (const target of targets) {
    await db.insert(broadcastRecipients).values({
      campaignId: campaign.id, userId: target.id, status: 'pending',
      maxAttempts: MAX_ATTEMPTS, nextAttemptAt: nowDate(),
    }).onConflictDoNothing({ target: [broadcastRecipients.campaignId, broadcastRecipients.userId] }).run();
  }
  if (targets.length) {
    const cursor = Math.max(...targets.map((target) => Number(target.id)));
    await db.update(broadcastCampaigns).set({ cursorUserId: cursor, updatedAt: nowDate() })
      .where(eq(broadcastCampaigns.id, campaign.id)).run();
    campaign.cursorUserId = cursor;
  }
  return targets.length;
}

async function actionableRecipients(campaignId, nowSec) {
  return await db.select().from(broadcastRecipients)
    .where(and(
      eq(broadcastRecipients.campaignId, Number(campaignId)),
      or(
        and(sql`${broadcastRecipients.status} IN ('pending', 'retryable')`, sql`${broadcastRecipients.nextAttemptAt} <= ${nowSec}`, eq(broadcastRecipients.ambiguous, false)),
        and(eq(broadcastRecipients.status, 'processing'), sql`(${broadcastRecipients.leaseUntil} IS NULL OR ${broadcastRecipients.leaseUntil} <= ${nowSec})`, eq(broadcastRecipients.apiAttempted, false), eq(broadcastRecipients.ambiguous, false)),
      ),
    ))
    .orderBy(asc(broadcastRecipients.id)).limit(BATCH_SIZE).all();
}

async function claimRecipient(row, now) {
  const nowSec = unix(now);
  const [claimed] = await db.update(broadcastRecipients).set({
    status: 'processing', attempts: row.attempts + 1,
    leaseUntil: addSeconds(now, LEASE_SEC), updatedAt: now,
    apiAttempted: false, ambiguous: false,
  }).where(and(
    eq(broadcastRecipients.id, row.id),
    eq(broadcastRecipients.attempts, row.attempts),
    or(
      and(sql`${broadcastRecipients.status} IN ('pending', 'retryable')`, sql`${broadcastRecipients.nextAttemptAt} <= ${nowSec}`, eq(broadcastRecipients.ambiguous, false)),
      and(eq(broadcastRecipients.status, 'processing'), sql`(${broadcastRecipients.leaseUntil} IS NULL OR ${broadcastRecipients.leaseUntil} <= ${nowSec})`, eq(broadcastRecipients.apiAttempted, false), eq(broadcastRecipients.ambiguous, false)),
    ),
  )).returning();
  return claimed ?? null;
}

async function finishRecipient(row, values) {
  await db.update(broadcastRecipients).set({ ...values, updatedAt: nowDate() })
    .where(and(
      eq(broadcastRecipients.id, row.id),
      eq(broadcastRecipients.status, 'processing'),
      eq(broadcastRecipients.attempts, row.attempts),
    )).run();
}

async function markRecipientAttemptStarted(row) {
  const [started] = await db.update(broadcastRecipients).set({ apiAttempted: true, updatedAt: nowDate() })
    .where(and(
      eq(broadcastRecipients.id, row.id), eq(broadcastRecipients.status, 'processing'),
      eq(broadcastRecipients.attempts, row.attempts), eq(broadcastRecipients.apiAttempted, false),
    )).returning({ id: broadcastRecipients.id });
  return Boolean(started);
}

async function recoverStaleRecipients(campaignId, nowSec) {
  const stale = await db.select().from(broadcastRecipients).where(and(
    eq(broadcastRecipients.campaignId, Number(campaignId)), eq(broadcastRecipients.status, 'processing'),
    sql`(${broadcastRecipients.leaseUntil} IS NULL OR ${broadcastRecipients.leaseUntil} <= ${nowSec})`,
    eq(broadcastRecipients.apiAttempted, true),
  )).limit(BATCH_SIZE).all();
  let recovered = 0;
  for (const row of stale) {
    const [updated] = await db.update(broadcastRecipients).set({
      status: 'ambiguous', leaseUntil: null, ambiguous: true,
      lastError: 'Telegram outcome unknown after worker interruption; manual reconciliation required',
      updatedAt: nowDate(),
    }).where(and(
      eq(broadcastRecipients.id, row.id), eq(broadcastRecipients.status, 'processing'),
      eq(broadcastRecipients.attempts, row.attempts),
    )).returning({ id: broadcastRecipients.id });
    if (updated) {
      recovered++;
      await recordAnalyticsEvent('broadcast_failed', {
        at: nowDate(), metadata: { campaignId, ambiguous: true, recovery: 'manual' },
        dedupeKey: `broadcaststale:${row.id}:${row.attempts}`,
      }).catch(() => {});
    }
  }
  return recovered;
}

async function deliver(campaign, target) {
  if (campaign.kind === 'forward' && campaign.sourceChatId && campaign.sourceMessageId) {
    if (campaign.withAttribution) {
      try {
        return await api.forwardMessage({
          chat_id: Number(target.tgId), from_chat_id: Number(campaign.sourceChatId), message_id: Number(campaign.sourceMessageId),
        });
      } catch (error) {
        // A deleted source can be recovered from the stored copy only when one
        // exists; otherwise the recipient is marked failed, not silently sent.
        if (campaign.mediaFileId) {
          const { sendMedia } = await import('../lib/outbox.js');
          return await sendMedia(target.tgId, campaign.kind === 'text' ? 'document' : campaign.kind, campaign.mediaFileId, {
            caption: campaign.textContent || undefined, bulk: true, queueOnThrottle: false,
          });
        }
        throw error;
      }
    }
    return await api.copyMessage({
      chat_id: Number(target.tgId), from_chat_id: Number(campaign.sourceChatId), message_id: Number(campaign.sourceMessageId),
    });
  }
  if (campaign.mediaFileId && campaign.kind !== 'text') {
    const { sendMedia } = await import('../lib/outbox.js');
    return await sendMedia(target.tgId, campaign.kind, campaign.mediaFileId, {
      caption: campaign.textContent || undefined, bulk: true, queueOnThrottle: false,
    });
  }
  const { sendText } = await import('../lib/outbox.js');
  return await sendText(target.tgId, campaign.textContent ?? '', { bulk: true, queueOnThrottle: false });
}

async function hasProcessing(campaignId) {
  return await db.select({ id: broadcastRecipients.id }).from(broadcastRecipients)
    .where(and(eq(broadcastRecipients.campaignId, campaignId), eq(broadcastRecipients.status, 'processing'), eq(broadcastRecipients.ambiguous, false))).get();
}

async function hasActionable(campaignId, nowSec) {
  return await db.select({ id: broadcastRecipients.id }).from(broadcastRecipients)
    .where(and(
      eq(broadcastRecipients.campaignId, Number(campaignId)),
      or(
        and(sql`${broadcastRecipients.status} IN ('pending', 'retryable')`, sql`${broadcastRecipients.nextAttemptAt} <= ${nowSec}`, eq(broadcastRecipients.ambiguous, false)),
        and(eq(broadcastRecipients.status, 'processing'), eq(broadcastRecipients.ambiguous, false)),
      ),
    )).get();
}

async function nextRetryDelay(campaignId, nowSec) {
  const row = await db.select({ nextAttemptAt: broadcastRecipients.nextAttemptAt }).from(broadcastRecipients)
    .where(and(eq(broadcastRecipients.campaignId, Number(campaignId)), sql`${broadcastRecipients.status} IN ('pending', 'retryable')`, eq(broadcastRecipients.ambiguous, false)))
    .orderBy(asc(broadcastRecipients.nextAttemptAt)).get();
  if (!row) return 2;
  return Math.max(1, unix(row.nextAttemptAt) - nowSec + 1);
}

async function run(input, ctx) {
  const campaignId = Number(input?.campaignId);
  if (!campaignId) return { ok: false, reason: 'INVALID_CAMPAIGN' };
  let campaign = await db.select().from(broadcastCampaigns).where(eq(broadcastCampaigns.id, campaignId)).get();
  if (!campaign || ['cancelled', 'completed', 'failed'].includes(campaign.status)) return { ok: true, duplicate: true };
  if (campaign.status === 'scheduled' && campaign.scheduledAt && campaign.scheduledAt.getTime() > Date.now()) {
    return { ok: true, waitingForSchedule: true };
  }
  if (campaign.status === 'queued' || campaign.status === 'scheduled') {
    await db.update(broadcastCampaigns).set({ status: 'running', startedAt: campaign.startedAt ?? nowDate(), updatedAt: nowDate() })
      .where(and(eq(broadcastCampaigns.id, campaignId), sql`${broadcastCampaigns.status} IN ('queued', 'scheduled')`)).run();
    campaign = await db.select().from(broadcastCampaigns).where(eq(broadcastCampaigns.id, campaignId)).get();
    if (!campaign || campaign.status === 'cancelled') return { ok: true, duplicate: true };
  }
  if (!campaign.totalTarget) {
    const totalTarget = await countBroadcastAudience(campaign.audience);
    await db.update(broadcastCampaigns).set({ totalTarget }).where(eq(broadcastCampaigns.id, campaignId)).run();
    campaign.totalTarget = totalTarget;
  }

  const now = nowDate();
  const nowSec = unix(now);
  await recoverStaleRecipients(campaignId, nowSec);
  let recipients = await actionableRecipients(campaignId, nowSec);
  if (!recipients.length && !await hasProcessing(campaignId)) {
    await seedAudience(campaign);
    recipients = await actionableRecipients(campaignId, nowSec);
  }
  if (!recipients.length) {
    const moreAudience = await listBroadcastAudienceIds(campaign.audience, { afterUserId: campaign.cursorUserId, limit: 1 });
    const processing = await hasProcessing(campaignId);
    const actionable = await hasActionable(campaignId, nowSec);
    if (!processing && !actionable && !moreAudience.length) {
      const summary = await refreshCounts(campaignId);
      if (summary.ambiguous > 0) {
        await db.update(broadcastCampaigns).set({
          status: 'failed', finishedAt: nowDate(), updatedAt: nowDate(),
          lastError: 'One or more Telegram outcomes are ambiguous; manual recipient reconciliation required',
        }).where(eq(broadcastCampaigns.id, campaignId)).run();
        return { ok: true, needsReview: true, ambiguousCount: summary.ambiguous };
      }
      await db.update(broadcastCampaigns).set({ status: 'completed', finishedAt: nowDate(), updatedAt: nowDate(), lastError: null })
        .where(eq(broadcastCampaigns.id, campaignId)).run();
      return { ok: true, completed: true };
    }
    const nextName = ctx?.task?.name || 'runBroadcast';
    await tasks.enqueue(nextName, { campaignId }, { delay: processing ? 2 : await nextRetryDelay(campaignId, nowSec) });
    return { ok: true, waitingForLease: Boolean(processing), retryDelay: processing ? 2 : await nextRetryDelay(campaignId, nowSec) };
  }

  let retryDelay = 0;
  for (const candidate of recipients) {
    campaign = await db.select().from(broadcastCampaigns).where(eq(broadcastCampaigns.id, campaignId)).get();
    if (!campaign || campaign.status === 'cancelled') break;
    const row = await claimRecipient(candidate, now);
    if (!row) continue;
    const target = await db.select().from(users).where(eq(users.id, row.userId)).get();
    if (!target) {
      await finishRecipient(row, { status: 'failed', lastError: 'Recipient not found', leaseUntil: null, apiAttempted: false });
      continue;
    }
    // Check cancellation before recording the external-attempt boundary. If a
    // canceller wins first, markRecipientAttemptStarted cannot revive the row.
    const latest = await db.select({ status: broadcastCampaigns.status }).from(broadcastCampaigns).where(eq(broadcastCampaigns.id, campaignId)).get();
    if (latest?.status === 'cancelled') {
      await finishRecipient(row, { status: 'cancelled', leaseUntil: null, apiAttempted: false });
      break;
    }
    if (!await markRecipientAttemptStarted(row)) continue;
    // Cancellation may have arrived after the attempt flag but before the API
    // call. A canceller marks such a row ambiguous; never overwrite that state.
    const latestRecipient = await db.select({ status: broadcastRecipients.status }).from(broadcastRecipients)
      .where(eq(broadcastRecipients.id, row.id)).get();
    if (latestRecipient?.status !== 'processing') continue;
    try {
      const result = await deliver(campaign, target);
      if (result?.blocked) {
        await markUserBlocked(target.tgId);
        await finishRecipient(row, { status: 'blocked', lastError: '403 blocked', leaseUntil: null, apiAttempted: false, ambiguous: false });
      } else {
        await finishRecipient(row, { status: 'sent', sentAt: nowDate(), leaseUntil: null, lastError: null, apiAttempted: false, ambiguous: false });
      }
    } catch (error) {
      const botError = error instanceof BotApiError || typeof error?.code === 'number';
      if (botError && error.code === 403) {
        await markUserBlocked(target.tgId);
        await finishRecipient(row, { status: 'blocked', lastError: '403 blocked', leaseUntil: null, apiAttempted: false, ambiguous: false });
      } else if (botError && error.code === 429) {
        const attempts = row.attempts;
        const canRetry = attempts < Math.max(1, row.maxAttempts || MAX_ATTEMPTS);
        retryDelay = Math.max(2, Number(error.parameters?.retry_after ?? 5));
        await finishRecipient(row, canRetry ? {
          status: 'retryable', nextAttemptAt: addSeconds(nowDate(), retryDelay), leaseUntil: null,
          lastError: `429 retry_after=${retryDelay}`, apiAttempted: false, ambiguous: false,
        } : {
          status: 'failed', leaseUntil: null, lastError: '429 retry limit exhausted', apiAttempted: false, ambiguous: false,
        });
        if (canRetry) break;
      } else if (botError && error.code >= 400 && error.code < 500) {
        await finishRecipient(row, { status: 'failed', leaseUntil: null, lastError: String(error.message).slice(0, 300), apiAttempted: false, ambiguous: false });
      } else {
        // Unknown and 5xx responses are explicitly ambiguous. They remain for
        // administrator reconciliation and are never automatically resent.
        await finishRecipient(row, {
          status: 'ambiguous', lastError: String(error?.message ?? error).slice(0, 300),
          leaseUntil: null, apiAttempted: true, ambiguous: true,
        });
        await recordAnalyticsEvent('broadcast_failed', {
          at: nowDate(), metadata: { campaignId, ambiguous: true }, dedupeKey: `broadcastambiguous:${row.id}:${row.attempts}`,
        }).catch(() => {});
      }
    }
  }
  await refreshCounts(campaignId);
  if (campaign?.status !== 'cancelled') {
    const nextName = ctx?.task?.name || 'runBroadcast';
    await tasks.enqueue(nextName, { campaignId }, { delay: retryDelay || await nextRetryDelay(campaignId, nowSec) });
  }
  return { ok: true, batch: recipients.length, retryDelay };
}

export default async function (input, ctx) {
  return await withTaskObservability('runBroadcast', () => run(input, ctx));
}

export async function cancelBroadcast(campaignId, adminTgId) {
  const [campaign] = await db.update(broadcastCampaigns).set({
    status: 'cancelled', cancelledByTgId: Number(adminTgId), cancelledAt: nowDate(), updatedAt: nowDate(),
  }).where(and(
    eq(broadcastCampaigns.id, Number(campaignId)),
    sql`${broadcastCampaigns.status} IN ('queued', 'scheduled', 'running')`,
  )).returning();
  if (!campaign) return { ok: false, reason: 'NOT_CANCELLABLE' };
  // Pending/retryable rows and claims that have not reached Telegram can be
  // cancelled outright. Once apiAttempted is true, the network outcome is not
  // knowable locally; retain an explicit review state instead of losing it.
  await db.update(broadcastRecipients).set({
    status: 'cancelled', leaseUntil: null, updatedAt: nowDate(),
  }).where(and(
    eq(broadcastRecipients.campaignId, campaign.id),
    or(
      sql`${broadcastRecipients.status} IN ('pending', 'retryable')`,
      and(eq(broadcastRecipients.status, 'processing'), eq(broadcastRecipients.apiAttempted, false)),
    ),
  )).run();
  await db.update(broadcastRecipients).set({
    status: 'ambiguous', ambiguous: true, leaseUntil: null,
    lastError: 'Campaign cancelled while a Telegram attempt was in flight; recipient review required',
    updatedAt: nowDate(),
  }).where(and(
    eq(broadcastRecipients.campaignId, campaign.id),
    eq(broadcastRecipients.status, 'processing'),
    eq(broadcastRecipients.apiAttempted, true),
  )).run();
  await refreshCounts(campaign.id);
  return { ok: true, campaign };
}
