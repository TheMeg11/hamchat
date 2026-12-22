import { db } from 'sdk';
import { desc } from 'sdk/db';
import { auditLogs, securityEvents } from '../schema.js';
import { requireEndpointAdmin } from '../lib/adminCore.js';
import { clampInt } from '../lib/validators.js';

export default async function (input, ctx) {
  await requireEndpointAdmin(ctx, 'audit.view');
  const limit = clampInt(input?.limit, 1, 100, 50);
  const [logs, events] = await Promise.all([
    db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(limit).all(),
    db.select().from(securityEvents).orderBy(desc(securityEvents.createdAt)).limit(30).all(),
  ]);
  return { auditLogs: logs, securityEvents: events };
}
