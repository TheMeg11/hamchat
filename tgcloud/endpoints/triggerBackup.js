import { tasks } from 'sdk';
import { requireEndpointAdmin, logAudit } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { listRecentBackups } from '../lib/backup.js';

export default endpoint('triggerBackup', async (input, ctx) => {
  if (input?.listOnly) {
    await requireEndpointAdmin(ctx, 'backups.view');
    return { backups: await listRecentBackups(20) };
  }
  const admin = await requireEndpointAdmin(ctx, 'backups.create');
  await tasks.enqueue('sendBackup', {
    targetTgId: admin.tgId,
    triggeredBy: `miniapp:${admin.tgId}`,
  }, { delay: 1 });
  await logAudit(admin.tgId, admin.role, 'backups.requested', 'backup', String(admin.tgId));
  return { ok: true, queued: true, backups: await listRecentBackups(20) };
});
