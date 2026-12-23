import { db } from 'sdk';
import { eq, sql } from 'sdk/db';
import { abuseStates, adminNotifications, outboundMessages, refunds, supportTickets } from '../schema.js';
import { requireEndpointAdmin, getDashboardStats, getDashboardTrends, can } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { getBotUsername, getSetting } from '../lib/config.js';

export default endpoint('getDashboard', async (_input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'dashboard.view');
  const [stats, trends, app, botUsername, openTickets, unreadAlerts, stuckOutbox, refundsToReview, toReview, spam] = await Promise.all([
    getDashboardStats(),
    getDashboardTrends(14),
    getSetting('app'),
    getBotUsername(),
    db.$count(supportTickets, eq(supportTickets.status, 'open')),
    db.$count(adminNotifications, eq(adminNotifications.read, false)),
    db.$count(outboundMessages, sql`${outboundMessages.status} IN ('ambiguous', 'dead_letter', 'failed')`),
    db.$count(refunds, eq(refunds.ambiguous, true)),
    db.get(`SELECT COUNT(*) AS n FROM users u WHERE u.status = 'active' AND u.registration_completed_at IS NOT NULL AND ((COALESCE(u.bio, '') <> '' AND u.bio_status = 'pending')
            OR EXISTS (SELECT 1 FROM profile_media p WHERE p.user_id = u.id AND p.review_status = 'pending'))`),
    db.$count(abuseStates, eq(abuseStates.level, 4)),
  ]);
  if (!can(admin, 'economy.view')) {
    stats.economy = null;
    trends.stars = null;
  }
  // Sidebar counters are limited to what this role may open.
  const badges = {
    reports: can(admin, 'reports.view') ? stats.moderation.pendingReports : 0,
    profiles: can(admin, 'moderation.manage') ? Number(toReview?.n ?? 0) : 0,
    spam: can(admin, 'moderation.manage') ? spam : 0,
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
