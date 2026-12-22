// Scheduled/on-demand task: deliver logical JSON backup document to the owner.
import { runLogicalBackup } from '../lib/backup.js';
import { getSetting } from '../lib/config.js';

export default async function (input, _ctx) {
  if (input?.scheduled) {
    const cfg = await getSetting('backup');
    if (cfg?.autoBackupEnabled === false) return;
  }
  await runLogicalBackup({
    targetTgId: input?.targetTgId ?? null,
    triggeredBy: input?.triggeredBy ?? 'schedule',
  });
}
