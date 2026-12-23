// Campaign counters and cancellation, shared by the delivery task and the panel.
import { db } from 'sdk';
import { eq, and, or, sql } from 'sdk/db';
import { broadcastCampaigns, broadcastRecipients } from '../schema.js';
import { nowDate } from './text.js';

export async function refreshCounts(campaignId) {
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
