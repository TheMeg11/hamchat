# Economic observability and backup archives (2026-12-14)

## Owner economic health

Open **سلامت اقتصادی ربات** (`/economy-health`) as the web owner. This is separate from the existing economic configuration and cash-finance reports. Server-side owner checks protect the report and complete CSV export, regardless of menu visibility or preview role.

- Filters: inclusive UTC dates, platform, transaction type and internal user ID; a paginated ledger and a streaming CSV of **all** matching entries.
- Totals and feature/type breakdowns aggregate the entire filtered dataset, not the current ledger page. Signed movements include gifts/transfers/refunds: do not label every credit “minting” or every debit “burning”.
- Daily movements, top 20 inflow recipients, current wallet supply, and payment amounts separated by **currency and status**. IRR values are stored **rial**, not toman. Coin balances are not cash revenue or profit.
- All-time reconciliation: current wallet versus the latest posted balance; negative balances; successive ledger-balance discontinuities; nonzero balances with no ledger evidence. Opening balances are not assumed to be zero. These checks deliberately ignore the date/type filters; platform/user filters still apply.
- Repeated nonempty reference IDs and discontinuity/mismatch samples help investigations. Shared references may be legitimate (for example multiple messages in one chat). Warnings are **not proof of fraud/leakage**. No automatic suspension, balance correction or reward change occurs.
- Economic configuration, feature pricing and settled-currency finance screens remain accessible through links. This does not invent cost-of-service, conversion rates, missing revenue or provider billing data.

## Full chat browsing

`GET /api/admin/v1/chats` returns `chats`, `total`, `page`, `pageSize`, `hasMore`, `scope`, and `retentionDays`. The default page size is 50 (maximum 100). Search, authorization, date/platform/status filters and ordering run **before** pagination. Search covers chat/internal-user/platform/public IDs, username, name and message text. `%` and `_` are literal search characters, not wildcards.

Sort values:
- `newest`, `oldest`: start time, deterministic ID tie breaker.
- `most_messages`, `least_messages`: stored message count.
- `most_chats`: the most active participant's conversation count **within the authorized, filtered scope**; this is distinct from message count.

Owners retain full access, other authorized roles still see reported conversations only. Empty conversations remain excluded. The existing keyset “older messages” button remains available inside each conversation. Server-side retention is **not disabled or extended**; deleted history cannot be recreated by pagination.

## Backup layout and schedule

There is **one daily backup job** (03:00 Asia/Tehran by default, plus manual runs). It is always a single encrypted `.json.gz.enc` document delivered in at most **18 MiB** parts to `BACKUP_OWNER_TELEGRAM_ID`, recorded as a restorable backup.

1. **Normal case (below both thresholds).** The daily encrypted backup is a **full** snapshot: `scope=full`, including `chat_messages`, `anon_messages` and `anon_threads.last_text`. It is therefore the recovery point for both operational data and conversation history. Nothing else is sent.
2. **Threshold reached.** Just before/during the export, the expanded JSON size or the compressed size is measured against two independent limits:
   - `BACKUP_HISTORY_EXPANDED_MAX_BYTES` (default **32 MiB** = `RESTORE_EXPANDED_MAX_BYTES`, so every full backup that passes is also restorable; about 73k messages in the synthetic benchmark).
   - `BACKUP_HISTORY_COMPRESSED_MAX_BYTES` (default **60 MiB**, below `BACKUP_MAX_BYTES` 64 MiB so the fallback engages before the hard size error).

   Option A (2026-12-14): the thresholds were previously 17/28 MiB, which forced the latest backup to lose messages much earlier than the restore budget requires. With parts of 18 MiB, a 60 MiB backup is 4 parts and still within the 8-part limit.

   As soon as either limit is crossed, the encrypted backup is **rebuilt as `scope=operational`** (no message bodies; `anon_threads.last_text` cleared; still schema `1.0.0`, still restorable) and handled by the same validation/encryption/part-splitting pipeline. Operational restore preserves newer history (message tables are staged in-database and reinstated; a conflicting parent aborts and rolls back; `HISTORY_PARENT_CONFLICT`). The full-history bytes are instead written to a **readable archive** (below), delivered to the same owner, and discarded from the server. This keeps the daily encrypted backup small enough to stay within Telegram and restore budgets while history remains recoverable in human-readable form. Once the instance is back under the thresholds the daily backup becomes full again.

