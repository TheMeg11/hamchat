// Telegram Serverless handler: Telegram Stars (XTR) pre-checkout validation.
// Strict 10-second deadline — bypasses outbox & rate gate completely.
import { validateStarOrder } from '../lib/economy.js';
import { ackPreCheckout } from '../lib/outbox.js';

export default async function (query) {
  const fromId = query?.from?.id;
  const check = await validateStarOrder(
    query?.invoice_payload,
    fromId,
    query?.currency,
    query?.total_amount,
    { checkExpiry: true },
  );
  if (!check.ok) {
    await ackPreCheckout(query.id, false, `سفارش نامعتبر است (${check.reason}). لطفاً دوباره تلاش کنید.`);
    return;
  }
  await ackPreCheckout(query.id, true);
}
