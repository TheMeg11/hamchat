import { db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { botAdmins, rolePermissions } from '../schema.js';
import { requireOwner, logAudit, logSecurityEvent } from '../lib/adminCore.js';
import { ADMIN_ROLES, ASSIGNABLE_PERMISSIONS, ROLE_DEFAULT_PERMISSIONS, getOwnerIds, getWebAppUrl } from '../lib/config.js';
import { inline, webAppBtn } from '../lib/keyboards.js';
import { sendText } from '../lib/outbox.js';
import { resolveUser } from '../lib/users.js';

const ROLE_FA = { senior_admin: 'مدیر ارشد', moderator: 'ناظر', support: 'پشتیبان' };

async function findAdmin(id) {
  const row = await db.select().from(botAdmins).where(eq(botAdmins.id, Number(id))).get();
  if (!row) throw new EndpointError('Admin not found', { code: 'NOT_FOUND' });
  return row;
}

function requireRole(value) {
  const role = String(value ?? '');
  if (!ADMIN_ROLES.includes(role)) throw new EndpointError('Unknown role', { code: 'INVALID_ROLE' });
  return role;
}

export default async function (input, ctx) {
  const admin = await requireOwner(ctx);
  const action = String(input?.action ?? '');

  if (action === 'add') {
    const role = requireRole(input?.role);
    const raw = String(input?.user ?? '').trim();
    const target = await resolveUser(raw);
    // Accounts that never started the bot can still be added by numeric Telegram ID.
    const tgId = target?.tgId ?? (/^\d{5,15}$/.test(raw) ? Number(raw) : null);
    if (!tgId) throw new EndpointError('User not found', { code: 'USER_NOT_FOUND' });
    if ((await getOwnerIds()).includes(Number(tgId))) throw new EndpointError('Already an owner', { code: 'TARGET_IS_OWNER' });
    const note = String(input?.note ?? '').trim().slice(0, 120) || null;
    const values = { role, note, active: true, addedById: admin.tgId };
    await db.insert(botAdmins).values({ tgId: Number(tgId), ...values }).onConflictDoUpdate({ target: botAdmins.tgId, set: values }).run();
    await logAudit(admin.tgId, admin.role, 'admins.added', 'admin', String(tgId), { role });
    await logSecurityEvent('admin_added', 'warn', admin.tgId, { tgId: Number(tgId), role });
    const url = await getWebAppUrl();
    const notified = await sendText(tgId, `🛡 شما به‌عنوان «${ROLE_FA[role]}» به تیم مدیریت هم‌چت اضافه شدید.\nبرای شروع دستور /admin را بفرستید.`,
      url.startsWith('https://') ? { reply_markup: inline([[webAppBtn('باز کردن پنل', url)]]) } : {})
      .then((r) => !r?.blocked).catch(() => false);
    return { ok: true, tgId: Number(tgId), notified };
  }

  if (action === 'update') {
    const row = await findAdmin(input?.id);
    const changes = {};
    if (input.role !== undefined) changes.role = requireRole(input.role);
    if (input.active !== undefined) changes.active = Boolean(input.active);
    if (input.note !== undefined) changes.note = String(input.note ?? '').trim().slice(0, 120) || null;
    if (!Object.keys(changes).length) throw new EndpointError('Nothing to update', { code: 'INVALID_INPUT' });
    await db.update(botAdmins).set(changes).where(eq(botAdmins.id, row.id)).run();
    await logAudit(admin.tgId, admin.role, 'admins.updated', 'admin', String(row.tgId), { changes, previous: { role: row.role, active: row.active } });
    return { ok: true };
  }

  if (action === 'remove') {
    const row = await findAdmin(input?.id);
    await db.delete(botAdmins).where(eq(botAdmins.id, row.id)).run();
    await logAudit(admin.tgId, admin.role, 'admins.removed', 'admin', String(row.tgId), { role: row.role });
    await logSecurityEvent('admin_removed', 'warn', admin.tgId, { tgId: row.tgId, role: row.role });
    return { ok: true };
  }

  if (action === 'set_permissions') {
    const role = requireRole(input?.role);
    const requested = input?.reset ? ROLE_DEFAULT_PERMISSIONS[role] : input?.permissions;
    if (!Array.isArray(requested)) throw new EndpointError('Permissions required', { code: 'INVALID_INPUT' });
    // dashboard.view is what lets a role open the panel at all.
    const permissions = [...new Set(['dashboard.view', ...requested.filter((p) => ASSIGNABLE_PERMISSIONS.includes(p))])];
    await db.insert(rolePermissions).values({ role, permissions })
      .onConflictDoUpdate({ target: rolePermissions.role, set: { permissions } }).run();
    await logAudit(admin.tgId, admin.role, 'admins.permissions_updated', 'role', role, { permissions });
    return { ok: true, role, permissions };
  }
  throw new EndpointError('Unsupported action', { code: 'INVALID_ACTION' });
}
