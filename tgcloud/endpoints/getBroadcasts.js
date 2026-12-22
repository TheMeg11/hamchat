import { db } from 'sdk';
import { desc } from 'sdk/db';
import { broadcastCampaigns } from '../schema.js';
import { requireEndpointAdmin } from '../lib/adminCore.js';
import { AUDIENCE_LABELS } from '../lib/config.js';

export default async function (_input, ctx) {
  await requireEndpointAdmin(ctx, 'broadcast.send');
  const items = await db.select().from(broadcastCampaigns)
    .orderBy(desc(broadcastCampaigns.createdAt))
    .limit(30)
    .all();
  return { items, audiences: AUDIENCE_LABELS };
}
