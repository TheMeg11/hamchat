import { db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { withdrawalRequests, users } from '../schema.js';
import { requireEndpointAdmin, logAudit } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { decideWithdrawal } from '../lib/refWallet.js';
import { notifyUser, requireReason } from '../lib/adminOps.js';
import { formatInt } from '../lib/text.js';

export default endpoint('decideWithdrawal', async (input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'withdrawals.manage');
  const requestId = Number(input?.requestId);
  const action = String(input?.action ?? '');
  if (!Number.isSafeInteger(requestId) || requestId <= 0) {
    throw new EndpointError('Valid requestId required', { code: 'INVALID_REQUEST_ID' });
  }
  if (action !== 'pay' && action !== 'reject') throw new EndpointError('INVALID_ACTION', { code: 'INVALID_ACTION' });
  const request = await db.select().from(withdrawalRequests).where(eq(withdrawalRequests.id, requestId)).get();
  if (!request) throw new EndpointError('Withdrawal not found', { code: 'NOT_FOUND' });
  if (request.status !== 'pending') throw new EndpointError('NOT_PENDING', { code: 'NOT_PENDING' });
  const user = await db.select().from(users).where(eq(users.id, request.userId)).get();

  // Two steps: the first call only summarizes the payout.
  if (input?.confirm !== true) {
    return {
      preview: true, action, amountToman: request.amountToman, destMasked: request.destMasked, destType: request.destType,
      user: user ? { id: user.id, displayName: user.displayName, publicId: user.publicId, status: user.status, refBalance: user.refBalance } : null,
    };
  }
  const reason = requireReason(input?.reason ?? input?.note);
  const trackingCode = String(input?.trackingCode ?? '').trim().slice(0, 64) || null;
  const res = await decideWithdrawal(requestId, action, admin.tgId, { trackingCode, note: reason });
  if (!res.ok) throw new EndpointError(res.reason, { code: res.reason });
  await logAudit(admin.tgId, admin.role, `withdrawals.${action}`, 'withdrawal', String(requestId), {
    amountToman: request.amountToman, trackingCode, reason,
  });
  const notice = await notifyUser(user, action === 'pay' ? 'withdrawal_paid' : 'withdrawal_rejected', {
    amount: formatInt(request.amountToman), tracking: trackingCode, reason,
  });
  const { destFull: _hidden, ...safe } = res.request;
  return { ok: true, request: safe, notice };
});
