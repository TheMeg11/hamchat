// Admin authorization, RBAC, audit logging, dashboard metrics & economy health.
import { db, EndpointError } from 'sdk';
import { eq, and, gte, desc, sql } from 'sdk/db';
import {
  users,
  botAdmins,
  rolePermissions,
  auditLogs,
  securityEvents,
  chats,
  queueEntries,
  reports,
  payments,
  coinTransactions,
  memberProfiles,
  broadcastCampaigns,
  withdrawalRequests,
} from '../schema.js';
import { ROLE_DEFAULT_PERMISSIONS, OWNER_ONLY_PERMISSIONS, getOwnerIds } from './config.js';
import { allowAction } from './rateGate.js';
import { addSeconds, newToken, nowDate } from './text.js';

const grantable = (permissions) => permissions.filter((p) => p !== '*' && !OWNER_ONLY_PERMISSIONS.includes(p));

// Role and effective permissions of an active admin; null for everybody else.
export async function getAdminAccess(tgId) {
  const num = Number(tgId);
  if (!Number.isSafeInteger(num) || num <= 0) return null;
  if ((await getOwnerIds()).includes(num)) return { role: 'owner', permissions: ['*'] };
  const row = await db.select().from(botAdmins)
    .where(and(eq(botAdmins.tgId, num), eq(botAdmins.active, true))).get();
  return row ? { role: row.role, permissions: await getAdminPermissions(row) } : null;
}

// The admin's own list when the owner customised it, otherwise the role's.
export async function getAdminPermissions(row) {
  return Array.isArray(row.permissions) ? grantable(row.permissions) : await getRolePermissions(row.role);
}

export async function getAdminRole(tgId) {
  return (await getAdminAccess(tgId))?.role ?? null;
}

export async function getRolePermissions(role) {
  if (!role) return [];
  if (role === 'owner') return ['*'];
  const row = await db.select().from(rolePermissions).where(eq(rolePermissions.role, role)).get();
  const permissions = Array.isArray(row?.permissions) ? row.permissions : (ROLE_DEFAULT_PERMISSIONS[role] ?? []);
  return grantable(permissions);
}

export async function hasPermission(tgId, permission) {
  const access = await getAdminAccess(tgId);
  return Boolean(access) && can(access, permission);
}

// Endpoint auth helper: relies strictly on Telegram's verified ctx.initData.user
export async function requireEndpointAdmin(ctx, permission = 'dashboard.view') {
  const tgUser = ctx?.initData?.user;
  if (!tgUser?.id) {
    throw new EndpointError('Verified Telegram user required', { code: 'UNAUTHORIZED' });
  }
  const access = await getAdminAccess(tgUser.id);
  if (!access) {
    throw new EndpointError('Admin access required', { code: 'FORBIDDEN' });
  }
  if (!can(access, permission)) {
    // One record a minute per admin and permission shows the attempt without flooding.
    if (await allowAction(`denied:${permission}`, tgUser.id, 1, 60)) {
      await logAudit(tgUser.id, access.role, 'access.denied', 'permission', permission, null, { result: 'denied' });
    }
    throw new EndpointError('Missing required permission', { code: 'FORBIDDEN', permission });
  }
  return { tgId: Number(tgUser.id), ...access, user: tgUser };
}

// Owner-only operations: private conversations, Stars refunds, admin management.
export async function requireOwner(ctx) {
  const admin = await requireEndpointAdmin(ctx, 'dashboard.view');
  if (admin.role !== 'owner') throw new EndpointError('Owner access required', { code: 'OWNER_ONLY' });
  return admin;
}

export function can(admin, permission) {
  return admin.permissions.includes('*') || admin.permissions.includes(permission);
}

// The audit log is append-only: nothing in the bot updates or removes a row
// (scripts/check.mjs enforces that), with one exception, the removal of personal
// details when a member is deleted for good (deletion.js).
//
// Fail-closed variant: throws when the record cannot be written, so nothing
// that must be traceable (private chats, money) ever happens without a trace.
export async function logAuditStrict(actorTgId, actorRole, action, targetType = null, targetId = null, detail = null, extra = {}) {
  await db.insert(auditLogs).values({
    actorTgId: actorTgId ? Number(actorTgId) : null,
    actorRole,
    action,
    targetType,
    targetId: targetId != null ? String(targetId) : null,
    detail,
    before: extra.before ?? null,
    after: extra.after ?? null,
    result: extra.result ?? 'ok',
    correlationId: extra.correlationId ?? newToken(6),
    createdAt: nowDate(),
  }).run();
}

