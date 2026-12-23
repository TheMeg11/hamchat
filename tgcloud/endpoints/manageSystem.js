import { db, tasks, EndpointError } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { adminNotifications, outboundMessages, paymentIssues } from '../schema.js';
import { requireEndpointAdmin, logAudit } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { nowDate } from '../lib/text.js';

const RUNNABLE_TASKS = new Set(['maintenanceTick', 'drainOutbox', 'dailyMaintenance']);

export default endpoint('manageSystem', async (input, ctx) => {
  const action = String(input?.action ?? '');

  if (action === 'mark_read') {
    await requireEndpointAdmin(ctx, 'monitoring.view');
    await db.update(adminNotifications).set({ read: true })
      .where(input?.id ? eq(adminNotifications.id, Number(input.id)) : eq(adminNotifications.read, false)).run();
    return { ok: true };
  }

  const admin = await requireEndpointAdmin(ctx, 'monitoring.manage');

  // Somebody looked into it; the record itself stays.
  if (action === 'resolve_issue') {
    const [row] = await db.update(paymentIssues).set({ resolvedAt: nowDate() })
      .where(and(eq(paymentIssues.id, Number(input?.id)), sql`${paymentIssues.resolvedAt} IS NULL`)).returning();
    if (!row) throw new EndpointError('NOT_FOUND', { code: 'NOT_FOUND' });
    await logAudit(admin.tgId, admin.role, 'payments.issue_resolved', 'payment_issue', String(row.id), { kind: row.kind, code: row.code });
    return { ok: true };
  }

  if (action === 'run_task') {
    const name = String(input?.task ?? '');
    if (!RUNNABLE_TASKS.has(name)) throw new EndpointError('Task cannot be started manually', { code: 'INVALID_TASK' });
    await tasks.enqueue(name, {}, { delay: 1 });
    await logAudit(admin.tgId, admin.role, 'system.task_started', 'task', name);
    return { ok: true };
  }

  // Ambiguous messages may already have reached the user, so only definite
  // failures can be retried; ambiguous ones can only be dismissed.
  if (action === 'retry_message') {
    const updated = await db.update(outboundMessages).set({
      status: 'pending', attempts: 0, nextAttemptAt: nowDate(), leaseUntil: null, apiAttempted: false, deadAt: null, updatedAt: nowDate(),
    }).where(and(
      eq(outboundMessages.id, Number(input?.id)), eq(outboundMessages.ambiguous, false),
      sql`${outboundMessages.status} IN ('failed', 'dead_letter')`,
    )).returning({ id: outboundMessages.id });
    if (!updated.length) throw new EndpointError('NOT_RETRYABLE', { code: 'NOT_RETRYABLE' });
    await logAudit(admin.tgId, admin.role, 'system.message_retried', 'outbox', String(updated[0].id));
    return { ok: true };
  }
  if (action === 'dismiss_message') {
    const removed = await db.delete(outboundMessages).where(and(
      eq(outboundMessages.id, Number(input?.id)), sql`${outboundMessages.status} IN ('failed', 'dead_letter', 'ambiguous')`,
    )).returning();
    if (!removed.length) throw new EndpointError('NOT_FOUND', { code: 'NOT_FOUND' });
    await logAudit(admin.tgId, admin.role, 'system.message_dismissed', 'outbox', String(removed[0].id), { status: removed[0].status });
    return { ok: true };
  }
  throw new EndpointError('Unsupported action', { code: 'INVALID_ACTION' });
});
