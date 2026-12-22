// Scheduled task (every minute UTC): lightweight matchmaking, timeouts, ban expiry,
// and promotion/enqueueing of scheduled or queued broadcast campaigns.
import { db, tasks } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { bans, users, broadcastCampaigns, gameInvites, reconnectRequests } from '../schema.js';
import { runMatchCycle, enforceSearchTimeouts } from '../lib/matching.js';
import { enforceIdleChats } from '../lib/chat.js';
import { nowDate } from '../lib/text.js';

export default async function (_input, _ctx) {
  const nowSec = Math.floor(Date.now() / 1000);

  // 1) Expire temporary bans
  const expiredBans = await db.select().from(bans)
    .where(and(eq(bans.active, true), sql`${bans.expiresAt} IS NOT NULL AND ${bans.expiresAt} <= ${nowSec}`))
    .limit(20)
    .all();
  for (const ban of expiredBans) {
    await db.update(bans).set({ active: false, revokedAt: nowDate() }).where(eq(bans.id, ban.id)).run();
    await db.update(users).set({ status: 'active' }).where(eq(users.id, ban.userId)).run();
  }

  // 2) Expire stale game invites & reconnect requests
  await db.update(gameInvites)
    .set({ status: 'expired' })
    .where(and(eq(gameInvites.status, 'open'), sql`${gameInvites.expiresAt} <= ${nowSec}`))
    .run();
  await db.update(reconnectRequests)
    .set({ status: 'expired' })
    .where(and(eq(reconnectRequests.status, 'pending'), sql`${reconnectRequests.expiresAt} <= ${nowSec}`))
    .run();

  // 3) Matchmaking + search/idle timeouts (kept bounded per run)
  await runMatchCycle({ maxPairs: 6 });
  await enforceSearchTimeouts();
  await enforceIdleChats();

  // 4) Promote due scheduled broadcasts and enqueue any queued campaigns (max 3 per tick)
  await db.update(broadcastCampaigns)
    .set({ status: 'queued' })
    .where(and(
      eq(broadcastCampaigns.status, 'scheduled'),
      sql`${broadcastCampaigns.scheduledAt} IS NOT NULL AND ${broadcastCampaigns.scheduledAt} <= ${nowSec}`,
    ))
    .run();

  const dueBroadcasts = await db.select({ id: broadcastCampaigns.id })
    .from(broadcastCampaigns)
    .where(eq(broadcastCampaigns.status, 'queued'))
    .limit(3)
    .all();

  for (const b of dueBroadcasts) {
    try {
      await tasks.enqueue('runBroadcast', { campaignId: b.id }, { delay: 1 });
    } catch (e) {
      console.warn('enqueue runBroadcast skipped:', b.id, e?.message);
    }
  }
}
