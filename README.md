# هم‌چت / HamChat

Anonymous chat bots for Telegram and Bale, with a Persian RTL web administration panel, PostgreSQL, matching, moderation, wallet/payments, and encrypted backup/restore.

## Hardening revision (2026-11-28)

- Refresh-safe panel sessions/CSRF, password rotation without forced logout of the current browser, server-side paginated user search (including old users, `@username`, IDs and Persian digits).
- **No TOTP requirement or enrollment.** The existing age policy is unchanged; an age-policy decision is still pending. Do not assume verified ages or separated minor/adult pools.
- Encrypted bounded backups, real file upload/validation and owner-password-confirmed restore; durable PostgreSQL inbox/retry, atomic wallet updates and server-side invoice orders.
- Batched matching/broadcasts, bounded local caches/maps, precompressed versioned assets and local fonts. No measured Railway savings are claimed.

This repository supports **one process / one replica**. See the documented delivery/crash and multi-process limitations before deployment. No change to a deployed service is implied by these source changes.

## Store, VIP and chat activities (2026-11-28)

A consent-based reconnect flow, 30-day VIP, message pass, starter bundle, membership gifts, inline tic-tac-toe/co-op, virtual gifts, introduction themes, topic links and bounded discount/gift codes are implemented. New products use explicitly confirmed wallet quotes; the existing Stars/Bale flows still top up coins. Prices and limited codes are managed under **محصولات و اشتراک** in the web panel.

See [features, pricing defaults, consent, recovery and test evidence](docs/MONETIZATION.md). Reconnect initially references 1,000 Toman (5 wallet coins at the default store rate); no arbitrary paid last-message or block bypass. VIP is not unlimited messaging or queue priority. All prices are configurable; subscriptions never auto-renew.

## Games hub, friend rooms and compatibility test (2026-12-03)

- Main menu «🎮 بازی با دوستان» lists every chat game (compatibility test, tic-tac-toe, co-op, would-you-rather, icebreaker). Picking one creates a **one-time** invite link (`/start g<16 hex>`, 24 h, copy + share buttons on Telegram) or sends an Accept/Decline invite to a saved friend (`app/game_hub.py`, table `game_invites`).
- Opening the invite opens a private room (`chats.kind = "friend"`): messages and every game are free, no «next», «🚪 پایان اتاق بازی» closes it. Friend rooms never feed matching history or referral rewards. Unregistered guests are sent through signup and land in the room right after.
- «💞 تست تفاهم» (also in the anonymous chat panel, free, consent-based): 5 random questions from a 120+ question bank (`app/compat_questions.py`, append-only), answered independently; when both finish, answers are shown side by side with «شما n٪ تفاهم دارید».

## Referral earnings and message export (2026-12-03, v2.10)

- **Invite counter:** «سکه رایگان → دعوت دوستان» shows how many people came with the user's link, how many completed signup and how many invites were rewarded.
- **Lifetime commission:** every real-money purchase (Bale Toman, Telegram Stars valued at `coinsPerStar × tomanPerCoin`) of an invited user credits the inviter `referralCommissionPercent` (default 20%) in Toman. The hook runs in `orders.settle` inside a SAVEPOINT and is idempotent per payment; `orders.refund` reverses it. The first referrer keeps the invite.
- **Wallet (`rw:` callbacks, `app/ref_wallet.py`):** convert any amount to coins instantly, or cash out the full balance once it reaches `referralMinWithdrawToman` (default 100,000) to a Luhn-checked card or mod-97-checked IBAN. The destination is stored encrypted. The form refuses to run inside an active chat.
- **Admin:** web screen «درآمد دعوت و برداشت‌ها» (`withdrawals.manage`) lists requests, reveals the full destination on demand (audited) and marks requests paid (optional tracking code) or rejected (reason required; the amount returns to the user). Both settings can be edited in the web economy screen and the bot economy panel, with bounds.
- **Message export:** owner-level transcript access (`chats.view_all`) can download all stored messages of a user (both sides, chat id, partner public id, Tehran timestamps) as UTF-8 txt. In the bot it is the «📥 دریافت پیام‌ها» button after a user search; in the web panel it is in the user dossier. Every export writes a `users.messages_exported` audit row.

