// Lightweight update deduplication via sdk/cache.
// Note: update_id === 0 is synthesized by `tgcloud run` payload-only invocations
// and must never be used as a durable dedup key.
import { cache } from 'sdk';

export async function claimUpdate(ctx) {
  const updateId = ctx?.update?.update_id;
  if (!Number.isInteger(updateId) || updateId <= 0) {
    return true;
  }
  return await cache.add(`upd:${updateId}`, 1, { ttl: 300 });
}
