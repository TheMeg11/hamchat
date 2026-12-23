import { EndpointError } from 'sdk';
import { clearAbuse } from '../lib/abuse.js';
import { audited, requireEndpointAdmin } from '../lib/adminCore.js';
import { loadTarget } from '../lib/adminOps.js';
import { endpoint } from '../lib/endpoint.js';
import { reviewProfile } from '../lib/profileReview.js';

// action: review (photos, videos, bio) | clear_spam (score back to zero)
export default endpoint('reviewProfile', async (input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'moderation.manage');
  const target = await loadTarget(input?.userId);
  const about = { targetType: 'user', targetId: String(target.id) };
  if (input?.action === 'clear_spam') {
    return await audited(admin, 'moderation.spam_cleared', about, async () => {
      const row = await clearAbuse(target.id);
      return { ok: true, audit: { before: row ? { score: row.score, level: row.level } : null, after: { score: 0 } } };
    });
  }
  const media = Array.isArray(input?.media) ? input.media.slice(0, 10) : [];
  const bio = input?.bio && typeof input.bio === 'object' ? input.bio : null;
  if ((!media.length && !bio) || [...media, ...(bio ? [bio] : [])].some((item) => typeof item?.ok !== 'boolean')) {
    throw new EndpointError('Nothing to decide', { code: 'INVALID_INPUT' });
  }
  return await audited(admin, 'moderation.profile_reviewed', about, async () => {
    const done = await reviewProfile(target, { media, bio });
    return { ok: true, ...done, audit: { detail: done } };
  });
});