## Speed, normal keyboards, likes and media broadcast (2026-12-03, v2.11)

- **Speed:** updates are claimed from one shared lane by `UPDATE_CONCURRENCY` workers (default 12, capped at 4 on SQLite) plus the checkout lane. One person's updates still run strictly in order; different people run in parallel. The per-chat send throttle is now a burst budget (3 sends per second per chat) instead of a fixed 0.5 s gap. Keyboard clean-ups never wait for that budget. Broadcasts may use only 60% of the global send budget. Keyboard stripping runs in the background and is awaited per update only. The PostgreSQL pool raises itself to `2 × UPDATE_CONCURRENCY + 4`, and `inbox.rebalance()` fixes rows left over from an older `UPDATE_WORKERS` value at startup. In a local benchmark (10 cross-platform pairs, 5-message bursts, 60 ms API latency) average delivery went from 2.2 s to 1.3 s and p95 from 4.2 s to 1.9 s.
- **Normal keyboards (`app/keyboards.py`):** home and chat menus are bottom-of-screen reply keyboards. Home: start chat / play with friends | friends / profile | coins & shop / free coins | ☰ more (anon link, direct message, help, language). Chat: next | end / games & fun | partner card / report-block | ☰ more options (glass: icebreaker, would-you-rather, compatibility, gift, add friend, coins). A tap arrives as text and is intercepted before the relay: it is never sent to the partner, it cancels a half-finished input step, and a stale button re-renders the correct menu. Forwarded messages are never intercepted.
- **Coloured glass buttons:** inline buttons get Telegram Bot API 9.4 `style` from their action (blue = main action, green = buy/confirm/gift, red = end/report/block). Bale receives the same buttons without colours, and a minimal reply keyboard (`keyboard` + `resize_keyboard`).
- **Match card:** the «partner found» message has ❤️/🤍 like + next / end / report glass buttons (friend rooms: like + leave).
- **Likes:** one like per person per person, can be withdrawn (`profile_likes`). The liker stays anonymous. The liked person is told once per pair, and the total is shown on their own profile. Cards can be liked during the chat and up to one day after it ended.
- **Media / forwarded broadcast (bot admin panel):** any single text, photo, video, GIF, voice, music or file with caption. A forwarded message asks whether to forward it with its source (same-platform users get a real forward; other-platform users get a copy with «↪️ فوروارد از: …») or send it without attribution. Cross-platform media is downloaded once and uploaded once per campaign, then reused by file id. If the source of a forward is deleted mid-campaign, the rest get labelled copies. Albums and web-panel uploads are not supported.

## Flood-safe speed, persona simulation and more colours (2026-12-04, v2.12)

- **Why v2.11 felt slow:** its per-chat budget (3 sends/s plus unlimited keyboard edits) was above Telegram/Bale flood control, and any 429 paused **every** send of the bot for `retry_after` seconds. Under realistic limits one busy chat therefore froze all chats, and some messages were dropped after their retries ran out.
- **Fix (`app/platform.py`):** per-chat token bucket at 1 message/s with a burst of 3 (2 on Bale). Edits count too, because the platforms count them. A 429 cools down only that chat. A global pause (≤10 s) happens only when ≥3 different chats hit 429 within 3 s. Real messages retry through up to six 429s, so none are lost. Cosmetic keyboard clean-ups are *optional*: skipped (and retried once 2 s later) when the chat has no spare budget, and never retried on 429. Bale stays at 18 sends/s, under its documented 20/s.
- **No network I/O while rows are locked:** recently-active invites, queue-wait nudges, signup reminders and birthday greetings used to send while holding row locks. Under PostgreSQL that made the invited users' own updates fail with `canceling statement due to lock timeout`. They now commit first, then send (invites go out in parallel). `last_seen_at` is written at most once a minute.
- **Measured** with `scripts/loadsim` (fake Bot API with latency + flood control, Telegram by webhook, Bale by long polling, 12 users):

  | flood limits on | avg | p50 | p90 | max | lost | 429s | match wait |
  |---|---|---|---|---|---|---|---|
  | v2.10 | 10.5 s | 7.9 s | 20.2 s | 29.1 s | 2 | 3 | 23.5 s |
  | v2.11 | 5.08 s | 3.56 s | 13.8 s | 25.4 s | 14 | 44 | 13.3 s |
  | **v2.12** | **0.51 s** | **0.27 s** | **1.38 s** | 3.4 s | **0** | **0** | **3.2 s** |

  With 30 users: avg 0.53 s, 702/702 delivered, 0 429s.