// Runs a sensitive operation between two records with one correlation id:
// "started", without which nothing happens, and the outcome. A crash leaves the
// first one alone, which is itself the information. `work` returns the result of
// the operation, optionally with `audit: { before, after, detail }`.
export async function audited(admin, action, { targetType = null, targetId = null, detail = null, correlationId = newToken(6) }, work) {
  const write = (extra, more = null) => logAuditStrict(admin.tgId, admin.role, action, targetType, targetId, { ...detail, ...more }, { ...extra, correlationId });
  await write({ result: 'started' });
  const close = (extra, more) => write(extra, more).catch((error) => console.error('audit outcome not written:', action, correlationId, error?.message));
  try {
    const { audit = {}, ...result } = await work(correlationId);
    const failed = result.ok === false;
    await close({ result: failed ? 'failed' : 'ok', before: audit.before, after: audit.after },
      { ...audit.detail, ...(failed ? { code: result.reason } : {}), ...(result.duplicate ? { duplicate: true } : {}) });
    return { ...result, correlationId };
  } catch (error) {
    // Codes only: messages of unexpected errors may contain values.
    await close({ result: 'failed' }, { code: String(error?.code ?? error?.parameters?.code ?? 'INTERNAL_ERROR').slice(0, 60) });
    if (error && typeof error === 'object') error.audited = true;
    throw error;
  }
}

export async function logAudit(actorTgId, actorRole, action, targetType = null, targetId = null, detail = null, extra = {}) {
  try {
    await logAuditStrict(actorTgId, actorRole ?? null, action, targetType, targetId, detail, extra);
  } catch (e) {
    console.warn('logAudit failed:', e?.message);
  }
}

export async function logSecurityEvent(kind, severity = 'info', actorTgId = null, detail = null) {
  try {
    await db.insert(securityEvents).values({
      kind,
      severity,
      actorTgId: actorTgId ? Number(actorTgId) : null,
      detail,
      createdAt: nowDate(),
    }).run();
  } catch (e) {
    console.warn('logSecurityEvent failed:', e?.message);
  }
}

