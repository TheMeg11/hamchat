import { db } from 'sdk';
import { desc } from 'sdk/db';
import { adminNotifications } from '../schema.js';
import { can, requireEndpointAdmin } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { callsLastDay } from '../lib/health.js';
import { BOT_SETUP_VERSION, SCHEMA_VERSION, getBotUsername, getWebAppUrl } from '../lib/config.js';

export default endpoint('getSystem', async (_input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'monitoring.view');
  const [outbox, problems, lastRuns, failedRuns, notifications, botUsername, webappUrl, errors, calls, waiting, issues] = await Promise.all([
    db.all('SELECT status, COUNT(*) AS count FROM outbound_messages GROUP BY status'),
    // Message bodies are deliberately not returned here.
    db.all(`SELECT id, chat_id AS chatId, method, status, attempts, failure_kind AS failureKind, last_error AS lastError, updated_at AS updatedAt
            FROM outbound_messages WHERE status IN ('ambiguous', 'failed', 'dead_letter') ORDER BY id DESC LIMIT 30`),
    db.all(`SELECT task_name AS taskName, status, started_at AS startedAt, duration_ms AS durationMs, error
            FROM task_runs WHERE id IN (SELECT MAX(id) FROM task_runs GROUP BY task_name) ORDER BY task_name`),
    db.all(`SELECT id, task_name AS taskName, started_at AS startedAt, error FROM task_runs WHERE status = 'failed' ORDER BY id DESC LIMIT 15`),
    db.select().from(adminNotifications).orderBy(desc(adminNotifications.id)).limit(30).all(),
    getBotUsername(),
    getWebAppUrl(),
    // Places that failed in the last day. `detail` holds codes only.
    db.all(`SELECT json_extract(detail, '$.source') AS source, json_extract(detail, '$.area') AS area, json_extract(detail, '$.code') AS code,
              json_extract(detail, '$.temporary') AS temporary, COUNT(*) AS count, MAX(created_at) AS lastAt
            FROM security_events WHERE kind = 'runtime_error' AND created_at >= unixepoch() - 86400 GROUP BY 1, 2, 3, 4 ORDER BY count DESC LIMIT 20`),
    callsLastDay('bot'),
    db.get(`SELECT COUNT(*) AS count, MIN(created_at) AS oldest FROM outbound_messages WHERE status IN ('pending', 'retryable')`),
    can(admin, 'payments.view')
      ? db.all(`SELECT id, kind, code, amount, user_id AS userId, created_at AS createdAt FROM payment_issues WHERE resolved_at IS NULL AND kind <> 'refused' ORDER BY id DESC LIMIT 20`) : [],
  ]);
  const errorCount = errors.reduce((sum, row) => sum + Number(row.count), 0);
  return {
    outbox: Object.fromEntries(outbox.map((r) => [r.status, Number(r.count)])),
    health: { errors, errorCount, calls, waiting: Number(waiting?.count ?? 0), oldestWaiting: waiting?.oldest ?? null },
    issues, problems, lastRuns, failedRuns, notifications,
    info: { botUsername, webappUrl, schemaVersion: SCHEMA_VERSION, botVersion: BOT_SETUP_VERSION },
  };
});
