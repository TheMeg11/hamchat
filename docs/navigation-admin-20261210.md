# Navigation and superadmin update — 2026-12-10

## Bot navigation

- Home reply keyboard: Start chat; Friends / My profile; My coins / Free coins;
  Settings & help. The old More callback is a compatibility alias for Settings.
- Profile editing and appearance have separate submenus. Language, notifications,
  privacy and help live under Settings. Member lookup lives under Friends.
- Live balances appear as two inline buttons only on each participant's latest
  received chat message: You / Partner. Each button uses `danger` strictly below
  10 coins. The reply keyboard retains chat actions but no longer shows balances.
  No separate per-debit message or placeholder is sent. See the follow-up below.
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
- Both Telegram and Bale use native `copy_text: {"text": link}` clipboard
  buttons (Bale Bot API: https://docs.bale.ai/#copytextbutton). Both anonymous
  and referral links expose separately labeled Telegram/Bale copy actions on
  either platform. Friend/game invites and payment links share the same helper.
  Text must be 1–256 characters; invalid/oversize input omits the button rather
  than truncating the URL or showing a misleading callback-based copy action.
  Legacy callback buttons can be upgraded to a native copy button on tap.
- Connected match cards have a registry separate from transient menus. Gift,
  game, partner-profile, safety and other menus never strip that original card.
  Full controls remain through like redraws and balance refreshes. Explicit
  chat retirement still replaces the card with a safe search CTA; stale chat
  callbacks cannot perform actions on a different chat.

## Admin API and panel

- IRR amounts remain stored in Rial. Dashboard revenue and daily revenue series
  convert to Toman exactly once by dividing by 10. XTR totals stay separate.
- `walletCoinsTotal` is `SUM(users.coin_balance)` over **all** user rows, including
  balances belonging to inactive/deleted accounts. It is independent of the
  displayed page, platform filter, issuance totals and time range.
- Anonymous-message history lives on `/anonymous-messages`, immediately after
  Chats & history in navigation, not on the dashboard. Dossiers retain the
  user-specific history. Both the page and API require owner access.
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

## Follow-up: owner-only free digital features

- `app/fee_policy.py` is the sole fee-exemption policy. Only active, unblocked
  users whose **persisted platform + platform user ID** exactly matches that
  platform's configured `ADMIN_TELEGRAM_IDS` / `ADMIN_BALE_IDS` qualify.
  BotAdmin/WebAdmin roles (even a delegated role named owner), linked accounts,
  backup/log recipients, callback data and client flags confer no free access.
- Only the explicitly allowlisted digital fees are waived: chat messages,
  gender-filter matching, name/age changes, paid-game entry, reconnect and the
  current non-monetary shop products/visual gifts. Unknown fee types, manual
  deductions, account settlement and payment refunds retain normal behavior.
- Each waived debit writes an idempotent zero-amount coin-ledger row, with the
  nominal waived amount in its description. It does not emit a balance-change
  event, create a Payment, credit either wallet, or generate referral commission.
- Games/themes and name-emoji access are personal, dynamically authorized, and
  do not create permanent free MemberGrants. Gift permissions, blocks, consent,
  moderation, rate limits and product availability remain enforced.
- Authorization and affordability are rechecked on execution/acceptance, not
  trusted from an earlier quote. Revocation removes the exemption immediately.
- Gift/reconnect refunds use the actual recorded debit, **not** the nominal
  quote or current owner status. Free-message delivery failure also refunds
  only the actual charge. Missing debit proof yields no refund. Thus free test
  transactions cannot mint coins, including after access is revoked.
- Real-money coin purchases/gifted coins, money transfers/withdrawals, gateway
  settlement and commissions are deliberately unchanged (approved option 1).
- Security regressions live in `tests/test_superadmin_free.py`.

The subsequently approved latest-received-message balance UX is implemented
below, superseding the original reply-keyboard balance row.

Follow-up validation: 474 Python tests passed (PostgreSQL-only tests skipped in
that SQLite run); all 18 disposable PostgreSQL tests passed separately,
including concurrent free gift purchase/refund after owner revocation. Panel
build/syntax checks passed. A real-browser local smoke check confirmed no
anonymous-history component or API fetch on the dashboard, the dedicated menu
item immediately after chats, direct page reload, and mobile layout without
horizontal overflow or JavaScript errors.


## Follow-up: latest-received-message live balances (approved option 2)

- `app/live_balances.py` edits only reply markup on delivered/committed messages,
  for text, media and copy fallbacks, separately from the control-panel registry.
- Once each side has received a message, both latest rows refresh following any
  committed wallet change (including message charges, gifts, admin adjustments,
  rewards and refunds). Before the first received message no placeholder is sent.
- Each recipient sees their own balance first, then their partner's. Exactly 10
  is not red. Inline styles are supplied on both supported platform adapters.
- Both buttons open one dismissible native alert explaining that the figures
  represent coin balances and querying current values, not a historical snapshot.
  Platform identity, active chat membership and callback message origin are
  checked server-side. Ended chats/outsiders/forged callbacks disclose no amounts.
- `20261210_live_balances` adds two nullable BIGINT operational pointers on chats
  and an index for latest-received lookup. Pointers survive process restart and
  remain isolated by chat and recipient. Existing messages need no backfill.
- A new incoming message first retires the previous balance row. Pointers are
  persisted before attaching a new row to avoid untracked markup after a crash.
  Ending/terminating a chat removes both rows; old buttons remain unauthorized
  even if the platform cannot edit/delete their markup.
- Refreshes are commit-only, coalesced by chat, use at most four concurrent jobs,
  have a capped queue and bounded retry/timeouts, and use the adapters' optional
  spare-capacity edit budget. Real relayed messages take priority. Under platform
  throttling edits can be delayed; persistent pointers allow repair on activity.
  Deleted/expired messages never trigger replacement chat messages.
- Legacy reply-balance labels remain recognized so stale keyboards cannot relay
  their labels to a partner or debit a message fee.
- New regressions: `tests/test_live_balances.py`; PostgreSQL verifies real legacy
  column upgrade, migration idempotence and persisted-pointer cleanup.

Final live-balance validation: full SQLite regression suite **490 passed**
(19 PostgreSQL-only tests skipped); isolated PostgreSQL suite **19 passed**.
The live-balance-specific tests cover moving rows, independent control panels,
strict color thresholds, both-side wallet updates, text/media/cross-platform
relay, private fresh alerts, stale/forged callbacks, rollback, failed delivery,
restart-safe pointers, coalescing, spare-budget retries and admin termination.


## Native clipboard / protected match-card follow-up

Official source checked: https://docs.bale.ai/#inlinekeyboardbutton and
https://docs.bale.ai/#copytextbutton. The Bot API uses a nested CopyTextButton
object; the distinct Safir business API's string-valued field is not used.
No clipboard operation relies on callback data, a URL action, an expiring token
or manual long-press instructions for newly generated buttons.

`tests/test_clipboard_match_panels.py` checks actual serialized outgoing JSON
through mocked HTTP for sendMessage, editMessageReplyMarkup and sendPhoto on
both adapters, all link flows, length boundaries, text/photo match cards,
transient-menu cleanup, like redraw, independent live balances, and scoped chat
retirement. Clipboard behavior itself must be exercised by a supported client;
these tests do not claim to access a phone's operating-system clipboard.

## Post-chat add friend

Idle-timeout notices (both participants) and partner-left notices include an
Add to friends button alongside their existing search/reconnect actions.
`ef:<historical-chat-id>:ask|yes|no` pins the target to the ended anonymous chat;
opening or confirming it never selects a newer active partner or changes that
chat. The existing Yes/No confirmation is preserved. Membership, account status
and bidirectional blocks are checked again on confirmation under stable user
locks. Adds are one-directional and idempotent, with no coin charge.
`tests/test_ended_friend.py`: 10 regressions; full suite: 515 passed, 19 skipped.
