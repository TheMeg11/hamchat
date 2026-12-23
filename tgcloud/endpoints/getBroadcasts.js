import { db } from 'sdk';
import { desc } from 'sdk/db';
import { broadcastCampaigns } from '../schema.js';
import { requireEndpointAdmin, countBroadcastAudience } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { AUDIENCE_LABELS } from '../lib/config.js';
import { clampInt } from '../lib/validators.js';

export default endpoint('getBroadcasts', async (input, ctx) => {
  await requireEndpointAdmin(ctx, 'broadcast.send');
  const page = clampInt(input?.page, 1, 500, 1);
  const pageSize = 15;
  const [items, total] = await Promise.all([
    db.select().from(broadcastCampaigns).orderBy(desc(broadcastCampaigns.createdAt), desc(broadcastCampaigns.id))
      .limit(pageSize).offset((page - 1) * pageSize).all(),
    db.$count(broadcastCampaigns),
  ]);
  const audienceCounts = {};
  if (input?.withCounts) {
    for (const key of Object.keys(AUDIENCE_LABELS)) audienceCounts[key] = await countBroadcastAudience(key);
  }
  return { items, total, page, pageSize, audiences: AUDIENCE_LABELS, audienceCounts };
});
