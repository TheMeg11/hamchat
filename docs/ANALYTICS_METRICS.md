# Analytics metrics and privacy

`tgcloud/lib/analytics.js` provides a small event ledger and aggregate queries for the zero-user launch. It does not create users, matches, messages, online counts, or revenue estimates. All values come from persisted rows or are explicitly empty.

## Event ledger

The allowed event names are registration/search/match lifecycle events, payment/refund events, task/outbox/broadcast failures, Telegram API errors, and database errors. Events contain an internal user ID when needed, a UTC timestamp/day, an optional integer value, and a deduplication key.

Message text, profile content, support bodies, phone numbers, email addresses, payment charge IDs, credentials, and private notes are not event payloads. Metadata keys are filtered against private-field patterns and only scalar values are retained. Analytics rows are not a replacement for the financial ledger, support transcript, or audit log.

## Date ranges and empty results

`getAnalyticsMetrics({ from, to })` accepts UTC calendar dates. The default range is the current UTC day plus the preceding 29 days. `from` and `to` are inclusive date boundaries; invalid or reversed ranges fail closed.

- Counts and sums with no matching rows are returned as numeric zero where the API defines a zero.
- Median waiting time is `null` when there are no `match_found` values.
- Average waiting time is `null` when there are no matching match events.
- Retention ratios are `null` when a cohort has not reached the corresponding eligibility window.
- Completion and cancellation rates are zero when their denominator is zero; they are not presented as 100% or as a fabricated trend.

Current queue/chat/outbox health is a point-in-time view. Historical event and economic aggregates use the requested range.

## Metric definitions

### Acquisition and retention

- `totalRegistrations`: users whose `registered_at` falls in the range.
- `referralRegistrations`: those users with a referrer.
- `completedRegistrations`: those users with `registration_completed_at`.
- `completionRate`: completed registrations divided by registrations in the same cohort range.
- DAU/WAU/MAU: distinct users seen in the corresponding trailing 1/7/30-day window ending at the range end.
- Day 1/7/30 retention: users seen at or after the relevant anniversary and no later than the measurement time, divided only by users old enough to be eligible. Immature cohorts do not count as failures.

### Matchmaking

`search_started`, `search_cancelled`, `search_expired`, `search_abandoned`, `match_found`, and `match_rejected` provide lifecycle counts. `match_found.value` is the average persisted queue wait in seconds for that match. The API calculates both average and exact median from all matching values in the range using ordered point lookups; it does not silently substitute a first-N sample.

`matchSuccessRate` is match events divided by search-start events. It is an operational ratio, not a guarantee that every match was accepted or delivered.

### Economy

The economy section keeps the units separate:

- `grossStars`: XTR on payments in `succeeded` or `refunded` state in the range.
- `refundStars`: XTR on completed refund records in the range.
- `netStars`: gross minus completed refunds; ambiguous refunds are not subtracted.
- `successfulPurchases` and `refundCount`: record counts, not unique users.
- `coinIssuance`, `coinConsumption`, `freePromotionalCoinIssuance`, and `paidCoinIssuance`: sums from coin ledger entries. Referral Toman commission is not mislabeled as coin revenue.

### Reliability

The reliability section reports failed task runs, stale outbox leases, ambiguous outbox records, dead letters, failed broadcasts, and error-severity security events. These are inspection signals, not proof that Telegram delivery succeeded or that a manual review is complete.

See [ECONOMY_AUDIT.md](ECONOMY_AUDIT.md) for settlement/refund semantics and [TESTING.md](TESTING.md) for the zero-data, median, retention, privacy, and economic-separation tests.
