// Telegram Serverless handler: Telegram Stars (XTR) pre-checkout validation.
// Strict 10-second deadline — bypasses outbox & rate gate completely.
import { validateStarOrder } from '../lib/economy.js';
import { ackPreCheckout } from '../lib/outbox.js';
import { watched } from '../lib/health.js';
import { recordPaymentIssue } from '../lib/paymentIssues.js';
import { tr } from '../lib/i18n.js';
import { getUserByTgId } from '../lib/users.js';

export default async function (query) {
  await watched('pre_checkout_query', () => answer(query));
}

async function answer(query) {
  const fromId = query?.from?.id;
  const check = await validateStarOrder(
    query?.invoice_payload,
    fromId,
    query?.currency,
    query?.total_amount,
    { checkExpiry: true },
  );
  if (!check.ok) {
    const user = await getUserByTgId(fromId);
    await ackPreCheckout(query.id, false, tr(user?.language ?? 'fa', 'payment_invalid'));
    // After the answer, which has a deadline. Nothing was charged.
    const orderId = String(query?.invoice_payload ?? '').replace(/^order:/, '').slice(0, 40) || null;
    await recordPaymentIssue(check.reason, { kind: 'refused', orderId, userId: user?.id ?? null, amount: query?.total_amount, once: orderId });
    return;
  }
  await ackPreCheckout(query.id, true);
}
