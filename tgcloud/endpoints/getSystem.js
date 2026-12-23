import { db } from 'sdk';
import { desc } from 'sdk/db';
import { adminNotifications } from '../schema.js';
import { requireEndpointAdmin } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { BOT_SETUP_VERSION, SCHEMA_VERSION, getBotUsername, getWebAppUrl } from '../lib/config.js';

export default endpoint('getSystem', async (_input, ctx) => {
  await requireEndpointAdmin(ctx, 'monitoring.view');
  const [outbox, problems, lastRuns, failedRuns, notifications, botUsername, webappUrl] = await Promise.all([
    db.all('SELECT status, COUNT(*) AS count FROM outbound_messages GROUP BY status'),
    // Message bodies are deliberately not returned here.
    db.all(`SELECT id, chat_id AS chatId, method, status, attempts, last_error AS lastError, updated_at AS updatedAt
            FROM outbound_messages WHERE status IN ('ambiguous', 'failed', 'dead_letter') ORDER BY id DESC LIMIT 30`),
    db.all(`SELECT task_name AS taskName, status, started_at AS startedAt, duration_ms AS durationMs, error
            FROM task_runs WHERE id IN (SELECT MAX(id) FROM task_runs GROUP BY task_name) ORDER BY task_name`),
    db.all(`SELECT id, task_name AS taskName, started_at AS startedAt, error FROM task_runs WHERE status = 'failed' ORDER BY id DESC LIMIT 15`),
    db.select().from(adminNotifications).orderBy(desc(adminNotifications.id)).limit(30).all(),
    getBotUsername(),
    getWebAppUrl(),
  ]);
  return {
    outbox: Object.fromEntries(outbox.map((r) => [r.status, Number(r.count)])),
    problems, lastRuns, failedRuns, notifications,
    info: { botUsername, webappUrl, schemaVersion: SCHEMA_VERSION, botVersion: BOT_SETUP_VERSION },
  };
});