- **Persona simulation findings:** newcomers (full signup), media senders, explorers (every visible button and keyboard label), racers (both sides ending at once, stale buttons, double taps) and blockers. Fixed: a Bale→Bale sticker / video note was charged, refunded and answered with «your partner is on the other platform». Bale bots simply cannot send them, so the user is told so, free of charge. The rules screen is one message instead of three, so a newcomer's accept button no longer waits 1–3 s behind the per-chat budget.
- **More colours:** reply-keyboard buttons are coloured on Telegram too (Bot API 9.4 `KeyboardButton.style`), but only those that should stand out: search (blue), stop search / end (red), next (blue), coin shop and free coins (green). New glass-button colours: reply to an anonymous message (blue), block/report its sender (red), reconnect accept/decline, referral wallet convert/withdraw, invite friends (green), «anyone» search choice and resume signup (blue), admin ban/unban, coin ±, restore, delete. Pickers and lists (genders, dates, friends, game answers) stay plain on purpose. Bale stays plain.

## Clickable dashboard, report transcripts, cross-platform Rial payment and a working restore (2026-12-04, v2.13)

- **Dashboard cards open their page.** Every stat card is a link (mouse or keyboard) to the list behind it, keeping the dashboard's platform filter: total users → `/users`, incomplete signups and the funnel → `/users?status=incomplete`, online/queue → `?status=online`, active chats → `/chats`, pending reports → `/reports`, DAU/WAU/MAU → `?status=active24h`, new registrations → `?status=new24h|new7d|new30d` (follows the selected range), revenue → `/payments`, coins → `/economy`. New user filters `new7d`, `new30d`, `active24h`, `active7d`, `active30d` use the same definitions as the metrics (active = sent a chat message in the window).
- **Reports: the handle dialog shows the conversation.** `GET /api/admin/v1/reports/{id}/conversation` returns the messages up to five minutes after the report, with both participants, filtered messages marked and media as placeholders. It needs `chats.view_reported` (or owner + `chats.view_all`), and every view is written to the audit log as `reports.conversation_viewed`. Anonymous-message reports have no chat and say so.
- **Safer decisions.** The default decision is now **«رد گزارش» (dismiss)**. The four decisions are large radio cards (arrow keys switch, the confirm button names the action, ban options are red). «اخطار رسمی» (warn) now actually sends the user a warning (`report_warning`). Before, it only changed the report status. Unknown actions return `400 INVALID_ACTION`, and moderator notes are capped at 1000 characters.
- **Replies stay replies.** In anonymous and friend chats, replying to a message makes the partner see a reply to the matching message (Telegram `reply_parameters`, Bale `reply_to_message_id`). Both message ids are stored (`chat_messages.src_msg_id/dst_msg_id`). If the platform rejects the reference, the message is delivered without it.
- **Media and stickers on the same platform.** Telegram↔Telegram and Bale↔Bale media are sent by `file_id`. If that fails, the relay falls back to `copyMessage` (the server copies the original message). Cross-platform media is downloaded and re-uploaded. Bale stickers use `sendSticker`. If Bale refuses a kind outright (for example round video notes), the sender is told so (not "other platform") and is refunded.
- **Rial purchase for Telegram users (`app/xpay.py`).** Coin store → «💳 خرید ریالی (پرداخت در بله)» → choose a package or amount → a **one-time link valid for 10 minutes** (`https://ble.ir/<bot>?start=xp<token>`). Opening it in the same bot on Bale shows **only** the invoice. Paying credits the coins to the **Telegram** account. Safeguards:
  - Only a SHA-256 of the token is stored, and the token is claimed atomically.
  - One open link per user, and at most 6 links per 10 minutes.
  - The price is computed on the server.
  - Pre-checkout and settlement re-check payer, amount and currency.
  - Charge ids are idempotent.
  - The recipient always comes from the link row.
  - Expired links are purged.

  Requires `paymentsBaleEnabled`, `BALE_PROVIDER_TOKEN` and the setting `crossRialPayEnabled` (default on). Bale refunds stay manual.
