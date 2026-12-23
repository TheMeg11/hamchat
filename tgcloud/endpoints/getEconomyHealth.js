import { db } from 'sdk';
import { requireEndpointAdmin, getEconomyHealthSummary } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';

export default endpoint('getEconomyHealth', async (_input, ctx) => {
  await requireEndpointAdmin(ctx, 'economy.view');
  const [summary, topHolders, topReferrers] = await Promise.all([
    getEconomyHealthSummary(),
    db.all('SELECT id, display_name AS displayName, public_id AS publicId, coin_balance AS value FROM users WHERE coin_balance > 0 ORDER BY coin_balance DESC LIMIT 10'),
    db.all('SELECT id, display_name AS displayName, public_id AS publicId, referral_count AS value, ref_earned_total AS earned FROM users WHERE referral_count > 0 ORDER BY referral_count DESC LIMIT 10'),
  ]);
  return { ...summary, topHolders, topReferrers };
});
