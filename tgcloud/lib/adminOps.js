// Shared administrator operations used by the Mini App endpoints and /admin.
import { db, EndpointError } from 'sdk';
import { eq, and } from 'sdk/db';
import { users, bans, memberProfiles, memberGrants } from '../schema.js';
import { logAudit } from './adminCore.js';
import { sendText } from './outbox.js';
import { applyBan, sanctionBlock } from './sanctions.js';
import { addSeconds, newToken, nowDate } from './text.js';

const NOTICES = {
  ban: {
    fa: (p) => `🚫 حسابت ${p.hours ? `${p.hours} ساعت` : 'برای همیشه'} مسدود شد.\nدلیل: ${p.reason}`,
    en: (p) => `🚫 Your account has been banned ${p.hours ? `for ${p.hours} hours` : 'permanently'}.\nReason: ${p.reason}`,
    ru: (p) => `🚫 Твой аккаунт заблокирован ${p.hours ? `на ${p.hours} ч.` : 'навсегда'}.\nПричина: ${p.reason}`,
  },
  unban: {
    fa: () => '✅ مسدودی حسابت برداشته شد. خوش برگشتی!',
    en: () => '✅ Your account is no longer banned. Welcome back!',
    ru: () => '✅ Блокировка снята. С возвращением!',
  },
  message: {
    fa: (p) => `📩 پیام مدیریت هم‌چت:\n\n${p.body}`,
    en: (p) => `📩 Message from HamChat team:\n\n${p.body}`,
    ru: (p) => `📩 Сообщение от команды HamChat:\n\n${p.body}`,
  },
  withdrawal_paid: {
    fa: (p) => `✅ برداشت ${p.amount} تومانیت پرداخت شد.${p.tracking ? `\nکد پیگیری: ${p.tracking}` : ''}`,
    en: (p) => `✅ Your withdrawal of ${p.amount} Toman was paid.${p.tracking ? `\nTracking code: ${p.tracking}` : ''}`,
    ru: (p) => `✅ Вывод ${p.amount} туманов выполнен.${p.tracking ? `\nКод: ${p.tracking}` : ''}`,
  },
  withdrawal_rejected: {
    fa: (p) => `⚠️ درخواست برداشت ${p.amount} تومانیت رد شد و پولش به کیف پولت برگشت.\nدلیل: ${p.reason}`,
    en: (p) => `⚠️ Your withdrawal of ${p.amount} Toman was rejected and the amount returned to your wallet.\nReason: ${p.reason}`,
    ru: (p) => `⚠️ Вывод ${p.amount} туманов отклонён, сумма возвращена в кошелёк.\nПричина: ${p.reason}`,
  },
};

// Best effort: a failed notice never undoes the operation it describes.
export async function notifyUser(user, key, params = {}) {
  if (!user || user.botBlocked) return { delivered: false, reason: 'BOT_BLOCKED' };
  try {
    const result = await sendText(user.tgId, (NOTICES[key][user.language] ?? NOTICES[key].fa)(params));
    return result?.blocked ? { delivered: false, reason: 'BOT_BLOCKED' } : { delivered: true, queued: Boolean(result?.queued) };
  } catch (error) {
    console.warn('notifyUser failed:', key, user.id, error?.message);
    return { delivered: false, reason: 'SEND_FAILED' };
  }
}

export async function loadTarget(userId) {
  const id = Number(userId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new EndpointError('Valid userId required', { code: 'INVALID_USER_ID' });
  const user = await db.select().from(users).where(eq(users.id, id)).get();
  if (!user) throw new EndpointError('User not found', { code: 'NOT_FOUND' });
  return user;
}

// Mandatory reason for every money-affecting operation.
export function requireReason(value) {
  const reason = String(value ?? '').trim().slice(0, 300);
  if (reason.length < 3) throw new EndpointError('A reason of at least 3 characters is required', { code: 'REASON_REQUIRED' });
  return reason;
}

// Client-generated key that makes a repeated confirm (double tap, retry after a
// lost response) resolve to the first execution.
export function operationKey(value) {
  const key = String(value ?? '').trim();
  return /^[A-Za-z0-9_-]{8,64}$/.test(key) ? key : newToken(10);
}

export async function banUser(admin, target, { hours = 0, reason }) {
  const blocked = await sanctionBlock(target, admin.role);
  if (blocked) return { ok: false, reason: blocked };
  const { chatsClosed } = await applyBan(target, { hours, reason, createdById: admin.tgId });
  const notice = await notifyUser(target, 'ban', { hours, reason });
  await logAudit(admin.tgId, admin.role, 'users.banned', 'user', String(target.id), { hours, reason, chatsClosed });
  return { ok: true, status: 'banned', notice };
}

export async function unbanUser(admin, target, { reason = null } = {}) {
  await db.update(bans).set({ active: false, revokedAt: nowDate() })
    .where(and(eq(bans.userId, target.id), eq(bans.active, true))).run();
  await db.update(users).set({ status: 'active' }).where(and(eq(users.id, target.id), eq(users.status, 'banned'))).run();
  const notice = await notifyUser(target, 'unban');
  await logAudit(admin.tgId, admin.role, 'users.unbanned', 'user', String(target.id), reason ? { reason } : null);
  return { ok: true, status: 'active', notice };
}

const GRANTS = {
  vip: { field: 'vipUntil', sku: 'vip30' },
  pass: { field: 'messagePassUntil', sku: 'msg_pass7' },
};

export async function grantPreview(target, kind, days) {
  const grant = GRANTS[kind];
  if (!grant) throw new EndpointError('Unknown grant kind', { code: 'INVALID_GRANT' });
  if (!Number.isSafeInteger(days) || days < 0 || days > 3650) throw new EndpointError('Invalid duration', { code: 'INVALID_DAYS' });
  const profile = await db.select().from(memberProfiles).where(eq(memberProfiles.userId, target.id)).get();
  const now = nowDate();
  const current = profile?.[grant.field] && profile[grant.field].getTime() > now.getTime() ? profile[grant.field] : null;
  // days = 0 revokes the benefit.
  return { grant, profile, current, next: days ? addSeconds(current ?? now, days * 86400) : null };
}

export async function applyGrant(admin, target, kind, days, reason, opKey) {
  const { grant, profile, next } = await grantPreview(target, kind, days);
  const now = nowDate();
  const inserted = await db.insert(memberGrants).values({
    userId: target.id, sku: grant.sku, purchaseId: `admin:${opKey}`, expiresAt: next ?? now,
  }).onConflictDoNothing({ target: memberGrants.purchaseId }).returning({ id: memberGrants.id });
  if (!inserted.length) return { ok: true, duplicate: true, until: profile?.[grant.field] ?? null };
  if (profile) {
    await db.update(memberProfiles).set({ [grant.field]: next, updatedAt: now }).where(eq(memberProfiles.userId, target.id)).run();
  } else {
    await db.insert(memberProfiles).values({ userId: target.id, [grant.field]: next }).run();
  }
  await logAudit(admin.tgId, admin.role, days ? 'users.benefit_granted' : 'users.benefit_revoked', 'user', String(target.id), { kind, days, reason });
  return { ok: true, until: next };
}

export async function userBriefs(ids) {
  const out = {};
  for (const id of new Set(ids.map(Number).filter((n) => n > 0))) {
    const row = await db.select({
      id: users.id, tgId: users.tgId, publicId: users.publicId, displayName: users.displayName, username: users.username, status: users.status,
    }).from(users).where(eq(users.id, id)).get();
    if (row) out[id] = row;
  }
  return out;
}