### The readable `.html.gz` archive

- **Not a database backup.** A human-readable, offline, per-chat HTML document compressed as gzip (`hamchat_history_<archiveId>.html.gz`, or `hamchat_history_<archiveId>.partNNofMM.html.gz` when it exceeds 18 MiB). It is stored under the same restricted Telegram delivery and recorded as a backup record with schema `readable-v1`, trigger `readable_<trigger>` and status `archived` (never `delivered`/`restorable`). Full detail per row is in the JSON `<script type="application/json" class="history-row">` blocks; the HTML cards are the readable view.
- **Every currently retained record is included:** chats and their messages (text, media metadata, flags, report reference, timestamps, participant identities/platforms/age group), anonymous threads and messages (sender/recipient identity, text/media type, status, legacy snapshot). Actual media bytes and `mediaUrl` are not included; already-purged content cannot be recovered.
- **The readable archive is NOT restorable.** `validate_blob` rejects it with an explicit warning; `fetch_record_blob` and the restore pipeline refuse `schema_version` `readable-v1` (and legacy `history-html-v1`) with `READABLE_NOT_RESTORABLE`. Only the encrypted `scope` backup (schema `1.0.0`) is accepted by upload, server-history fetch, or bot forward restore. `execute_restore` requires schema `"1.0.0"`.
- **Delivery failure is surfaced, not silently dropped.** If the readable archive cannot be delivered, its `BackupRecord` is stored as `failed` and the owner receives a critical notification; the operational backup is still the restorable daily recovery point.
- **Hashes:** each part carries its own SHA-256; the readable record's checksum is SHA-256 of the ordered concatenation of part digests. Hashes are integrity checks, not signatures. Normal bot DMs are not end-to-end encrypted; protect the Telegram account and offline copies. Telegram copies are not deleted by DB retention.

### Graceful-shutdown checkpoint

In production, after workers drain and before adapters/DB close, a best-effort single operational backup runs with a **25-second budget**. It respects the automatic-backup toggle, runs one backup (no separate history archive), and cannot run on SIGKILL, OOM, network loss, or a Railway termination grace shorter than cleanup. Configure **at least 30 seconds** of platform shutdown grace. Daily success markers advance only on successful delivery; retries are throttled for five minutes.

### Recovery-point expectations

Daily backups reduce the history exposure window to approximately **one day**; the shutdown checkpoint can reduce it further for planned restarts. Neither schedule is a zero-loss guarantee. Application/Telegram sends and SQL commits are not atomic. For protection against sudden database loss (for **both** operational data and messages), enable and regularly test provider-managed PostgreSQL backups/PITR or an independent WAL archive where available.

## Recovery

Use the owner-only backup validation/restore workflow on the encrypted `.json.gz.enc` document (concatenate multipart pieces in order, or upload them together; the default web budget is limited — see [BACKUP_RESTORE.md](BACKUP_RESTORE.md)). The readable `.html.gz` archive may be **uploaded only to inspect/validate its type**; it cannot restore data. Restoring a new operational archive into a nonempty DB stages existing message tables inside the database, restores operational data, then reinstates the messages. If an older snapshot is missing/reassigns a parent or participant, recovery **rolls back** rather than erasing or misattributing newer history. The pre-restore emergency rollback snapshot remains a **full encrypted snapshot**.

## Verification

- `python -m pytest tests/ -q`
- `npm run test:postgres` (isolated disposable PostgreSQL only)
- `npm run build:panel && npm run check:panel`
- `node scripts/test-economy-panel.mjs` against a deliberately seeded local preview with the existing synthetic `preview` credentials and at least 51 nonempty conversations. Never run UI tests against production.

The added tests cover >50-chat pagination and search beyond page 1, sorting, sensitive-route authorization, ledger totals/checks, CSV, HTML escaping, forced multipart output, missing parts, delivery failure/cursors, successful owner upload recovery, idempotency, operational-history preservation/conflicts and dependency-profile safety. Real PostgreSQL tests exercise FK/sequence recovery and repeated anonymous-envelope opening.
