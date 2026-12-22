// Telegram Serverless handler: Telegram Stars (XTR) pre-checkout validation.
// Strict 10-second deadline — bypasses outbox & rate gate completely.
import { validateStarOrder } from '../lib/economy.js';
import { ackPreCheckout } from '../lib/outbox.js';
import { tr } from '../lib/i18n.js';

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
    const lang = query?.from?.language_code?.startsWith('en') ? 'en' : query?.from?.language_code?.startsWith('ru') ? 'ru' : 'fa';
    await ackPreCheckout(query.id, false, tr(lang, 'payment_invalid'));
    return;
  }
  await ackPreCheckout(query.id, true);
}
