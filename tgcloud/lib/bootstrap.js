// Reproducible, non-destructive clean-install verification for isolated tests.
import { db } from 'sdk';
import { sql } from 'sdk/db';
import * as schema from '../schema.js';
import { SCHEMA_VERSION, getOwnerIds, seedDefaults } from './config.js';
import { BACKUP_TABLE_INVENTORY } from './backup.js';

export const REQUIRED_SCHEDULED_TASKS = ['maintenanceTick', 'drainOutbox', 'dailyMaintenance', 'sendBackup'];
export const REQUIRED_INDEXES = [
  'uq_users_public_id', 'uq_users_referral_code', 'uq_users_anon_link_code',
  'ix_queue_status_expiry', 'uq_chats_active_user_a', 'uq_chats_active_user_b',
  'uq_chat_participant_active_user', 'ix_analytics_event_day', 'ix_outbox_lease', 'uq_broadcast_recipient',
  'uq_tickets_open_key', 'ix_refunds_status',
];

export function verifyScheduleManifest(manifest) {
  const schedules = manifest?.schedules ?? {};
  const tasks = Object.values(schedules).map((schedule) => schedule?.task);
  const missing = REQUIRED_SCHEDULED_TASKS.filter((task) => !tasks.includes(task));
  const invalid = Object.entries(schedules).filter(([, schedule]) => String(schedule?.cron ?? '').trim().split(/\s+/).length !== 5);
  return { ok: missing.length === 0 && invalid.length === 0, missing, invalid: invalid.map(([name]) => name) };
}

export async function verifyCleanInstall({ expectEmpty = true, manifest = null } = {}) {
  // Use the explicit inventory rather than SDK-private table metadata. The
  // inventory is shared with backup so a clean install cannot silently omit a
  // table that the logical exporter knows about.
  const inventory = BACKUP_TABLE_INVENTORY.map((item) => ({ ...item }));
  const tableNames = await db.all(sql`SELECT name FROM sqlite_master WHERE type = 'table'`);
  const indexNames = await db.all(sql`SELECT name FROM sqlite_master WHERE type = 'index'`);
  const actualTables = new Set(tableNames.map((row) => row.name));
  const actualIndexes = new Set(indexNames.map((row) => row.name));
  const missingTables = inventory
    .filter((item) => !actualTables.has(item.tableName) || !schema[item.name])
    .map((item) => item.tableName);
  const missingIndexes = REQUIRED_INDEXES.filter((name) => !actualIndexes.has(name));
  const userCount = await db.$count(schema.users);
  const owners = await getOwnerIds();
  const schemaRow = await db.get(sql`SELECT value FROM app_settings WHERE key = 'schema_version'`);
  const schedule = manifest ? verifyScheduleManifest(manifest) : { ok: true, missing: [], invalid: [] };
  let storedSchemaVersion = schemaRow?.value;
  if (typeof storedSchemaVersion === 'string') {
    try { storedSchemaVersion = JSON.parse(storedSchemaVersion); } catch { /* already a plain string */ }
  }
  return {
    ok: missingTables.length === 0 && missingIndexes.length === 0 && schedule.ok
      && (!expectEmpty || userCount === 0) && storedSchemaVersion === SCHEMA_VERSION,
    schemaVersion: SCHEMA_VERSION,
    tables: inventory.length,
    missingTables,
    missingIndexes,
    users: userCount,
    expectEmpty,
    ownerConfigured: owners.length > 0,
    ownerIdsValid: owners.every((id) => Number.isSafeInteger(id) && id > 0),
    schedules: schedule,
  };
}

export async function bootstrapCleanDatabase({ isolated = true, manifest = null } = {}) {
  if (!isolated) return { ok: false, reason: 'ISOLATED_DATABASE_REQUIRED' };
  await seedDefaults();
  const report = await verifyCleanInstall({ expectEmpty: true, manifest });
  return { ok: report.ok, report };
}
