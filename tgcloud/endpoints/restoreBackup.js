import { EndpointError } from 'sdk';
import { audited, requireOwner } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { acceptRestore, approveRestore, cancelRestore, markStaging, restoreStatus, rollBack, startValidation } from '../lib/restore.js';

const ACTIONS = {
  validate: ['backups.restore_validated', (admin, input) => startValidation(admin, input.backupId ?? null)],
  approve: ['backups.restore_approved', (admin, input) => approveRestore(admin, input.id, input.phrase)],
  cancel: ['backups.restore_cancelled', (_admin, input) => cancelRestore(input.id)],
  rollback: ['backups.restore_rolled_back', (_admin, input) => rollBack(input.id)],
  accept: ['backups.restore_accepted', (_admin, input) => acceptRestore(input.id)],
  mark_staging: ['system.staging_marked', (admin) => markStaging(admin, true)],
};

// Owner only. Without an action it only tells the state.
export default endpoint('restoreBackup', async (input, ctx) => {
  const admin = await requireOwner(ctx);
  if (!input?.action) return await restoreStatus(admin);
  const [name, work] = ACTIONS[input.action] ?? [];
  if (!work) throw new EndpointError('Unsupported action', { code: 'INVALID_ACTION' });
  const target = input.id ?? input.backupId ?? null;
  const result = await audited(admin, name, { targetType: 'restore', targetId: target }, () => work(admin, input));
  if (!result.ok) throw Object.assign(new EndpointError('Refused', { code: result.reason }), { audited: true });
  return { ...result, ...await restoreStatus(admin) };
});
