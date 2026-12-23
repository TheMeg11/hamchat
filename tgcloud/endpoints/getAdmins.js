import { db } from 'sdk';
import { desc, eq } from 'sdk/db';
import { botAdmins, users } from '../schema.js';
import { requireOwner, getAdminPermissions, getRolePermissions } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { ADMIN_ROLES, ASSIGNABLE_PERMISSIONS, ROLE_DEFAULT_PERMISSIONS, getOwnerIds } from '../lib/config.js';

export default endpoint('getAdmins', async (_input, ctx) => {
  await requireOwner(ctx);
  const profile = async (tgId) => await db.select({ id: users.id, displayName: users.displayName, username: users.username, publicId: users.publicId, lastSeenAt: users.lastSeenAt })
    .from(users).where(eq(users.tgId, Number(tgId))).get() ?? null;
  const owners = [];
  for (const tgId of await getOwnerIds()) owners.push({ tgId, user: await profile(tgId) });
  const admins = [];
  for (const row of await db.select().from(botAdmins).orderBy(desc(botAdmins.id)).limit(100).all()) {
    admins.push({
      ...row, user: await profile(row.tgId), custom: Array.isArray(row.permissions),
      permissions: (await getAdminPermissions(row)).filter((p) => ASSIGNABLE_PERMISSIONS.includes(p)),
    });
  }
  const roles = {};
  for (const role of ADMIN_ROLES) {
    roles[role] = {
      permissions: (await getRolePermissions(role)).filter((p) => ASSIGNABLE_PERMISSIONS.includes(p)),
      defaults: ROLE_DEFAULT_PERMISSIONS[role].filter((p) => ASSIGNABLE_PERMISSIONS.includes(p)),
    };
  }
  return { owners, admins, roles, assignable: ASSIGNABLE_PERMISSIONS };
});