- **Restore works from the panel.** Several faults are fixed:
  - Choosing a backup from server history now downloads it from Telegram, verifies the SHA-256, and returns an upload id the execute step can use. New backups store the Telegram `file_id` of every part. Backups made before v2.13 must be uploaded manually.
  - Uploads accept every part of a split archive (`.partNNofMM`, in any order).
  - The upload survives a refused attempt, so you can fix the phrase or password and retry.
  - Columns from another schema version are ignored instead of aborting the insert.
  - Validation errors are shown instead of failing silently.
- **UI/UX:**
  - Dashboard cards in a 3-column grid with focus rings.
  - The restore drop zone is keyboard reachable and shows small files in KB.
  - The invalid-archive state is red, not green.
  - The restore screen opens on «upload» when the server has no backup yet.
  - The report-table chat link opens the case.
  - Utilities missing from the static stylesheet were added (`sr-only`, `focus-within:*`, …).

## Evidence-backed reports against fake reporting (2026-12-05, v2.14)

Before this, a chat report took two taps (🚩 → reason). It could be filed the moment a chat started, before the partner had written anything, and three such reports auto-banned the partner. In practice almost every stored report was fake. Now:

- **Three steps, checked on the server (`app/report_flow.py`):** reason → evidence → confirmation. On the evidence step the reporter ticks at least one of the partner's own last 6 messages (only messages that were really delivered are listed). «Inappropriate name» uses the partner's display name as evidence. The confirmation shows the evidence and warns about false reports. Every callback (`rp:*`) is checked again on the server. Pre-v2.14 `report_<reason>` buttons only open the evidence step. A forged message id, or one from another chat or from the reporter, is rejected.
- **Gates (moderation settings, editable in the bot panel «🎛 قوانین فیلتر» and via `PATCH /moderation/config`):** no report in the first `reportMinChatSeconds` (20) of a chat. The partner must have sent `reportMinPartnerMessages` (1). Each reporter gets at most `reportDailyLimit` (5) reports per 24 h. `reportFalseLimit` (2) reports judged fake within 30 days suspend reporting for `reportSuspendDays` (7). Blocking always stays available.
- **Auto-ban counts only trusted reports:** a report needs evidence AND a reporter whose account is at least `autoBanMinReporterAgeHours` (24) old, who has had `autoBanMinReporterChats` (3) chats, and who has no false reports. Other reports are still stored for a moderator to review, but they never ban anyone. Reports stored before v2.14 are untrusted.
- **«گزارش فیک» moderator action (bot panel and web panel):** the report is closed as `false_report`, the reported user's counter is corrected, and the reporter gets a strike plus a deterrent notice. The web report screen shows the selected evidence, whether the report is trusted, and the reporter's history (sent / fake in 30 days).
- **Anonymous messages:** the reason is followed by a confirmation that quotes the exact reported message. The same daily cap and suspension apply. The owner's reply no longer overwrites the sender's message used as evidence.
- New columns `reports.evidence` (JSON) and `reports.trusted` are added in place at startup (`db.ensure_added_columns`).

## Anonymous-message hub with explicit target lookup and media (2026-12-11, v2.18)

