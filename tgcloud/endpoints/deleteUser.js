import { EndpointError } from 'sdk';
import { audited, getAdminRole, requireOwner } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { loadTarget } from '../lib/adminOps.js';
import { deletionBlockers, deletionPhrase, deletionPreview, startDeletion } from '../lib/deletion.js';

// A fixed list: a free text could name the person in a record that stays.
const REASONS = ['user_request', 'legal', 'abuse', 'test_account', 'other'];

// Owner only and final. Without `confirm` it only says what would happen; with it
// the phrase shown there has to be typed.
export default endpoint('deleteUser', async (input, ctx) => {
  const admin = await requireOwner(ctx);
  const user = await loadTarget(input?.userId);
  if (await getAdminRole(user.tgId)) throw new EndpointError('Administrators cannot be deleted', { code: 'TARGET_IS_ADMIN' });
  if (input.confirm !== true) return { preview: true, phrase: deletionPhrase(user), ...await deletionPreview(user) };
  if (String(input.phrase ?? '').trim() !== deletionPhrase(user)) throw new EndpointError('Confirmation phrase does not match', { code: 'PHRASE_MISMATCH' });
  if (!REASONS.includes(input.reason)) throw new EndpointError('Reason required', { code: 'REASON_REQUIRED' });
  if (user.status !== 'deleted') {
    const [blocker] = await deletionBlockers(user);
    if (blocker) throw new EndpointError('Open money operation', { code: blocker });
  }
  const result = await audited(admin, 'users.deleted', { targetType: 'deletion', detail: { reason: input.reason, backupsExpired: input.expireBackups === true } }, async () => {
    const { completed, record } = await startDeletion(admin, user, { expireBackups: input.expireBackups === true });
    return { ok: true, completed, deletionId: record.id, backupsClearAt: record.backupsClearAt ?? null, audit: { detail: { deletionId: record.id, completed } } };
  });
  return result;
});
