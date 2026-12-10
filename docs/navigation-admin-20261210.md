# Navigation and superadmin update — 2026-12-10

## Bot navigation

- Home reply keyboard: Start chat; Friends / My profile; My coins / Free coins;
  Settings & help. The old More callback is a compatibility alias for Settings.
- Profile editing and appearance have separate submenus. Language, notifications,
  privacy and help live under Settings. Member lookup lives under Friends.
- Chat reply keyboard starts with both wallet balances on one row. Each balance
  button uses `danger` below 10 coins. No separate per-debit message is sent.
  Reply keyboards cannot be edited silently: balances refresh with ordinary bot
  responses/control-panel refreshes or an explicit balance-button tap.
- Both match and partner-details cards share the entire inline panel: icebreaker;
  likes / gifts / add-friend; gift / games; next / report. Friend rooms omit add
  and use leave-room instead of next. Liking redraws the full active panel.
- Gift counters answer the callback exactly once with a native alert, not a chat
  message. Long lists compact to emoji/count lines and respect gifted-coin privacy.
- Next-partner requests and their confirmation/execution paths enforce 30 seconds
  since chat start. Leaving, reporting and blocking remain immediately available.
- Paid game requests check the inviter's balance before creating an invitation;
  the atomic charge remains at acceptance and is revalidated there.
- VIP and message passes have no product, pricing, gift, entitlement-management or
  billing-bypass paths. Legacy subscription rows cannot unlock other products.
  Topic links cannot be created or used. Historical financial/schema records are
  retained rather than destructively dropping business tables.
- Telegram uses native `copy_text` buttons. Bale's fallback button displays the
  original link with long-press instructions; it does not claim clipboard access.
  Fallback tokens are owner-bound, bounded in memory, and expire after 24 hours.
  Referral copy buttons are kept on the final stats panel instead of being
  retired by the subsequent message. Friend/game invites and cross-platform
  payment links also expose copy actions.

## Admin API and panel

- IRR amounts remain stored in Rial. Dashboard revenue and daily revenue series
  convert to Toman exactly once by dividing by 10. XTR totals stay separate.
- `walletCoinsTotal` is `SUM(users.coin_balance)` over **all** user rows, including
  balances belonging to inactive/deleted accounts. It is independent of the
  displayed page, platform filter, issuance totals and time range.
- Dashboard supply links to Economy. Economy displays the current total, number
  of positive wallets, refresh action and a link to all users sorted by balance.
- `GET /api/admin/v1/anonymous-messages`: owner plus `chats.view_all` only;
  `userId`, 1-based `page`, and `pageSize` (1–100, default 25). Includes sender,
  recipient, content, reply flag, delivery status and timestamp. Every read is
  audited without copying message contents into the audit log.
- User dossiers include anonymous history for the owner, payment/gift summaries,
  existing wallet/moderation/chat/account data, and permission-scoped tabs.
- `GET /api/admin/v1/users/{id}/records`: `users.view` plus `economy.view`;
  `kind=payments|gifts|transactions`, `page`, `pageSize`. All financial history
  remains pageable rather than silently stopping at the dossier's initial slice.
- New UI sections use real API data, loading/error states, pagination and
  permission checks. No production payment amounts or wallet balances are edited
  as part of the display fix.

## Data migration and privacy

`20261210_anon_history` adds `anon_messages` under the existing migration lock.
All incoming anonymous messages, direct/friend anonymous messages, and replies
are recorded from this release onward, including stored/failed delivery status.

Previously only `AnonThread.last_text` was retained. The migration imports at
most that last known incoming message per thread, explicitly marked as a legacy
snapshot. Older overwritten messages and replies cannot be reconstructed and
are not invented. The panel states this limitation.

The new table participates in metadata-based backups/restores, account deletion,
message-retention cleanup, and the owner-only TXT message export. No new public
bot endpoint exposes anonymous identities.

## Validation

- Python regression suite, including navigation, alert, game affordability,
  anonymous permissions/pagination, legacy migration, retention, export and
  revenue/supply tests.
- Disposable real PostgreSQL tests include migration idempotence and anonymous
  history backup/restore/deletion foreign-key coverage.
- Rebuild production assets with `npm run build:panel`; syntax check with
  `npm run check:panel`.
- Browser smoke-tested against synthetic local data: owner dashboard pagination,
  wallet supply, dossier anonymous/payment tabs, Toman conversion and mobile width.
