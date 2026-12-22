# HamChat zero-user launch — improvement implementation plan

Status: **implemented and locally validated; production launch remains an operator decision**.

Assigned branch: `arena/dbd19e5a-hamchat` (the session branch; no merge, deployment, production migration, or direct push to `main` is permitted by this session).

## 1. Current architecture and audit scope

The repository is a JavaScript ES-module application for Telegram Serverless (`@tgcloud/cli` 0.3.0). It has no runtime npm dependencies and no Node built-ins in `tgcloud/`. The active paths are:

- `tgcloud/schema.js`: the SQLite schema DSL. There are no foreign keys; integrity relies on atomic statements, unique indexes, and domain checks.
- `tgcloud/handlers/`: `message`, `callback_query`, `pre_checkout_query`, and `my_chat_member` update entry points.
- `tgcloud/lib/routers/`: registration, command, callback, chat, store, and admin routing.
- `tgcloud/lib/`: users, dates, i18n, matchmaking, chat, economy, commerce, referral wallet, outbox, backup, and admin authorization.
- `tgcloud/tasks/` and `tgcloud.jsonc`: at-most-once scheduled/background work. There are no continuously running timers.
- `tgcloud/endpoints/` and `webapp/`: verified-Telegram-user Mini App administration endpoints and the zero-build panel.
- `tests/`: Node 22 `node:test` tests using an in-memory `node:sqlite` SDK mock and mocked Telegram API.
- `.github/workflows/`: CI validation and a separate deployment workflow. Deployment is inspected only, never executed.

The baseline audit was performed before implementation. The existing 18 tests and static checker passed locally. No production database, bot, webhook, payment, refund, broadcast, or deployment operation was run.

## 2. Dependency map

```text
schema/bootstrap + isolated SDK test harness
  ├─ birthday picker + registration FSM + profile-photo opt-in
  ├─ centralized trilingual strings + support/terms commands
  ├─ queue lifecycle + atomic chat guard + cold-start status
  │    └─ chat UX, search notifications, analytics events
  ├─ payment settlement + explicit refund workflow + economy reporting
  ├─ analytics aggregates + task/outbox/broadcast observability
  └─ complete backup inventory + encrypted export + isolated restore validation
```

The schema and atomic persistence primitives come first because the birthday draft, recoverable search state, idempotent payments, analytics events, outbox leases, broadcast recipient progress, and backup inventory all depend on durable records. User-facing flows are then connected to those primitives. Financial policy is audited and exposed through configuration; no referral percentage, age limit, gender rule, or withdrawal rule is changed.

## 3. Existing problems discovered

1. Registration still contains a mandatory free-text birthday branch and a mandatory photo branch. The existing Jalali validator has no picker navigation, callback expiry, or canonical source-date representation.
2. `isRegistered` does not require a canonical birthday, and several business messages are hardcoded rather than using the selected language.
3. Queue rows have no persistent status, expiry timestamp, claim token, or cancellation state. Matching removes queue rows before chat creation and does not revalidate both users immediately before insertion. Chat creation has no database-level single-active-chat constraint.
4. The empty-queue screen does not show truthful elapsed waiting state, recovery instructions, cancellation, or referral invitation.
5. Stars settlement is mostly idempotent but an interrupted order claim can be difficult to recover. Refund handling only changes a database status; it does not call Telegram's official refund API or record an auditable refund lifecycle.
6. Support tables exist but there is no complete user ticket flow, duplicate-open-ticket guard, resolution metadata, `/terms`, `/support`, or `/paysupport` command implementation.
7. The outbox has a `sending` state without a lease. A crashed worker can leave it there indefinitely. Broadcasts persist only a cursor, so concurrent/interrupted workers can repeat a recipient batch.
8. The logical backup reads only 14 tables with fixed row limits, is not encrypted, and has no controlled restore workflow. The schema contains substantially more financial, moderation, support, operational, and analytics-relevant tables.
9. Analytics are mostly dashboard aggregates. There is no consistent event ledger, date-range metrics API, retention calculation, or reliability health view.
10. Configuration setters accept negative or non-finite financial/reward values. Existing documentation contains stale references and claims that do not match this JavaScript/Serverless codebase; the economy audit will distinguish actual behavior from documentation.

## 4. Implemented order

1. Add the schema/versioned persistence primitives and isolated clean-install verification.
2. Implement pure birthday conversion/validation and the inline picker; remove mandatory free-text/photo registration steps.
3. Centralize new user-facing strings and implement terms, support, payment support, and ticket persistence.
4. Make queue claims, cancellation, expiration, chat creation, and chat controls atomic and localized; add cold-start status and referral invitation.
5. Harden payment settlement and implement authorized, dry-run-capable Telegram Stars refunds with explicit states.
6. Add analytics events/aggregates and configuration validation; document the actual economy rather than inventing an exchange rate.
7. Add outbox leases, bounded retries, task runs, and recipient-level broadcast recovery.
8. Inventory every schema table, implement versioned encrypted backup serialization and isolated restore validation, and document recovery.
9. Expand unit/integration/concurrency/recovery tests, run all checks, and reconcile documentation with implementation.

