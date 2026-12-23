// Scheduled every minute: bounded maintenance, matchmaking, timeout recovery,
// and promotion of queued/running broadcasts. No in-memory timers are used.
import { db, tasks } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { bans, broadcastCampaigns, gameInvites, reconnectRequests } from '../schema.js';
import { enforceSearchTimeouts, recoverMatching, runMatchCycle } from '../lib/matching.js';
import { enforceIdleChats } from '../lib/chat.js';
import { expireBan } from '../lib/users.js';
import { finishQuotes } from '../lib/commerce.js';
import { resumeDeletions } from '../lib/deletion.js';
import { finishPayments } from '../lib/economy.js';
import { finishGrants } from '../lib/entitlements.js';
import { finishWithdrawals } from '../lib/refWallet.js';
import { expireReconnect } from '../lib/reconnect.js';
import { matchHooks } from '../lib/randomChat.js';
import { greetBirthdays } from '../lib/birthdayGifts.js';
import { sendInactiveReminders } from '../lib/reminders.js';
import { isStaging, restoreInProgress } from '../lib/restore.js';
import { nowDate } from '../lib/text.js';
import { withTaskObservability, recoverStaleTaskRuns } from '../lib/taskObservability.js';

async function tick() {
  // While a restore replaces the tables nothing else may read or write them.
  if (await restoreInProgress()) return { ok: true, skipped: true };
  const nowSec = Math.floor(Date.now() / 1000);
  const expiredBans = await db.select().from(bans)
    .where(and(eq(bans.active, true), sql`${bans.expiresAt} IS NOT NULL AND ${bans.expiresAt} <= ${nowSec}`))
    .limit(20).all();
  for (const ban of expiredBans) {
    await expireBan(ban);
  }
  await db.update(gameInvites).set({ status: 'expired' })
    .where(and(eq(gameInvites.status, 'open'), sql`${gameInvites.expiresAt} <= ${nowSec}`)).run();
  const expiredReconnects = await db.select().from(reconnectRequests)
    .where(and(eq(reconnectRequests.status, 'pending'), sql`${reconnectRequests.expiresAt} <= ${nowSec}`)).limit(20).all();
  for (const request of expiredReconnects) await expireReconnect(request);

  await recoverMatching(matchHooks);
  await enforceSearchTimeouts(matchHooks);
  await runMatchCycle({ maxPairs: 60, ...matchHooks });
  await finishPayments();
  await finishQuotes();
  await finishGrants();
  await finishWithdrawals();
  await resumeDeletions();
  // A restored copy holds real people; it must not write to them on its own.
  const staging = await isStaging();
  if (!staging) {
    await greetBirthdays();
    await sendInactiveReminders();
  }
  await enforceIdleChats();
  await recoverStaleTaskRuns();

  if (staging) return { ok: true };
  await db.update(broadcastCampaigns).set({ status: 'queued', updatedAt: nowDate() })
    .where(and(
      eq(broadcastCampaigns.status, 'scheduled'),
      sql`${broadcastCampaigns.scheduledAt} IS NOT NULL AND ${broadcastCampaigns.scheduledAt} <= ${nowSec}`,
    )).run();
  // Running campaigns are re-enqueued as a recovery fallback. Recipient leases
  // make duplicate task execution safe; queued campaigns are included too.
  const dueBroadcasts = await db.select({ id: broadcastCampaigns.id }).from(broadcastCampaigns)
    .where(sql`${broadcastCampaigns.status} IN ('queued', 'running')`).limit(3).all();
  for (const broadcast of dueBroadcasts) {
    try {
      await tasks.enqueue('runBroadcast', { campaignId: broadcast.id }, { delay: 1 });
    } catch (error) {
      console.warn('enqueue runBroadcast skipped:', broadcast.id, error?.message);
    }
  }
  return { ok: true };
}

export default async function (_input, _ctx) {
  return await withTaskObservability('maintenanceTick', tick);
}
