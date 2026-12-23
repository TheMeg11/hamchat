import { db } from 'sdk';
import { requireEndpointAdmin } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { clampInt } from '../lib/validators.js';
import { resolveUser } from '../lib/users.js';

export default endpoint('getPayments', async (input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'payments.view');
  const page = clampInt(input?.page, 1, 500, 1);
  const pageSize = clampInt(input?.pageSize, 1, 50, 20);
  const clauses = ['1=1'];
  const params = {};
  const q = String(input?.q ?? '').trim();
  if (q) {
    const user = await resolveUser(q);
    if (user) {
      clauses.push('p.user_id = :uid');
      params[':uid'] = user.id;
    } else {
      clauses.push('p.charge_id = :charge');
      params[':charge'] = q;
    }
  }
  const refundsTab = input?.tab === 'refunds';
  const status = String(input?.status ?? 'all');
  if (refundsTab) {
    if (status === 'review') clauses.push('(r.ambiguous = 1 OR r.coin_adjustment_status = \'manual_review\' OR r.commission_adjustment_status = \'manual_review\')');
    clauses.push('r.id IS NOT NULL');
  } else if (status !== 'all') {
    clauses.push('p.status = :status');
    params[':status'] = status;
  }
  const from = `FROM payments p LEFT JOIN refunds r ON r.payment_id = p.id LEFT JOIN users u ON u.id = p.user_id WHERE ${clauses.join(' AND ')}`;
  const [count, rows] = await Promise.all([
    db.get(`SELECT COUNT(*) AS total ${from}`, params),
    db.all(
      `SELECT p.id AS id, p.user_id AS userId, p.recipient_id AS recipientId, p.package_id AS packageId, p.coins AS coins,
              p.amount AS amount, p.status AS status, p.delivery_status AS deliveryStatus, p.delivered_at AS deliveredAt, p.charge_id AS chargeId, p.created_at AS createdAt, p.refunded_at AS refundedAt,
              u.display_name AS userName, u.public_id AS userPublicId,
              r.id AS refundId, r.status AS refundStatus, r.reason AS refundReason, r.ambiguous AS refundAmbiguous,
              r.last_error AS refundError, r.requested_at AS refundRequestedAt, r.admin_tg_id AS refundAdmin,
              r.coin_adjustment_status AS coinAdjustment, r.commission_adjustment_status AS commissionAdjustment
       ${from} ORDER BY ${refundsTab ? 'r.id' : 'p.id'} DESC LIMIT :lim OFFSET :off`,
      { ...params, ':lim': pageSize, ':off': (page - 1) * pageSize },
    ),
  ]);
  return {
    items: rows.map((r) => ({ ...r, refundAmbiguous: Boolean(r.refundAmbiguous) })),
    total: Number(count?.total ?? 0), page, pageSize, canRefund: admin.role === 'owner',
  };
});