- **One entry point next to «شروع گفت‌وگو»:** the home reply keyboard now carries «💌 پیام ناشناس» on the same row (also while searching). It opens the hub question «بفرستی یا دریافت کنی؟» with two glass buttons — 📤 ارسال and 📥 دریافت — plus back. The old mystery `/msg` flow (neutral result, hidden lookup) is fully replaced: `/msg` and the legacy `direct_msg` button data open the hub (`app/bot.py`).
- **ارسال (send):** the bot asks for the numeric ID or @username and answers EXPLICITLY — «✅ همچت پیدا شد» arms the message step (a corrected ID can be typed right away; «بازگشت»/«لغو» disarm it), «❌ عضو ربات نیست» offers a retry, and messaging yourself gets the old funny refusal. Lookup reuses the v2.15 resolver (@username case-insensitive, numeric platform ID, public ID, own platform preferred).
- **Any media, like the chat:** the message step accepts everything the chat relay supports — text, photo, video, voice, GIF, music, file, sticker, video note, location, contact — with a caption. Media rides `relay_media` (file-id re-send on the same platform, download+upload across platforms) and carries the anonymous header + Reply/Report/Block buttons. Admin media-type switches, cross-platform size/kind rules and profanity/contact moderation of text and captions apply before anything is charged.
- **Economics:** a hub send costs `messageCost` (default 1 coin, ledger type `anon_dm`) and the sender now gets the explicit result — «✅ ارسال شد» or a polite failure with a full refund (recipient blocked the sender, anon notifications off, unreachable, media rules, or out of coins). Friend DMs (`deliver_friend_message`) reuse the same machinery but stay free (`charge=False`), exactly as before.
- **دریافت (receive):** shows the user's own Telegram + Bale anonymous links with the native copy buttons (the existing `anon_link_info` screen).
- **Storage & migration:** `anon_messages` gained `msg_type` and `media_file_id` (`20261211_anon_dm`, idempotent add-column, backfill inserts legacy snapshots as `msg_type='text'`); the owner message export prefixes media rows with `[رسانه: <type>]`.
- Tests: `tests/test_anon_dm.py` (keyboard placement, hub buttons, receive links, explicit found/miss/self lookup, text + photo + cross-platform voice delivery, blocking, out-of-coins, unsupported types, profanity caption) and the rewritten `test_all.py` hub flow.

## Explicit rules and a skippable signup photo step (2026-12-11, v2.19)

- **Rules copy is explicit now** (fa/en/ru, same 8 numbered items): 1 — any swearing, insults, threats and harassment are forbidden; 2 — asking to chat in DMs / continuing outside the bot AND sharing contact info are forbidden; 3 — any request for or sending of sexual / +18, obscene, violent or illegal content is forbidden; 4 — spam and doxxing; 5 — report path; 6 — progressive enforcement; 7 — **minimum age 13**; 8 — **impersonation is forbidden**. The automatic profanity/contact filters already enforce items 1–3 (they block such messages and file violations), so the text now matches the bot's real behaviour.
- **The signup gains a profile-photo step right after the name** (v2.19): name → 📷 photo (optional) → birthdate → gender. The prompt (`ask_photo_reg`) carries the «⚠️ inappropriate or +18 photos lead to an account ban» warning, and the step is skippable via the «⏭ رد کردن» button (`reg_skip_photo`) or `/skip`. A saved photo is confirmed and the flow continues to the birthdate selection; a non-photo message re-prompts; an interrupted signup re-enters at the photo step (`resume_registration`). The post-signup edit-photo path keeps the old prompt and «updated» answer.
- Tests: `tests/test_v219_rules_photo.py` (rules copy in all three languages, warning + skip button, photo saved → birthdate, both skip paths, resume, full signup with a photo, unchanged edit path); the registration helper and four manual signup sequences in `tests/test_all.py` insert the skip.

## Reliable bot broadcasts and new audience segments (2026-12-12, v2.20)

Reported as «در حالت پخش همگانی پیام رو به ربات می‌فرستم ولی هیچ واکنشی نداره» plus a hang that hit **only the reporting admin** (other users kept working). Four independent causes, all fixed:

