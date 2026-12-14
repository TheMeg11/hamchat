# Economic observability and independent history archives (2026-12-14)

## Owner economic health

Open **سلامت اقتصادی ربات** (`/economy-health`) as the web owner. This is separate from the existing economic configuration and cash-finance reports. Server-side owner checks protect the report, complete CSV export and history-backup controls, regardless of menu visibility or preview role.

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

1. **Operational backup:** existing daily Tehran schedule (03:00 by default), AES-encrypted `.json.gz.enc`. New `scope=operational` archives omit `chat_messages`, `anon_messages` and the `anon_threads.last_text` duplicate. Small conversation/thread **metadata** remains to maintain foreign keys for reports, games, reconnects and administrative records. Other business records, including moderation evidence, are intentionally retained.
2. **Full history:** first automatic run and every 10 days after the last successfully delivered full export, unencrypted `.html` parts. Includes all **currently retained** chats, anonymous threads, messages/replies, media metadata/file IDs, and minimal identity dependencies. Already purged content and actual media bytes are not recoverable from this archive.
3. **Daily history changes:** on intermediate days, new messages plus a 48-hour overlap to cover recently committed concurrent work and changes to read status; metadata/dependency rows accompany the export. Duplicate rows across archives are expected and safely skipped on recovery. The full 10-day export provides a new base. Keep the base plus subsequent incremental archives.
4. **Graceful-shutdown checkpoint:** in production, after workers drain and before adapters/DB close, try a small operational backup (10-second budget), then a history change archive (10 seconds). This respects the automatic-backup toggle. It cannot run on SIGKILL, OOM, network loss, or a Railway termination grace period shorter than cleanup. Configure **at least 30 seconds** of platform shutdown grace (more if draining slow workers). This code cannot change the hosting account's termination policy.

The first history export is attempted **before automatic history retention**, so an upgrade cannot purge old records before the first archive. Automatic retention pauses if archival is disabled/unavailable or successful delivery is over 24 hours old. Monitor disk and alerts if a delivery outage persists. Explicit account-deletion/privacy operations are not overridden. Pausing automatic backup pauses scheduled exports; owner-requested manual exports remain available.

Daily primary success markers advance only on successful delivery. History cursors advance only after **every** file and the final success receipt have been delivered. Retries have a five-minute throttle. An interrupted partial export may appear in Telegram, but does not count as a completed checkpoint. Do not recover from an incomplete set. After a transient failure, the next attempt uses the previous successful cursor.

### HTML files

- The checked-in super-admin stylesheet is embedded, with the panel's dark colors, RTL cards and native collapsible identity details. Files open offline; no React runtime, CDN, JavaScript, token, or live API is needed.
- Message text and file IDs are HTML-escaped. Recovery JSON is inert `application/json`, escapes HTML delimiters, and has a restrictive CSP. Never execute an archive's contents as code.
- Each independently readable part targets 8 MiB. Every caption states the **message count in that file**, ordinary/anonymous counts, parent-record counts, byte size, part number and SHA-256. A final Telegram receipt identifies a fully delivered archive.
- Each part has its own SHA-256; the backup record's history checksum is SHA-256 of the ordered concatenation of **part hex digests**. Fetch-from-history checks individual digests plus this aggregate before validation. Uploaded files have structural/count validation, not an independent proof of authenticity.
- No encryption, at the owner's explicit request. Normal bot DMs are **not end-to-end encrypted**. Protect the Telegram account/devices and offline copies. Hashes are integrity checks, not signatures. Files delivered to Telegram are not automatically deleted by DB retention.

## Recovery

Use the existing owner-only backup validation/restore workflow. It accepts the primary encrypted file or **all HTML parts from one archive**; files can be selected together. Do not mix archives. HTML parts can be concatenated in any order for validation; metadata table order is imposed on import. The default web upload budget is 8 files and 64 MiB combined, and the parser honors `RESTORE_MAX_BYTES`; oversized sets fail explicitly rather than truncate. For larger exports, plan an isolated recovery with sufficient configured budgets and staged imports; never increase budgets blindly on a small production instance.

Recommended order on an empty recovery database:
1. Restore the latest operational archive.
2. Import every part of the latest full HTML history archive.
3. Import later incremental archives in chronological order.
4. Validate record counts, wallet reconciliation, bot delivery and scheduler state before reopening production.

HTML import is non-destructive and idempotent for existing records. It never restores balances, privileges or settings. Missing users (for example registered between the two snapshots) are **inactive historical placeholders with zero balance**, not reconstructed operational accounts; existing users are never overwritten. Missing chats are marked ended, anonymous threads blocked, and stale live-balance pointers cleared. Identity/content conflicts or missing parents abort the transaction. PostgreSQL sequences are resynchronized after inserts.

Restoring a new operational archive into a nonempty DB stages existing message tables **inside the database**, restores operational data, then reinstates the messages. If an older snapshot is missing/reassigns a parent or participant, recovery **rolls back** rather than erasing/misattributing newer history. Use a compatible newer operational snapshot or a separate empty recovery database. Old full archives keep their original replacement semantics. The emergency rollback snapshot before an explicit restore intentionally remains a **full encrypted snapshot**, not a lightweight daily backup.

### Recovery-point expectations

Daily exports normally reduce the history exposure window from 10 days to approximately **one day**; the shutdown checkpoint can reduce it further for planned restarts. Neither schedule is a zero-loss guarantee. Application/Telegram sends and SQL commits are not atomic. For protection against sudden database loss (for **both** operational data and messages), enable and regularly test provider-managed PostgreSQL backups/PITR or an independent WAL archive where available. These require hosting/storage configuration and are not enabled by this PR.

## Verification

- `python -m pytest tests/ -q`
- `npm run test:postgres` (isolated disposable PostgreSQL only)
- `npm run build:panel && npm run check:panel`
- `node scripts/test-economy-panel.mjs` against a deliberately seeded local preview with the existing synthetic `preview` credentials and at least 51 nonempty conversations. Never run UI tests against production.

The added tests cover >50-chat pagination and search beyond page 1, sorting, sensitive-route authorization, ledger totals/checks, CSV, HTML escaping, forced multipart output, missing parts, delivery failure/cursors, successful owner upload recovery, idempotency, operational-history preservation/conflicts and dependency-profile safety. Real PostgreSQL tests exercise FK/sequence recovery and repeated anonymous-envelope opening.
