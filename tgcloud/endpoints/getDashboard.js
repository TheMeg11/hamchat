import { db } from 'sdk';
import { eq, sql } from 'sdk/db';
import { adminNotifications, outboundMessages, refunds, supportTickets } from '../schema.js';
import { requireEndpointAdmin, getDashboardStats, getDashboardTrends, can } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { getBotUsername, getSetting } from '../lib/config.js';

export default endpoint('getDashboard', async (_input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'dashboard.view');
  const [stats, trends, app, botUsername, openTickets, unreadAlerts, stuckOutbox, refundsToReview] = await Promise.all([
    getDashboardStats(),
    getDashboardTrends(14),
    getSetting('app'),
    getBotUsername(),
    db.$count(supportTickets, eq(supportTickets.status, 'open')),
    db.$count(adminNotifications, eq(adminNotifications.read, false)),
    db.$count(outboundMessages, sql`${outboundMessages.status} IN ('ambiguous', 'dead_letter', 'failed')`),
    db.$count(refunds, eq(refunds.ambiguous, true)),
  ]);
  if (!can(admin, 'economy.view')) {
    stats.economy = null;
    trends.stars = null;
  }
  // Sidebar counters are limited to what this role may open.
  const badges = {
    reports: can(admin, 'reports.view') ? stats.moderation.pendingReports : 0,
    support: can(admin, 'support.view') ? openTickets : 0,
    withdrawals: can(admin, 'withdrawals.manage') ? (stats.economy?.pendingWithdrawals ?? 0) : 0,
    payments: can(admin, 'payments.view') ? refundsToReview : 0,
    system: can(admin, 'monitoring.view') ? unreadAlerts : 0,
  };
  return {
    me: { tgId: admin.tgId, name: admin.user.first_name ?? '', username: admin.user.username ?? null },
    role: admin.role,
    permissions: admin.permissions,
    stats,
    trends,
    badges,
    alerts: {
      maintenance: Boolean(app?.maintenanceMode),
      registrationsClosed: app?.allowNewRegistrations === false,
      stuckOutbox: can(admin, 'monitoring.view') ? stuckOutbox : 0,
    },
    botUsername,
  };
});