- **An armed admin input step now runs FIRST** (`handle_message`). It used to run after two guards that could swallow it silently: the reply-keyboard label intercept (a broadcast text that equaled a button label, e.g. «👤 پروفایل من», wiped `state` and ran the button instead) and the in-chat decision (`chat_input_decision` could return `stale` for a state older than the chat — the step was cleared with **no reply at all** and the text was then relayed to the chat partner). Senders without a role still fall through to the ordinary path, so the v2.8 «a stale input state never hijacks a chat» contract is unchanged; commands keep priority (`/help` during a step still shows help, `/cancel` now really cancels it).
- **Matching no longer wipes admin steps** (`run_match_cycle`): the scheduler cleared *any* `state` the moment a match arrived — while the admin was doing nothing at all — so the next message was silently relayed to the partner. `adm_*` steps now survive a match, consistent with `main_menu()`.
- **No admin failure escapes to the inbox any more.** An exception in an admin text step or panel button used to reach `inbox.process_one`, which re-queues with exponential backoff — and because one actor's updates are claimed in order, every later press of that admin was parked for up to a minute («the bot hangs and answers nobody»). Both paths now roll back, log, write an `AdminNotification`, answer the admin in the chat (disarming a crashed *step*, but keeping a composed message when only a *button* crashed) and keep the stream flowing. Panel replies are also bounded (`PANEL_SEND_TIMEOUT`, 30 s) so one send can never outlive the 90 s update lease, a missing platform adapter is logged instead of silently dropping the reply, and `admin_text_flow` never falls through silently any more (unknown/stale steps get an explanation instead of being treated as chat text).
- **A campaign recipient cannot wedge broadcasts** (`_run_broadcast`): every target send is capped at 90 s. Previously one stuck recipient (flood-control retries of up to 6 × 60 s, or a slow cross-platform upload) kept `RUNTIME["broadcast_active"]` non-empty, and `process_broadcasts` then refused to start **any** further campaign until the process restarted.
- **New audience segments** in the bot's inline picker (added next to the existing ones, per the request): **⭐ VIP** (`vip` — an unexpired `vip30` membership grant), **👤 غیر VIP** (`non_vip`), **🆕 جدیدِ امروز** (`new_24h`), **🌱 تازهٔ این هفته** (`new_7d`), **📅 جدیدِ این ماه** (`new_30d`) — plus the existing «👥 همه کاربران». The time windows are **rolling** (24 h / 7 d / 30 d from now, UTC `registered_at`), matching the panel's `new24h` / `new7d` / `new30d` filters. Queries and labels live in `service._broadcast_query` / `service.AUDIENCE_LABELS`, so the web API accepts the same audience keys; the web panel's own dropdown list is unchanged. Bot-blocked and non-active users stay excluded from every segment.
- Tests: `tests/test_v220_broadcast.py` (label-capture regression, in-chat regression, `/help` during a step, unknown step, in-process recovery for a crashing step *and* a crashing button, missing adapter, segment counts/labels, picker contents, one campaign per new segment).

## Full file_ids, one-shot media previews and the bot file lookup (2026-12-12, v2.21)

Reported: «متادیتاها مثل عکس در پنل تحت وب سوپر ادمین نمایش داده نمی‌شن». Three separate gaps, all closed:

