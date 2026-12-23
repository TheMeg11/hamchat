import { db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { users } from '../schema.js';
import { requireOwner } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { requestRefund, verifyRefund } from '../lib/refunds.js';
import { requireReason } from '../lib/adminOps.js';

// Owner only. Without confirm this verifies eligibility and returns a summary;
// nothing is sent to Telegram until the confirmed call.
export default endpoint('refundPayment', async (input, ctx) => {
  const admin = await requireOwner(ctx);
  const paymentId = Number(input?.paymentId);
  if (!Number.isSafeInteger(paymentId) || paymentId <= 0) {
    throw new EndpointError('Valid paymentId required', { code: 'INVALID_PAYMENT_ID' });
  }
  const check = await verifyRefund({ paymentId, adminTgId: admin.tgId });
  if (!check.ok) throw new EndpointError(check.reason, { code: check.reason });
  if (input?.confirm !== true) {
    const recipient = await db.select().from(users).where(eq(users.id, check.payment.recipientId)).get();
    const reversesCoins = Boolean(check.order) && !String(check.order.packageId ?? '').startsWith('emoji:');
    return {
      preview: true,
      payment: { id: check.payment.id, amount: check.payment.amount, coins: check.payment.coins, createdAt: check.payment.createdAt },
      payer: { id: check.payer.id, displayName: check.payer.displayName, publicId: check.payer.publicId },
      recipient: recipient ? { id: recipient.id, displayName: recipient.displayName, coinBalance: recipient.coinBalance } : null,
      reversesCoins,
      coinsRecoverable: !reversesCoins || Number(recipient?.coinBalance ?? 0) >= check.payment.coins,
      previousAttempts: check.existingRefund?.attempts ?? 0,
    };
  }
  const res = await requestRefund({ paymentId, adminTgId: admin.tgId, reason: requireReason(input?.reason) });
  if (!res.ok) {
    throw new EndpointError(res.reason, { code: res.ambiguous ? 'AMBIGUOUS_REFUND' : res.reason, detail: res.refund?.lastError ?? '' });
  }
  return {
    ok: true, duplicate: Boolean(res.duplicate), status: res.refund?.status,
    coinAdjustment: res.refund?.coinAdjustmentStatus, commissionAdjustment: res.refund?.commissionAdjustmentStatus,
  };
});
