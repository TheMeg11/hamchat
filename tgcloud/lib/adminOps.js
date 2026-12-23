// Shared administrator operations used by the Mini App endpoints and /admin.
import { db, EndpointError } from 'sdk';
import { eq, and } from 'sdk/db';
import { users, bans, memberNotices, memberProfiles } from '../schema.js';
import { audited, logAudit } from './adminCore.js';
import { creditCoins, debitCoins } from './economy.js';
import { grantPeriod } from './entitlements.js';
import { liveTime, tr } from './i18n.js';
import { enqueueOutbound, sendText } from './outbox.js';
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

// What a member is told after an administrator changed something of theirs. No
// reason, no name of the administrator, nothing internal.
const CHANGE_TEXT = {
  coins_added: 'change_coins_added', coins_removed: 'change_coins_removed',
  vip_added: 'change_vip_added', vip_removed: 'change_vip_removed',
  pass_added: 'change_pass_added', pass_removed: 'change_pass_removed',
};

// Sent only after the change succeeded, and once per operation: the row is the
// claim, so a repeated confirmation finds it and reports the first delivery.
export async function notifyChange(user, kind, opKey, params) {
  try {
    const [notice] = await db.insert(memberNotices).values({ opKey: `${kind}:${opKey}`, userId: user.id, kind })
      .onConflictDoNothing({ target: memberNotices.opKey }).returning();
    if (!notice) {
      const earlier = await db.select().from(memberNotices).where(eq(memberNotices.opKey, `${kind}:${opKey}`)).get();
      return { status: earlier?.status ?? 'pending' };
    }
    const status = await deliverChange(user, kind, params);
    await db.update(memberNotices).set({ status, updatedAt: nowDate() }).where(eq(memberNotices.id, notice.id)).run();
    return { status };
  } catch (error) {
    // The change itself stands; only the notice is missing.
    console.warn('notifyChange failed:', kind, error?.message);
    return { status: 'failed' };
  }
}

async function deliverChange(user, kind, { until, ...params }) {
  if (user.botBlocked) return 'blocked';
  const text = tr(user.language, CHANGE_TEXT[kind], { ...params, ...(until ? { until: liveTime(user.language, until) } : {}) });
  try {
    const result = await sendText(user.tgId, text, { parse_mode: 'HTML' });
    return result?.blocked ? 'blocked' : result?.queued ? 'queued' : 'sent';
  } catch (error) {
    // Telegram refused with a server error: nothing was delivered, the outbox tries again.
    if (Number(error?.code) >= 500) {
      await enqueueOutbound(user.tgId, 'sendMessage', { chat_id: user.tgId, text, parse_mode: 'HTML' }, { delaySec: 30, lastError: `http ${error.code}` });
      return 'queued';
    }
    return 'failed';
  }
}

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
  const { grant, current } = await grantPreview(target, kind, days);
  return await audited(admin, days ? 'users.benefit_granted' : 'users.benefit_revoked', {
    targetType: 'user', targetId: target.id, detail: { kind, days, reason }, correlationId: opKey,
  }, async () => {
    const { duplicate, until } = await grantPeriod(target.id, grant.sku, days, `admin:${opKey}`);
    const notice = await notifyChange(target, days ? `${kind}_added` : `${kind}_removed`, opKey, { days, until });
    return { ok: true, duplicate, until: days ? until : null, notice, audit: { before: { until: unixOrNull(current) }, after: { until: days ? unixOrNull(until) : null } } };
  });
}

const unixOrNull = (date) => (date ? Math.floor(date.getTime() / 1000) : null);

// The one way an administrator changes coins, from the panel and from /admin.
export async function adjustCoins(admin, target, delta, reason, opKey) {
  return await audited(admin, 'users.coins_adjusted', {
    targetType: 'user', targetId: target.id, detail: { delta, reason }, correlationId: opKey,
  }, async () => {
    const options = { note: `${admin.tgId}: ${reason}`.slice(0, 200), reference: `admadj:${opKey}` };
    const res = delta > 0
      ? await creditCoins(target.id, delta, 'admin_adjust', options)
      : await debitCoins(target.id, -delta, 'admin_adjust', { ...options, applyFeePolicy: false });
    if (!res.ok) return res;
    const notice = await notifyChange(target, delta > 0 ? 'coins_added' : 'coins_removed', opKey, { amount: Math.abs(delta), balance: res.balance });
    return { ok: true, balance: res.balance, duplicate: Boolean(res.duplicate), notice, audit: { before: { balance: res.balance - delta }, after: { balance: res.balance } } };
  });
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
