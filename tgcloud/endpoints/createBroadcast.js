import { db, tasks, EndpointError } from 'sdk';
import { broadcastCampaigns } from '../schema.js';
import { requireEndpointAdmin, countBroadcastAudience, logAudit } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { AUDIENCE_LABELS } from '../lib/config.js';
import { toDate } from '../lib/text.js';
import { looksLikeFileId } from '../lib/validators.js';

export default endpoint('createBroadcast', async (input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'broadcast.send');
  const audience = String(input?.audience ?? 'all');
  if (!(audience in AUDIENCE_LABELS)) {
    throw new EndpointError('Invalid audience segment', { code: 'INVALID_AUDIENCE' });
  }
  const textContent = String(input?.text ?? '').trim();
  const mediaFileId = input?.mediaFileId ? String(input.mediaFileId).trim() : null;
  if (mediaFileId && !looksLikeFileId(mediaFileId)) throw new EndpointError('Invalid media file', { code: 'INVALID_MEDIA' });
  // Telegram captions are limited to 1024 characters.
  if ((!textContent && !mediaFileId) || textContent.length > (mediaFileId ? 1024 : 4000)) {
    throw new EndpointError('Message text length is invalid', { code: 'INVALID_TEXT' });
  }
  const scheduledAt = input?.scheduledAt ? toDate(input.scheduledAt) : null;
  if (input?.scheduledAt && !(scheduledAt?.getTime() > Date.now())) {
    throw new EndpointError('Schedule must be in the future', { code: 'INVALID_SCHEDULE' });
  }
  const totalTarget = await countBroadcastAudience(audience);

  const [campaign] = await db.insert(broadcastCampaigns).values({
    createdByTgId: admin.tgId,
    audience,
    kind: mediaFileId ? 'photo' : 'text',
    textContent: textContent || null,
    mediaFileId,
    status: scheduledAt ? 'scheduled' : 'queued',
    scheduledAt,
    totalTarget,
    cursorUserId: 0,
  }).returning();

  await logAudit(admin.tgId, admin.role, 'broadcast.created', 'broadcast', String(campaign.id), {
    audience,
    totalTarget,
    scheduledAt: scheduledAt ? scheduledAt.toISOString() : null,
  });

  if (campaign.status === 'queued') {
    try {
      await tasks.enqueue('runBroadcast', { campaignId: campaign.id }, { delay: 1 });
    } catch {
      // maintenanceTick will pick up queued campaigns automatically
    }
  }
  return { ok: true, campaign };
});
