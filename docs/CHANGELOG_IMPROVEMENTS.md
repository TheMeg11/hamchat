# Improvement changelog — schema 4.0.0

> The lists below describe the first round. The hardening round of December 2026
> (matching, privacy, gifts, deletion, spam guard, restore, analytics) is in
> [FEATURE_HARDENING_PLAN.md](FEATURE_HARDENING_PLAN.md); its new tables are in
> `tgcloud/schema.js`, which is the only complete list.

Date: 2026-12-22. Branch: `arena/dbd19e5a-hamchat`. This records uncommitted local implementation work; no production migration, deployment, or push to `main` was performed.

## Schema and persistence changes

The schema remains SQLite/`sdk/db`, with no foreign keys and no destructive drop. The clean-install inventory contains **55 physical tables**. `SCHEMA_VERSION` is `4.0.0`; backup format version is `1`.

### Existing tables extended

- `users`: added `birth_date`, `birth_display`, and `registration_completed_at`. Existing Gregorian birth year/month/day and original calendar fields are retained.
- `queue_entries`: added `updated_at`, `expires_at`, `status`, `search_token`, `claim_token`, and `chat_id`; added `ix_queue_status_expiry` and `ix_queue_search_token`.
- `chats`: added partial unique indexes `uq_chats_active_user_a` and `uq_chats_active_user_b` for active participant-column claims.
- `invoice_orders`: added `status` and `charge_id`; added unique `uq_orders_charge`.
- `payments`: added `order_id` and `ix_payments_order`; status now also permits `failed` in addition to the existing succeeded/refunded states.
- `broadcast_campaigns`: added `updated_at`, `last_error`, `cancelled_by_tg_id`, `cancelled_at`, and `ambiguous_count`; added `ix_broadcast_updated`.
- `support_tickets`: added `kind`, `open_key`, `resolution`, `resolved_by_id`, `resolved_at`, and `last_message_at`; added unique `uq_tickets_open_key` for open-ticket deduplication.
- `backup_records`: added `format_version`, `schema_version`, `encrypted`, `checksum_algorithm`, `key_reference`, `error`, `started_at`, and `finished_at`.
- `outbound_messages`: added `lease_until`, `api_attempted`, `ambiguous`, `updated_at`, and `dead_at`; added `ix_outbox_lease`. Status values now include `processing`, `retryable`, `ambiguous`, `failed`, and `dead_letter` alongside the existing terminal states.

### New tables

- `chat_participants`: `id`, `chat_id`, `user_id`, `status`, `created_at`, `ended_at`; indexes `uq_chat_participant_pair`, `uq_chat_participant_active_user`, and `ix_chat_participants_chat`. The partial active-user unique index is the cross-side single-active-chat guard.
- `analytics_events`: `id`, `event`, `occurred_at`, `day`, `user_id`, `value`, `metadata`, `dedupe_key`, `created_at`; indexes `ix_analytics_event_day`, `ix_analytics_day`, and `ix_analytics_user`.
- `task_runs`: `id`, `task_name`, `status`, `started_at`, `finished_at`, `duration_ms`, `attempts`, `lease_until`, `error`, `created_at`; indexes `ix_task_runs_task_started` and `ix_task_runs_status`.
- `refunds`: payment/charge/admin/reason fields, lifecycle timestamps, attempts, lease/attempt token, ambiguous flag, Telegram result, coin/commission adjustment states, and idempotency key; indexes `ix_refunds_status` and `ix_refunds_admin`.
- `payment_adjustments`: payment ID, kind, amount, status, unique reference, note, and creation timestamp.
- `broadcast_recipients`: campaign/user pair, status, attempts/max attempts, next attempt, lease, attempt/ambiguity flags, error/sent timestamps; indexes `uq_broadcast_recipient`, `ix_broadcast_recipient_status`, and `ix_broadcast_recipient_lease`.

### Complete physical table inventory

```text
users, queue_entries, chats, chat_participants, chat_messages, blocks,
recent_pairs, friends, friendship_invites, profile_likes, reports, bans,
appeals, violation_logs, dictionary_words, allowlist_phrases,
coin_transactions, invoice_orders, payments, store_packages, member_profiles,
member_grants, shop_quotes, promo_codes, promo_uses, gift_events, referrals,
ref_wallet_txns, withdrawal_requests, daily_claims, anon_threads, anon_messages,
reconnect_requests, social_games, game_invites, app_settings, media_types,
bot_admins, role_permissions, audit_logs, security_events, admin_notifications,
admin_notes, admin_tags, user_pins, broadcast_campaigns, support_tickets,
support_messages, backup_records, outbound_messages, analytics_events,
task_runs, refunds, payment_adjustments, broadcast_recipients
```

`tests/backup.test.mjs` verifies that the explicit inventory and the schema declarations match exactly once, including physical table names. `tests/bootstrap.test.mjs` verifies the required indexes and schedule manifest on a clean isolated database.

## Application changes

- Registration/localization: Jalali picker, canonical date persistence, optional photo, resume/replay guards, trilingual support/terms/payment-support entry points.
- Matching/chat: durable queue states, expiry/cancellation, atomic claims, participant ledger, idempotent cleanup and orphaned-participant repair, and truthful search status.
- Payments/refunds: charge/order binding, replayable fulfillment, authorized Telegram refund workflow, dry-run/RBAC, ambiguous recovery, and manual ledger review.
- Support/analytics: durable tickets and resolution metadata; privacy-filtered event ledger and aggregate metrics.
- Operations: task runs/leases, outbox retry/ambiguity states, recipient-level broadcast progress/cancellation, and clean-install verification.
- Backup: full inventory, AES-256-GCM envelope, SHA-256 integrity/chunk checks, and isolated-only restore.

## Preserved policy and exclusions

Age bounds, gender choices/matching filters, referral percentages, withdrawal rules, and the existing automatic visual-gift refund behavior were not intentionally changed. No historical user backfill, production migration, real Stars purchase/refund, broadcast, user message, secret rotation, deployment, or direct push/merge to `main` was performed.

## Verification

- `npm test`: **50 passed, 0 failed** in the isolated Node 22/SQLite mock suite.
- `npm run check`: **79 tgcloud modules, 5 webapp files**, all static checks passed.
- Telegram calls remain mocked. External side effects are not exactly-once; ambiguous states require review. Logical backup is not a physical or transactionally consistent SQLite snapshot.

See [TESTING.md](TESTING.md), [ECONOMY_AUDIT.md](ECONOMY_AUDIT.md), and [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md) for operational details.