export async function getDashboardStats() {
  const now = nowDate();
  const d24 = Math.floor(addSeconds(now, -86400).getTime() / 1000);
  const d7 = Math.floor(addSeconds(now, -7 * 86400).getTime() / 1000);
  const d30 = Math.floor(addSeconds(now, -30 * 86400).getTime() / 1000);

  const [
    totalUsers,
    bannedUsers,
    queueSize,
    activeChats,
    pendingReports,
    pendingWithdrawals,
    activeBroadcasts,
  ] = await Promise.all([
    db.$count(users),
    db.$count(users, eq(users.status, 'banned')),
    db.$count(queueEntries, sql`${queueEntries.status} IN ('waiting', 'matching')`),
    db.$count(chats, eq(chats.status, 'active')),
    db.$count(reports, eq(reports.status, 'pending')),
    db.$count(withdrawalRequests, eq(withdrawalRequests.status, 'pending')),
    db.$count(broadcastCampaigns, eq(broadcastCampaigns.status, 'running')),
  ]);

  const aggUsers = await db.get(sql`
    SELECT
      SUM(CASE WHEN accepted_rules_at IS NULL OR age < 18 OR gender = '' THEN 1 ELSE 0 END) AS incomplete,
      SUM(CASE WHEN registered_at >= ${d24} THEN 1 ELSE 0 END) AS new24h,
      SUM(CASE WHEN registered_at >= ${d7} THEN 1 ELSE 0 END) AS new7d,
      SUM(CASE WHEN registered_at >= ${d30} THEN 1 ELSE 0 END) AS new30d,
      SUM(CASE WHEN last_seen_at >= ${d24} THEN 1 ELSE 0 END) AS dau,
      SUM(CASE WHEN last_seen_at >= ${d7} THEN 1 ELSE 0 END) AS wau,
      SUM(CASE WHEN last_seen_at >= ${d30} THEN 1 ELSE 0 END) AS mau,
      COALESCE(SUM(coin_balance), 0) AS totalCoins
    FROM users
  `);

  const rev = await db.get(sql`
    SELECT
      COUNT(*) AS paymentCount,
      COALESCE(SUM(amount), 0) AS starsTotal,
      COALESCE(SUM(CASE WHEN created_at >= ${d30} THEN amount ELSE 0 END), 0) AS stars30d
    FROM payments
    WHERE status = 'succeeded'
  `);

  const activeVip = await db.get(sql`
    SELECT COUNT(*) AS cnt FROM member_profiles WHERE vip_until > ${Math.floor(now.getTime() / 1000)}
  `);

  return {
    users: {
      total: totalUsers,
      banned: bannedUsers,
      incomplete: Number(aggUsers?.incomplete ?? 0),
      new24h: Number(aggUsers?.new24h ?? 0),
      new7d: Number(aggUsers?.new7d ?? 0),
      new30d: Number(aggUsers?.new30d ?? 0),
      dau: Number(aggUsers?.dau ?? 0),
      wau: Number(aggUsers?.wau ?? 0),
      mau: Number(aggUsers?.mau ?? 0),
      vip: Number(activeVip?.cnt ?? 0),
    },
    chats: {
      active: activeChats,
      queue: queueSize,
    },
    moderation: {
      pendingReports,
    },
    economy: {
      totalCoins: Number(aggUsers?.totalCoins ?? 0),
      starsTotal: Number(rev?.starsTotal ?? 0),
      stars30d: Number(rev?.stars30d ?? 0),
      paymentCount: Number(rev?.paymentCount ?? 0),
      pendingWithdrawals,
    },
    broadcasts: {
      running: activeBroadcasts,
    },
  };
}

// Fourteen UTC days ending today, zero-filled for charting.
export async function getDashboardTrends(days = 14) {
  const today = Math.floor(Date.now() / 86400000);
  const from = (today - days + 1) * 86400;
  const [regs, starts, stars] = await Promise.all([
    db.all(sql`SELECT CAST(registered_at / 86400 AS INTEGER) AS d, COUNT(*) AS v FROM users WHERE registered_at >= ${from} GROUP BY d`),
    db.all(sql`SELECT CAST(started_at / 86400 AS INTEGER) AS d, COUNT(*) AS v FROM chats WHERE started_at >= ${from} GROUP BY d`),
    db.all(sql`SELECT CAST(created_at / 86400 AS INTEGER) AS d, COALESCE(SUM(amount), 0) AS v FROM payments WHERE status = 'succeeded' AND created_at >= ${from} GROUP BY d`),
  ]);
  const series = (rows) => {
    const map = new Map(rows.map((r) => [Number(r.d), Number(r.v ?? 0)]));
    return Array.from({ length: days }, (_, i) => map.get(today - days + 1 + i) ?? 0);
  };
  return {
    days: Array.from({ length: days }, (_, i) => (today - days + 1 + i) * 86400),
    registrations: series(regs),
    chats: series(starts),
    stars: series(stars),
  };
}

export async function getEconomyHealthSummary() {
  const now = Math.floor(Date.now() / 1000);
  const d30 = now - 30 * 86400;

  const coinSupply = await db.get(sql`
    SELECT COALESCE(SUM(coin_balance), 0) AS circulating,
           COALESCE(SUM(ref_balance), 0) AS refLiabilityToman
    FROM users
  `);

  const flows = await db.all(sql`
    SELECT tx_type AS txType, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS sumAmount
    FROM coin_transactions
    WHERE created_at >= ${d30}
    GROUP BY tx_type
    ORDER BY ABS(SUM(amount)) DESC
    LIMIT 30
  `);

  const rev = await db.get(sql`
    SELECT COUNT(*) AS count, COALESCE(SUM(amount), 0) AS stars, COALESCE(SUM(coins), 0) AS coinsSold
    FROM payments
    WHERE status = 'succeeded' AND created_at >= ${d30}
  `);

  return {
    circulatingCoins: Number(coinSupply?.circulating ?? 0),
    refLiabilityToman: Number(coinSupply?.refLiabilityToman ?? 0),
    stars30d: Number(rev?.stars ?? 0),
    coinsSold30d: Number(rev?.coinsSold ?? 0),
    payments30d: Number(rev?.count ?? 0),
    flows30d: flows.map((r) => ({
      txType: r.txType,
      count: Number(r.count ?? 0),
      sumAmount: Number(r.sumAmount ?? 0),
    })),
    note: 'Virtual coins are never counted as real revenue; only settled Telegram Stars (XTR) payments are revenue.',
  };
}