- **The transcript API printed `file_id[:24] + "…"`** — an id too short to copy anywhere, which is why a photo looked «not displayed» even when `mediaMeta` was present. `chat_session` now returns the **full** `fileId`, the **platform** it belongs to (a file_id is meaningless to the other bot) and a `mediaUrl`; the panel renders the full id (`break-all`) plus a `platform:` line. Anonymous messages were worse: `AnonMessage` carries `msg_type` + `media_file_id` but `_anon_rows` serialized neither, so an anonymous photo rendered as an empty card — it now returns `msgType` + the same `mediaMeta` shape.
- **The bot recognizes a file_id pasted by a SUPER ADMIN** and sends the content back (`bot.send_file_lookup`): auto-detected only when three gates hold — no input step is armed, the text is a bare file_id-shaped token (`media_inspect.looks_like_file_id`, 24–400 chars of `[A-Za-z0-9_\-+=/]`, never a command), and `fee_policy.is_superadmin` (platform-scoped configured owner ids). `/file <file_id>` is the explicit form. The kind is guessed from `getFile`'s `file_path` (directory prefix → extension → `document`), the file is re-sent by `file_id` when both ends are the same bot (no download) and downloaded once + uploaded when they differ; an id no bot knows gets an explanation instead of being silently swallowed. **Nothing is stored** — one `getFile` and, at most, one bounded download.
- **The panel can show the bytes too — one-shot.** `GET /chats/{id}/messages/{mid}/media` and `GET /anonymous-messages/{mid}/media` stream the file with `Cache-Control: no-store`, write no file and no row, run the *same transcript permission check as the messages API before* any platform call, and are audited (`chats.media_viewed` / `anonymous.media_viewed`). They are metered per admin (`media_limiter`, 30/min → 429). The UI creates the element only on the «🔍 نمایش رسانه (یک‌بارمصرف)» click — a 300-message transcript makes **zero** media requests until then — images use `loading="lazy"`, video/audio `preload="none"`, so nothing is pulled twice.
- New helpers: `app/media_inspect.py` (id pattern, kind/MIME guessing, send-fallback order) and `BaseAdapter.fetch_file` (bounded download that also returns the `getFile` result, so a preview needs one round-trip, not two).
- Tests: `tests/test_v221_media_inspect.py` (13 cases — id pattern, kind/MIME guessing, full id + `mediaUrl`, `no-store` + audit + no new rows, 401/403/404 before any download, rate limit, anon `msgType`/`mediaMeta`, super-admin lookup on-platform and cross-platform, plain user never hijacked, armed step wins, unresolvable id answered, `/file` gating).

## Real chat consumption and free super-admin coins (2026-12-12, v2.22)

Reported: «الان مصرف سکه برای چت برای ادمین 0 هست و چون برای طرف مقابل نمایش داده میشه، متوجه میشه که مصرفی وجود نداره» plus «خرید سکه برای سوپر ادمین (هم برای خودش هم برای هدیه دادن) رایگان باشه… فقط و فقط برای سوپر ادمین». One privilege had to be *removed* and a different one added:

