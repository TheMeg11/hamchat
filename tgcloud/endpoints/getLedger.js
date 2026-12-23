import { db } from 'sdk';
import { requireEndpointAdmin } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { clampInt } from '../lib/validators.js';
import { resolveUser } from '../lib/users.js';

const SOURCES = {
  coins: { table: 'coin_transactions', columns: 't.amount AS amount, t.balance_after AS balanceAfter, t.tx_type AS txType, t.note AS note, t.user_id AS userId', user: 'user_id', type: 'tx_type' },
  wallet: { table: 'ref_wallet_txns', columns: 't.amount_toman AS amount, t.balance_after AS balanceAfter, t.tx_type AS txType, t.note AS note, t.user_id AS userId', user: 'user_id', type: 'tx_type' },
  gifts: { table: 'gift_events', columns: 't.paid_amount AS amount, t.sku AS txType, t.status AS note, t.sender_id AS userId, t.recipient_id AS recipientId', user: 'sender_id', type: 'sku' },
};

export default endpoint('getLedger', async (input, ctx) => {
  await requireEndpointAdmin(ctx, 'economy.view');
  const source = SOURCES[Object.hasOwn(SOURCES, String(input?.kind)) ? input.kind : 'coins'];
  const page = clampInt(input?.page, 1, 1000, 1);
  const pageSize = clampInt(input?.pageSize, 1, 50, 25);
  const clauses = ['1=1'];
  const params = {};
  const q = String(input?.q ?? '').trim();
  if (q) {
    const user = await resolveUser(q);
    if (!user) return { items: [], total: 0, page, pageSize };
    clauses.push(`t.${source.user} = :uid`);
    params[':uid'] = user.id;
  }
  if (input?.txType) {
    clauses.push(`t.${source.type} = :type`);
    params[':type'] = String(input.txType);
  }
  const where = clauses.join(' AND ');
  const [count, items] = await Promise.all([
    db.get(`SELECT COUNT(*) AS total FROM ${source.table} t WHERE ${where}`, params),
    db.all(
      `SELECT t.id AS id, ${source.columns}, t.created_at AS createdAt, u.display_name AS userName, u.public_id AS userPublicId
       FROM ${source.table} t LEFT JOIN users u ON u.id = t.${source.user}
       WHERE ${where} ORDER BY t.id DESC LIMIT :lim OFFSET :off`,
      { ...params, ':lim': pageSize, ':off': (page - 1) * pageSize },
    ),
  ]);
  return { items, total: Number(count?.total ?? 0), page, pageSize };
});