export async function listBroadcastAudienceIds(audience, { afterUserId = 0, limit = 15 } = {}) {
  const now = Math.floor(Date.now() / 1000);
  if (audience === 'vip') {
    const rows = await db.all(sql`
      SELECT u.id AS id, u.tg_id AS tgId
      FROM users u
      INNER JOIN member_profiles p ON p.user_id = u.id
      WHERE u.status = 'active' AND u.bot_blocked = 0
        AND p.vip_until > ${now}
        AND u.id > ${Number(afterUserId)}
      ORDER BY u.id ASC
      LIMIT ${Number(limit)}
    `);
    return rows;
  }
  if (audience === 'non_vip') {
    const rows = await db.all(sql`
      SELECT u.id AS id, u.tg_id AS tgId
      FROM users u
      LEFT JOIN member_profiles p ON p.user_id = u.id
      WHERE u.status = 'active' AND u.bot_blocked = 0
        AND (p.vip_until IS NULL OR p.vip_until <= ${now})
        AND u.id > ${Number(afterUserId)}
      ORDER BY u.id ASC
      LIMIT ${Number(limit)}
    `);
    return rows;
  }
  let minReg = 0;
  if (audience === 'new_24h') minReg = now - 86400;
  else if (audience === 'new_7d') minReg = now - 7 * 86400;
  else if (audience === 'new_30d') minReg = now - 30 * 86400;

  if (minReg > 0) {
    return await db.all(sql`
      SELECT id, tg_id AS tgId
      FROM users
      WHERE status = 'active' AND bot_blocked = 0
        AND registered_at >= ${minReg}
        AND id > ${Number(afterUserId)}
      ORDER BY id ASC
      LIMIT ${Number(limit)}
    `);
  }
  return await db.all(sql`
    SELECT id, tg_id AS tgId
    FROM users
    WHERE status = 'active' AND bot_blocked = 0
      AND id > ${Number(afterUserId)}
    ORDER BY id ASC
    LIMIT ${Number(limit)}
  `);
}

export async function countBroadcastAudience(audience) {
  const now = Math.floor(Date.now() / 1000);
  if (audience === 'vip') {
    const r = await db.get(sql`
      SELECT COUNT(*) AS cnt FROM users u
      INNER JOIN member_profiles p ON p.user_id = u.id
      WHERE u.status = 'active' AND u.bot_blocked = 0 AND p.vip_until > ${now}
    `);
    return Number(r?.cnt ?? 0);
  }
  if (audience === 'non_vip') {
    const r = await db.get(sql`
      SELECT COUNT(*) AS cnt FROM users u
      LEFT JOIN member_profiles p ON p.user_id = u.id
      WHERE u.status = 'active' AND u.bot_blocked = 0 AND (p.vip_until IS NULL OR p.vip_until <= ${now})
    `);
    return Number(r?.cnt ?? 0);
  }
  let minReg = 0;
  if (audience === 'new_24h') minReg = now - 86400;
  else if (audience === 'new_7d') minReg = now - 7 * 86400;
  else if (audience === 'new_30d') minReg = now - 30 * 86400;
  if (minReg > 0) {
    const r = await db.get(sql`
      SELECT COUNT(*) AS cnt FROM users
      WHERE status = 'active' AND bot_blocked = 0 AND registered_at >= ${minReg}
    `);
    return Number(r?.cnt ?? 0);
  }
  const r = await db.get(sql`
    SELECT COUNT(*) AS cnt FROM users
    WHERE status = 'active' AND bot_blocked = 0
  `);
  return Number(r?.cnt ?? 0);
}
