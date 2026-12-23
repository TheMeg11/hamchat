import { db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { botAdmins, rolePermissions } from '../schema.js';
import { getAdminPermissions, getRolePermissions, requireOwner, logAudit, logSecurityEvent } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { ADMIN_ROLES, ASSIGNABLE_PERMISSIONS, PERMISSION_NEEDS, ROLE_DEFAULT_PERMISSIONS, getOwnerIds, getWebAppUrl } from '../lib/config.js';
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

export default endpoint('manageAdmin', async (input, ctx) => {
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
    // Starts with the role's permissions; the owner then switches single ones.
    const values = { role, permissions: null, note, active: true, addedById: admin.tgId };
    const previous = await db.select().from(botAdmins).where(eq(botAdmins.tgId, Number(tgId))).get();
    const [saved] = await db.insert(botAdmins).values({ tgId: Number(tgId), ...values })
      .onConflictDoUpdate({ target: botAdmins.tgId, set: values }).returning({ id: botAdmins.id });
    await logAudit(admin.tgId, admin.role, 'admins.added', 'admin', String(tgId), null, {
      before: previous ? { role: previous.role, active: previous.active, permissions: previous.permissions } : null, after: { role, active: true },
    });
    await logSecurityEvent('admin_added', 'warn', admin.tgId, { tgId: Number(tgId), role });
    const url = await getWebAppUrl();
    const notified = await sendText(tgId, `🛡 شما به‌عنوان «${ROLE_FA[role]}» به تیم مدیریت هم‌چت اضافه شدید.\nبرای شروع دستور /admin را بفرستید.`,
      url.startsWith('https://') ? { reply_markup: inline([[webAppBtn('باز کردن پنل', url)]]) } : {})
      .then((r) => !r?.blocked).catch(() => false);
    return { ok: true, id: saved.id, tgId: Number(tgId), notified };
  }

  if (action === 'update') {
    const row = await findAdmin(input?.id);
    const changes = {};
    if (input.role !== undefined && requireRole(input.role) !== row.role) Object.assign(changes, { role: input.role, permissions: null });
    if (input.active !== undefined) changes.active = Boolean(input.active);
    if (input.note !== undefined) changes.note = String(input.note ?? '').trim().slice(0, 120) || null;
    if (!Object.keys(changes).length) throw new EndpointError('Nothing to update', { code: 'INVALID_INPUT' });
    await db.update(botAdmins).set(changes).where(eq(botAdmins.id, row.id)).run();
    await logAudit(admin.tgId, admin.role, 'admins.updated', 'admin', String(row.tgId), null, {
      before: { role: row.role, active: row.active, note: row.note }, after: changes,
    });
    return { ok: true };
  }

  // One switch for one admin. The first change turns the role's list into their own.
  if (action === 'set_permission') {
    const row = await findAdmin(input?.id);
    const permission = String(input?.permission ?? '');
    if (!ASSIGNABLE_PERMISSIONS.includes(permission) || permission === 'dashboard.view') {
      throw new EndpointError('Unknown permission', { code: 'INVALID_INPUT' });
    }
    const on = Boolean(input.on);
    const next = new Set(['dashboard.view', ...(await getAdminPermissions(row)).filter((p) => ASSIGNABLE_PERMISSIONS.includes(p))]);
    if (on) {
      next.add(permission);
      if (PERMISSION_NEEDS[permission]) next.add(PERMISSION_NEEDS[permission]);
    } else {
      next.delete(permission);
      for (const [dependent, needed] of Object.entries(PERMISSION_NEEDS)) if (needed === permission) next.delete(dependent);
    }
    const permissions = [...next];
    const before = await getAdminPermissions(row);
    await db.update(botAdmins).set({ permissions }).where(eq(botAdmins.id, row.id)).run();
    await logAudit(admin.tgId, admin.role, 'admins.access_changed', 'admin', String(row.tgId), { permission, on }, { before, after: permissions });
    return { ok: true, permissions };
  }

  if (action === 'reset_permissions') {
    const row = await findAdmin(input?.id);
    await db.update(botAdmins).set({ permissions: null }).where(eq(botAdmins.id, row.id)).run();
    await logAudit(admin.tgId, admin.role, 'admins.access_reset', 'admin', String(row.tgId), { role: row.role }, { before: row.permissions, after: null });
    return { ok: true };
  }

  if (action === 'remove') {
    const row = await findAdmin(input?.id);
    await db.delete(botAdmins).where(eq(botAdmins.id, row.id)).run();
    await logAudit(admin.tgId, admin.role, 'admins.removed', 'admin', String(row.tgId), null, { before: { role: row.role, active: row.active, permissions: row.permissions } });
    await logSecurityEvent('admin_removed', 'warn', admin.tgId, { tgId: row.tgId, role: row.role });
    return { ok: true };
  }

  if (action === 'set_permissions') {
    const role = requireRole(input?.role);
    const requested = input?.reset ? ROLE_DEFAULT_PERMISSIONS[role] : input?.permissions;
    if (!Array.isArray(requested)) throw new EndpointError('Permissions required', { code: 'INVALID_INPUT' });
    // dashboard.view is what lets a role open the panel at all.
    const permissions = [...new Set(['dashboard.view', ...requested.filter((p) => ASSIGNABLE_PERMISSIONS.includes(p))])];
    const before = await getRolePermissions(role);
    await db.insert(rolePermissions).values({ role, permissions })
      .onConflictDoUpdate({ target: rolePermissions.role, set: { permissions } }).run();
    await logAudit(admin.tgId, admin.role, 'admins.permissions_updated', 'role', role, null, { before, after: permissions });
    return { ok: true, role, permissions };
  }
  throw new EndpointError('Unsupported action', { code: 'INVALID_ACTION' });
});
