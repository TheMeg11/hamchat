import { requireEndpointAdmin, getEconomyHealthSummary } from '../lib/adminCore.js';

export default async function (_input, ctx) {
  await requireEndpointAdmin(ctx, 'economy.view');
  return await getEconomyHealthSummary();
}