- **Chat messages are no longer exempt for the owner.** `message_cost` left `fee_policy.FREE_FEE_TYPES`, so `service.debit` charges the configured owner exactly like anyone else: the wallet really moves, the partner sees a real deduction instead of an obviously-waived zero row, and an empty owner wallet hits the same `coins_out` path as everybody else. The other exemptions (`gender_filter_cost`, `name_change`, `age_change`, `game_entry`, `reconnect_cost`, `shop_purchase`) are untouched.
- **Buying coins IS free for the owner — for himself and when he gifts** (`orders.grant_free`). All four acquisition paths are intercepted server-side *before* any invoice or link exists: a package (`start_purchase`), a custom amount (`start_custom_invoice`), coins gifted to the live partner (`send_gift_invoice`) and the Rial/Bale top-up link (`send_xpay_link`, which therefore mints no `CrossPayLink`). Nothing is paid, so **no `InvoiceOrder`** (its CHECK demands `amount > 0`) and **no `Payment`** is written — a zero-amount payment would corrupt revenue and open a refund path for money that never existed. The grant is audited exactly where coins are: a `CoinTransaction` carrying a unique `free:` reference, plus the gift-history row (`paid_amount = 0`) when the coins are gifted.
- **The gate is one function and nothing else.** `grant_free` re-derives `fee_policy.is_superadmin` from the platform-scoped owner ids *inside itself* on every call; a `BotAdmin` role, a linked account, the same id on the other platform, a revoked or blocked owner, or a spoofed callback payload all get `None` back and fall through to the normal priced invoice (fail closed). It lives in `orders.py`, not `fee_policy.py`, precisely because it mints coins — `fee_policy`'s contract («Never grants money, transferable coins or roles») still holds.
- **CI failures are readable again.** The `unit` and `postgres` jobs tee their pytest output and, on failure, mirror every `FAILED`/`ERROR` line into a **check annotation**, so `gh api …/check-runs/<id>/annotations` names the failing test even where the raw job log cannot be downloaded from a sandbox.
- Tests: `tests/test_v222_free_coins.py` (13 cases — free package/custom/Rial/gift, the paid path for everybody else, the five-way gate walk-around, and the helper's own fail-closed contract) plus the rewritten owner-message cases in `tests/test_superadmin_free.py`.

## Local start

```sh
python3 -m venv .venv
.venv/bin/pip install --require-hashes -r requirements.txt
cp .env.example .env
# For local SQLite, remove DATABASE_URL or use sqlite+aiosqlite:///./kanarchat.db.
# Set secrets, owner IDs, bot tokens and one-time admin bootstrap credentials.
# PUBLIC_URL can be empty locally (polling); Railway uses its public domain
# when PUBLIC_URL is blank. Railway still requires HTTPS + PostgreSQL.
.venv/bin/python -m app.main
```

The service binds `0.0.0.0:$PORT` (default 8000), serves the panel and `/health`. `ADMIN_PANEL_USERNAME` / `ADMIN_PANEL_PASSWORD` are used **once**, never to reset a changed password on redeploy. All production secrets and persistent PostgreSQL must be configured explicitly. `.env.example` is the environment reference; do not paste another operator's IDs or secrets.

Bale uses long polling; Telegram uses webhooks when configured, falling back to polling if registration fails. Backup delivery uses the product Telegram bot; its owner must have started that bot.

## Build and test

```sh
.venv/bin/pip install pytest==9.2.0 pytest-asyncio==1.5.0
.venv/bin/python -m pytest tests/ -q
npm ci
npm run build:panel
npm run check:panel
npm run test:postgres
```

The default tests use disposable SQLite; PostgreSQL-only tests skip without an isolated database. The embedded PostgreSQL harness never uses the deployment database. See [test safety and browser prerequisites](docs/DEPLOYMENT.md#local-development-and-tests).

Frontend editable recovered sources live in `frontend/`; checked-in deployable outputs are in `webadmin/`. The original JSX project was not supplied. The build is reproducible, but the recovered bundle is **not a fully decomposed component source tree**; see [frontend notes](frontend/README.md).

`requirements.in` contains direct dependency constraints; `requirements.txt` is the exact transitive hash lock consumed by Docker. Update deliberately with `pip-compile --generate-hashes --strip-extras requirements.in`, audit, and retest. Node is needed for development/tests, not the production image.

## Code map

- `app/main.py`: lifecycle, webhooks, scheduler, static serving.
- `app/inbox.py`, `orders.py`, `limits.py`, `http_limits.py`: durable ingress, payment validation and resource limits.
- `app/db.py`, `migrations.py`, `service.py`: models, versioned forward migrations, atomic economy and matching.
- `app/bot.py`, `bot_admin.py`, `panels.py`, `i18n.py`: bot flows, roles, chat-bound controls, translations.
- `app/keyboards.py`, `broadcast_media.py`: normal/glass keyboard building (colours per platform), media and forwarded broadcasts.
- `app/backup.py`, `uploads.py`, `security.py`: backup/restore, temporary uploads, password/session cryptography.
- `app/webadmin.py`, `telemetry.py`: authorized panel API and measured monitoring.
- `tests/`: baseline, security/UX/failure regressions and real PostgreSQL concurrency tests.
- `scripts/loadsim/`: realistic load + persona simulation against a fake Bot API with flood control ([how to run](scripts/loadsim/README.md)).

## Operations

[Deployment/migrations](docs/DEPLOYMENT.md) · [Security](docs/SECURITY.md) · [Backup/restore](docs/BACKUP_RESTORE.md) · [Architecture](docs/ARCHITECTURE.md) · [Privacy/age policy](docs/COMPLIANCE.md) · [Resources/cost measurement](docs/COSTS.md)
