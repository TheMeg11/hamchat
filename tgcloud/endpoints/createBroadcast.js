import { db, tasks, EndpointError } from 'sdk';
import { broadcastCampaigns } from '../schema.js';
import { requireEndpointAdmin, countBroadcastAudience, logAudit } from '../lib/adminCore.js';
import { AUDIENCE_LABELS } from '../lib/config.js';
import { toDate } from '../lib/text.js';

export default async function (input, ctx) {
  const admin = await requireEndpointAdmin(ctx, 'broadcast.send');
  const audience = String(input?.audience ?? 'all');
  if (!(audience in AUDIENCE_LABELS)) {
    throw new EndpointError('Invalid audience segment', { code: 'INVALID_AUDIENCE' });
  }
  const textContent = String(input?.text ?? '').trim();
  if (!textContent || textContent.length > 4000) {
    throw new EndpointError('Message text must be 1–4000 characters', { code: 'INVALID_TEXT' });
  }
  const scheduledAt = input?.scheduledAt ? toDate(input.scheduledAt) : null;
  const totalTarget = await countBroadcastAudience(audience);

  const [campaign] = await db.insert(broadcastCampaigns).values({
    createdByTgId: admin.tgId,
    audience,
    kind: 'text',
    textContent,
    status: scheduledAt && scheduledAt.getTime() > Date.now() ? 'scheduled' : 'queued',
    scheduledAt,
    totalTarget,
    cursorUserId: 0,
  }).returning();

  await logAudit(admin.tgId, admin.role, 'broadcast.created', 'broadcast', String(campaign.id), {
    audience,
    totalTarget,
  });

  if (campaign.status === 'queued') {
    try {
      await tasks.enqueue('runBroadcast', { campaignId: campaign.id }, { delay: 1 });
    } catch {
      // maintenanceTick will pick up queued campaigns automatically
    }
  }
  return { ok: true, campaign };
}
