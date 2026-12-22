import { requireEndpointAdmin, getDashboardStats } from '../lib/adminCore.js';

export default async function (_input, ctx) {
  const admin = await requireEndpointAdmin(ctx, 'dashboard.view');
  const stats = await getDashboardStats();
  return { role: admin.role, permissions: admin.permissions, stats };
}
