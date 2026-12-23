# Security and privacy — Telegram Serverless edition

This guide describes the current branch. It supersedes older password-session, PostgreSQL, Railway, and Bale security notes.

## Access control

Mini App endpoints authenticate the caller from platform-verified `ctx.initData.user` data and apply `requireEndpointAdmin(ctx, permission)`. Bot admin roles and permissions are stored separately; `bot_admins.permissions` holds one admin's own switches and overrides the role when set (null follows the role). Owner-only permissions are stripped from both; owner IDs are configured in `config:owner_ids`. Sensitive administration mutations use audit records where provided by the endpoint.

There is no application password login, TOTP enrollment, Railway session cookie, or custom CSRF session system in this branch. Do not reintroduce those stale controls as if they were present.

Payment refunds require `payments.refund`; withdrawal decisions use the `withdrawals.manage` endpoint permission; support viewing/reply uses the support permissions. A database function being callable internally is not a substitute for checking the relevant endpoint/admin boundary.

## Secrets and configuration

- No bot token, production database URL, Railway variable, or backup key is committed to Git.
- Owner IDs and the backup encryption key use serverless KV. Backups cannot be opened without the keys in kv; see BACKUP_AND_RESTORE.md for what that means.
- `.tgcloud/` credentials and any local CLI state must remain ignored and never be published.
- Support composition rejects banking credentials and does not intentionally copy private chat transcripts into tickets. Analytics metadata filters private text fields.

## Bans and in-bot administration

Every ban (panel, `/admin`, reports, word filter) goes through `lib/sanctions.js`: it ends the running chat and search, tells the member why and until when, and automatic bans never hit administrators. In `/admin`, a ban needs a chosen duration, and a coin change needs a reason and a confirmation, as in the panel. The word filter compares whole words, so ordinary words that merely contain an offensive one pass.

## Financial and data integrity

Wallet updates use guarded balance statements and unique idempotency references. Stars orders bind immutable payer/recipient/currency/amount data and charge IDs. Refund and withdrawal records retain explicit review states when a ledger adjustment cannot be completed safely.

SQLite has no foreign keys or multi-statement transactions in this runtime. Application code must preserve logical integrity with conditional writes, unique constraints, and recovery records. A database status alone never proves that an external Telegram refund or message was delivered.

## Backup and retention

Backups are encrypted with AES-256-GCM, each with its own key, and expire when that key is destroyed. A restore can only write to a database marked by the owner that holds no real members and no payments; a live bot can only validate a file.

`dailyMaintenance` removes: chat messages after `privacy.chatRetentionDays` (30), finished outbox rows after 7 days, task runs and error records after 30, notices after 90, analytics events after 120 and activity days after 180. Audit records and financial records are kept.

## Deleting a member

Owner only, with a typed phrase and a reason, and refused while a withdrawal, refund or purchase is open. Personal rows and the text of the member's chats are deleted, also for the other side. Money records stay without a person, under a negative number. The audit record holds the reason code only. An interrupted deletion is finished by the minute task. kv keeps the internal number and sign-up time, so that a restored backup deletes the member again.

## Spam and profile review

Points for bursts, repeated texts, many strangers and contact details lead to a reminder, slower sending, a pause and finally the administrators' list. This never bans. Swearing leads to temporary bans only (`moderation.profanityEscalationHours`); a permanent ban is always a person's decision. Photos, videos and bios are hidden from others until reviewed, unless the owner chooses otherwise.

## Audit and errors

Every changing panel endpoint records who, what, the result, the values before and after where there are any, and an operation number; failures and refusals too. The code never changes or removes audit rows, except to take a deleted member out of them. Error records contain the place and a code, never the text.

See [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md) and [ECONOMY_AUDIT.md](ECONOMY_AUDIT.md).

## Verification limits

The local suite mocks Telegram and uses disposable SQLite. It is not a penetration test, a live payment test, or proof of production configuration. The bot is for adults: the rules require 18+, and the birthday picker and the server accept only dates that make the member at least 18. The date is self-declared; there is no document-based age verification.
