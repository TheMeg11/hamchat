// Scheduled/on-demand encrypted logical backup task with durable observability.
import { runLogicalBackup } from '../lib/backup.js';
import { closedForRestore, getSetting } from '../lib/config.js';
import { withTaskObservability } from '../lib/taskObservability.js';

async function send(input) {
  // Half-loaded tables are not worth keeping.
  if (await closedForRestore()) return { ok: true, skipped: true };
  if (input?.scheduled) {
    const cfg = await getSetting('backup');
    if (cfg?.autoBackupEnabled === false) return { ok: true, skipped: true };
  }
  return await runLogicalBackup({
    targetTgId: input?.targetTgId ?? null,
    triggeredBy: input?.triggeredBy ?? 'schedule',
  });
}

export default async function (input, _ctx) {
  return await withTaskObservability('sendBackup', () => send(input));
}
