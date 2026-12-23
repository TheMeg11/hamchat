import { db } from 'sdk';
import { eq, and, desc } from 'sdk/db';
import {
  adCampaigns, memberProfiles, coinTransactions, bans, reports, adminNotes, adminTags,
  payments, refWalletTxns, userPins, violationLogs, withdrawalRequests,
} from '../schema.js';
import { requireEndpointAdmin, getAdminRole, can } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { loadTarget, userBriefs } from '../lib/adminOps.js';
import { listProfileMedia } from '../lib/profile.js';

export default endpoint('getUserDetail', async (input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'users.view');
  const user = await loadTarget(input?.userId);
  const userId = user.id;
  const seesCoins = can(admin, 'economy.view') || can(admin, 'users.coins');
  const seesPayments = can(admin, 'payments.view');
  const seesReports = can(admin, 'reports.view');
  const seesModeration = can(admin, 'moderation.manage');
  const byUser = (table, limit) => db.select().from(table).where(eq(table.userId, userId)).orderBy(desc(table.createdAt)).limit(limit).all();

  const [profile, txns, userBans, received, sent, notes, tags, userPayments, wallet, withdrawals, violations, pin, adminRole, activeChat, media] = await Promise.all([
    db.select().from(memberProfiles).where(eq(memberProfiles.userId, userId)).get(),
    seesCoins ? byUser(coinTransactions, 40) : [],
    byUser(bans, 10),
    seesReports ? db.select().from(reports).where(eq(reports.reportedId, userId)).orderBy(desc(reports.createdAt)).limit(15).all() : [],
    seesReports ? db.select().from(reports).where(eq(reports.reporterId, userId)).orderBy(desc(reports.createdAt)).limit(15).all() : [],
    byUser(adminNotes, 20),
    db.select().from(adminTags).where(eq(adminTags.userId, userId)).all(),
    seesPayments ? byUser(payments, 20) : [],
    seesCoins ? byUser(refWalletTxns, 20) : [],
    can(admin, 'withdrawals.manage') ? byUser(withdrawalRequests, 10) : [],
    seesModeration ? byUser(violationLogs, 15) : [],
    db.select({ id: userPins.id }).from(userPins).where(and(eq(userPins.userId, userId), eq(userPins.adminTgId, admin.tgId))).get(),
    getAdminRole(user.tgId),
    db.get("SELECT id FROM chats WHERE status = 'active' AND (user_a_id = :uid OR user_b_id = :uid) LIMIT 1", { ':uid': userId }),
    listProfileMedia(userId),
  ]);
  const referrer = user.referredById ? (await userBriefs([user.referredById]))[user.referredById] ?? null : null;

  const adCampaign = user.adCampaignId
    ? await db.select({ id: adCampaigns.id, code: adCampaigns.code }).from(adCampaigns).where(eq(adCampaigns.id, user.adCampaignId)).get() ?? null : null;

  // Never expose internal state blobs unnecessarily
  const { state: _state, ...safeUser } = user;
  return {
    user: safeUser,
    profile: profile ?? null,
    media: media.map(({ kind, fileId }) => ({ kind, fileId })),
    adminRole,
    pinned: Boolean(pin),
    referrer,
    adCampaign,
    activeChatId: activeChat?.id ?? null,
    coinTransactions: txns,
    walletTransactions: wallet,
    bans: userBans,
    reportsReceived: received,
    reportsSent: sent,
    violations,
    withdrawals: withdrawals.map(({ destFull: _hidden, ...w }) => w),
    notes,
    tags: tags.map((t) => t.tag),
    payments: userPayments,
  };
});
