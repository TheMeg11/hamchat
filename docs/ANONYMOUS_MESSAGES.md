# Anonymous envelopes, replies and unreachable recipients

## Same experience in both directions

Original anonymous messages **and replies** arrive as `anon_envelope` (“💌✨ یک پیام ناشناس جدید داری!”) with a single inline **👀 مشاهده پیام** button. No text/caption preview is included. Clicking displays the existing anonymous content wrapper and Reply/Report/Block actions. It does not say “the link owner replied”. Each record keeps its `is_reply` audit metadata, confirmation-message ID and opening timestamp.

The sender of a reply receives a successful-send confirmation only after envelope delivery succeeds. Opening any one message/reply marks **that record only** opened and attempts a first-open receipt to its sender, replying to that record's confirmation. Recipient ownership checks, in-process locks and PostgreSQL row locks also apply to reply envelopes. Duplicate taps do not repeatedly reveal or notify. External sends and SQL commits are not atomic; this is not an exactly-once guarantee across process crashes.

A reply is filed in the **recipient-owned directional thread**. Its action buttons therefore target the correct counterpart and support replying back. The original owner's latest incoming text remains intact as report evidence until a new incoming message replaces it. Application-level blocks and closed threads cannot be bypassed by old reply buttons.

## Blocking the bot is not blocking a sender

- Known `User.bot_blocked` recipients are not retried. A paid direct send is rejected before charging.
- A new permanent reachability failure (403, or recognized “chat not found”/deactivated/blocked 400 response) sets `bot_blocked` **on the actual failed recipient**, without setting an application `Block` relation or suspending the account.
- Rate limits, generic server/network failures and unrelated 400 errors do **not** isolate the recipient. Failed charged delivery is refunded through the existing idempotent refund key.
- Link/direct/reply delivery failures give a neutral “could not deliver right now” message, not a claim that the counterpart specifically blocked the sender. Actual sender blocks at link entry remain a separate, explicit application-block flow.
- Muted optional anonymous notifications store the record as `stored`, show a stored/not-delivered acknowledgement (not successful delivery/opening), and refund any direct-delivery charge. No envelope/receipt is fabricated.
- If content reveal fails because the recipient is unreachable, it remains unopened and no receipt is sent; no extra error message is attempted to the blocked recipient.
- If the **receipt** recipient blocked the bot, the content remains opened. Known-blocked receipt recipients are skipped, newly unreachable ones are marked, and duplicate taps do not retry the receipt.
- Existing incoming-message/button handling clears `bot_blocked` when the user interacts again. Merely unblocking in Telegram cannot be detected reliably before such activity. Failed messages and failed receipts are **not automatically replayed** after unblocking.

The send charge still applies to successful envelope delivery, not proof of reading. A later failed reveal does not retroactively refund an already delivered envelope. `opened_at` means successful content display, not proof the user read every word or listened to audio. No schema changes are required for this follow-up.
