import { EndpointError } from 'sdk';
import { requireEndpointAdmin, logAudit } from '../lib/adminCore.js';
import { decideWithdrawal } from '../lib/refWallet.js';

export default async function (input, ctx) {
  const admin = await requireEndpointAdmin(ctx, 'withdrawals.manage');
  const requestId = Number(input?.requestId);
  const action = String(input?.action ?? '');
  if (!Number.isSafeInteger(requestId) || requestId <= 0) {
    throw new EndpointError('Valid requestId required', { code: 'INVALID_REQUEST_ID' });
  }
  const res = await decideWithdrawal(requestId, action, admin.tgId, {
    trackingCode: input?.trackingCode ?? null,
    note: input?.note ?? null,
  });
  if (!res.ok) throw new EndpointError(res.reason, { code: res.reason });
  await logAudit(admin.tgId, admin.role, `withdrawals.${action}`, 'withdrawal', String(requestId), {
    trackingCode: input?.trackingCode ?? null,
  });
  return res;
}
