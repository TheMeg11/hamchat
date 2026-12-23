// Telegram Serverless handler: Telegram Stars (XTR) pre-checkout validation.
// Strict 10-second deadline — bypasses outbox & rate gate completely.
import { validateStarOrder } from '../lib/economy.js';
import { ackPreCheckout } from '../lib/outbox.js';
import { tr } from '../lib/i18n.js';
import { getUserByTgId } from '../lib/users.js';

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
    const user = await getUserByTgId(fromId);
    await ackPreCheckout(query.id, false, tr(user?.language ?? 'fa', 'payment_invalid'));
    return;
  }
  await ackPreCheckout(query.id, true);
}
