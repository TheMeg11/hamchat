# Encrypted logical backup and isolated restore

## What this is

`tgcloud/lib/backup.js` exports the current SQLite schema as a versioned logical JSON snapshot. The current inventory contains **61 table definitions**, including users, matching/chat state, financial ledgers, support tickets, analytics, task/outbox state, refunds, and broadcast recipient progress. The inventory is shared with clean-install verification; it is not a fixed 14-table subset.

This is **not** a physical SQLite file, a transactionally consistent cross-table snapshot, or a production restore endpoint. Tables are read in bounded 500-row keyset pages. A write concurrent with the export can make the logical view inconsistent across tables. Use a provider-level snapshot or a controlled maintenance window when that consistency is required.

## Format and encryption

- Logical format: `hamchat-logical-backup`, format version `1`.
- Envelope format: `hamchat-backup-envelope`, format version `1`.
- Schema version: `4.0.0` (`SCHEMA_VERSION`).
- Encryption: AES-256-GCM with a fresh 12-byte IV.
- Integrity: SHA-256 of the plaintext snapshot, plus per-chunk SHA-256 values for chunked envelopes.
- Key reference: `kv:config:backup_encryption_key`; the key itself is never placed in the backup document or repository.

The key is generated once and stored in serverless KV as raw 32-byte key material encoded for storage. **KV is not a backup of its own key.** Keep an offline, access-controlled copy of the key/secret outside the repository and outside the Telegram backup. Losing that key makes the encrypted export unrecoverable; losing the export makes the key insufficient by itself.

Small ciphertext is inline in the JSON manifest. Larger ciphertext is split into chunks with byte lengths and checksums. The manifest is sent after data chunks so it can serve as a completion marker. Telegram/API delivery failures are recorded on `backup_records`; a sent message ID is not independent proof that every recipient downloaded every part.

## Restore safety

`restoreBackup` fails closed unless both of these explicit options are true:

```js
{ isolatedDatabase: true, allowRestore: true }
```

It also requires every inventoried table to be empty. There is deliberately no production restore endpoint in this work. Restore is only for a disposable, isolated test database created by the test harness or an operator-controlled recovery environment.

The restore path verifies the envelope version/schema, decrypts and authenticates the payload, checks the plaintext checksum, validates table inventory/counts and primary keys, and only then inserts rows. A non-empty target returns `RESTORE_REQUIRES_EMPTY_DATABASE`; a non-isolated call returns `RESTORE_ISOLATED_ONLY`.

SQLite has no multi-statement transaction in this runtime. If an insertion fails partway through, do not assume the target is clean or reusable; discard the disposable database and start again from a verified export. The application does not claim an atomic restore.

## Recovery procedure

1. Keep the encrypted manifest and every data part together, and retain the offline key copy separately.
2. Create a fresh isolated database with the current schema and verify it is empty.
3. Validate the document and all chunk checksums before inserting anything.
4. Restore only with both explicit isolated-restore flags.
5. Verify table counts, representative financial rows, timestamps, and application invariants in that isolated database.
6. Never point the restore flags at a production database, and never commit backups or key material to Git.

For large databases, assess memory, Telegram file-size, and task API-call limits before scheduling delivery. A logical export must not be represented as a complete disaster-recovery solution without a separately validated large-export/physical-snapshot procedure.

See [TESTING.md](TESTING.md) for tamper, chunk-boundary, inventory, and empty-target restore tests and [CHANGELOG_IMPROVEMENTS.md](CHANGELOG_IMPROVEMENTS.md) for the schema version inventory.