## 5. Database changes required

The final schema remains SQLite-only. The implemented persistent structures include:

- Canonical birthday fields and original-calendar display data on `users`.
- Queue status, expiry, claim token, and chat association fields on `queue_entries`.
- Partial unique indexes for active chat participation (with canonical participant ordering) and supporting indexes.
- Analytics event and task-run tables; refund records; broadcast recipient progress; backup metadata/chunk metadata where needed.
- Support ticket kind, open-ticket dedupe key, resolution fields, and appropriate unique/index constraints.
- Outbox lease, retry, ambiguity, and terminal-state fields.
- Backup format/schema/encryption metadata.

No historical user migration is intended. Existing schema definitions are retained and extended; destructive drops, production initialization, and production migrations are not part of this work. Exact final columns/indexes and schema version are listed in `docs/CHANGELOG_IMPROVEMENTS.md`.

## 6. Tests implemented and run

- Pure Jalali/Gregorian conversion, leap years, month lengths, impossible/future dates, age boundaries, picker navigation/pagination/cancel/expiry/replay, and all three languages.
- Registration interruption/resume, optional photo, incomplete-registration matchmaking rejection, and duplicate callbacks.
- Payment duplicate updates, interrupted settlement recovery, refund authorization/state transitions, dry runs, and mocked Telegram errors.
- Simultaneous match requests, cancellation during a claim, duplicate chat prevention, wallet idempotency, and failed-delivery recovery.
- Outbox lease crash/expiry, bounded retries, ambiguous responses, concurrent workers, and broadcast interruption/resumption/cancellation.
- Analytics zero data/date ranges/retention/economy separation.
- Backup table inventory, serialization, checksum/tamper detection, encryption, malformed/incompatible documents, and restore only into an empty isolated test database.
- Clean database initialization and CI/static checks.

All Telegram API calls in tests are mocked. No real Stars purchase, refund, broadcast, or user message is used.

Local result: **50 tests passed, 0 failed**; `npm run check` passed for **79 tgcloud modules and 5 webapp files**. Additional isolated checks cover clean bootstrap, interrupted payment fulfillment, cancellation during a queue claim, broadcast resume/cancellation, and orphaned participant cleanup. See `docs/TESTING.md` for the coverage map and platform boundaries.

## 7. Risks and mitigations

- **No SQL transactions / external side effects:** use single-statement conditional updates, unique constraints, idempotency references, leases, and explicit recovery. Document that exactly-once Telegram delivery is impossible.
- **Serverless at-most-once tasks:** persist progress before/after each bounded batch and chain work with `tasks.enqueue`; never rely on module memory or timers.
- **Callback replay/stale keyboards:** bind short callback payloads to a server-side registration draft, nonce, timestamps, and expected stage; validate again at confirmation.
- **Financial inconsistency after an external refund:** record gross/refund/net separately, use idempotent ledger references, and surface any manual coin-adjustment review instead of hiding it.
- **Backup sensitivity and consistency:** encrypt sensitive exports with a key held outside the repository, verify checksums after decryption, and restrict restore to a fresh isolated database. A logical export is not a physical SQLite snapshot; document the consistency boundary.
- **Cold start:** never invent online counts, matches, or automated human-like messages. Use persisted search timestamps and truthful empty-queue messaging.

## 8. Explicitly excluded from scope

- PostgreSQL/SQLite historical migration or recovery of lost users.
- Railway, Bale, Rubika, external VPS, or a new payment gateway.
- Changes to age eligibility, gender options/matching policy, referral commission percentages, cash withdrawal rules, or automatic refunds.
- A wholesale admin-panel redesign, removal of games/features, fake users/counts/matches, or unsolicited automated chat messages.
- Production deployment, production database changes, real Telegram payments/refunds/broadcasts, secret changes, or direct pushes/merges to `main`.

## 9. Remaining launch gates

The implementation is ready for operator review, not for an unattended production cutover. Before launch, review legacy registrations without canonical birth dates, inspect existing active-chat/participant data before any schema migration, configure owner/RBAC and backup-key custody, and perform staging Telegram/task/payment/backup smoke tests. A logical backup does not replace a provider-level consistent snapshot. External Telegram calls remain non-atomic with SQLite, so ambiguous rows must be reconciled rather than blindly retried.

The referenced documentation is now present: `ECONOMY_AUDIT.md`, `ANALYTICS_METRICS.md`, `BACKUP_AND_RESTORE.md`, `TESTING.md`, `ZERO_USER_LAUNCH.md`, and `CHANGELOG_IMPROVEMENTS.md`.
