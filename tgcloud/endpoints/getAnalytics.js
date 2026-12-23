import { requireEndpointAdmin } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { getAnalyticsMetrics } from '../lib/analytics.js';
import { clampInt } from '../lib/validators.js';

export default endpoint('getAnalytics', async (input, ctx) => {
  await requireEndpointAdmin(ctx, 'economy.view');
  const days = clampInt(input?.days, 1, 90, 30);
  const to = new Date();
  const from = new Date(to.getTime() - (days - 1) * 86400000);
  return await getAnalyticsMetrics({ from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) });
});
