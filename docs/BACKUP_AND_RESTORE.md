# Encrypted backups and restore

## What a backup is

`tgcloud/lib/backup.js` writes all 69 tables as one logical JSON snapshot, encrypts
it and sends it to the owner as Telegram files. It is not a copy of the SQLite file
and not a consistent snapshot: tables are read one after another, so a write in the
middle can appear in one table and not in another.

- Encryption: AES-256-GCM. Integrity: SHA-256 of the plain text and of every part.
- Parts are at most 19 MB, because a bot can download only 20 MB. The manifest
  (`….json`) is sent last.
- `tests/backup.test.mjs` fails when a table of the schema is missing from the list.

## Keys and expiry

Every backup has its own key. It is wrapped by the master key
(`config:backup_encryption_key` in kv) and stored in `backup_records.wrapped_key`
and in kv `backupkey:<id>`. Backups never contain keys.

A bot cannot delete an old Telegram message, so a backup expires by destroying its
key: after `backup.retentionDays` (90, editable in the panel) `dailyMaintenance`
removes both copies and the file can no longer be opened by anybody.

Two limits to know:

- **kv is needed to open a backup.** If kv is lost as well as the database, the
  files are useless. The platform offers no export of kv; an owner who wants to
  survive that must keep a copy of the keys somewhere safe, and then expiry no
  longer holds for that copy.
- **Files made before this version** use the master key itself and cannot expire
  this way. Delete them by hand in the Telegram chat.

## Deleted members

A deleted member stays in older backups until those expire. The owner may end the
older backups with the deletion: a new one is made and the earlier keys are
destroyed a day later. After any restore the members deleted since then are deleted
again. For that, kv keeps `<internal number>:<sign-up time>` of deleted members: no
name, no Telegram ID, and nothing else.

## Restore

Panel, «پشتیبان‌گیری» → «بازگردانی», owner only. Steps:

`validating → validated → approved → running → completed` (or `rolled_back`,
`failed`, `cancelled`).

1. **Validate** a backup of this bot, or files forwarded to the bot (they are
   remembered for one hour). This downloads, decrypts and counts, and shows the
   numbers beside the present ones. It changes no data and is allowed anywhere.
2. **Mark the database for a restore.** Refused as soon as one real member or one
   payment exists. Without the mark nothing can be written, so a live bot can
   never be overwritten.
3. **Approve** by typing the shown phrase. The mark and the emptiness are checked
   again, and a backup of the present state is made and read back first.
4. The tables are replaced in small steps. A lost worker continues at the saved
   place within some minutes. During this time the bot answers everybody with the
   maintenance text and no other task runs.
5. The result is read back and compared with the file, row by row. Any difference
   loads the backup of step 3 again.
6. What was under way in the old data is stopped, so nothing happens twice:
   searches, chats, waiting messages, broadcasts and refunds. Refunds are marked
   for review by a person. Open withdrawals are counted and left for the owner.
7. The bot stays in maintenance. The owner checks and either **accepts** (the bot
   opens and the mark is removed) or **rolls back**.

Audit, security and backup records are merged, never replaced.

### After losing the database

Deploy the same code, let the owner open the bot, forward **all** files of the
newest backup to it, then follow the steps above. This works only while the kv
store of that bot still exists.

## Not verified

Everything above is tested against a local SQLite database and a simulated
Telegram. It has not been tried on Telegram's servers. Do one trial restore in a
separate test bot before you rely on it. The time for a large database is unknown;
one step runs for at most about 20 seconds, after opening the file.
