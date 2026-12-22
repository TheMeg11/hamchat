// Durable, bounded task execution observability. Inputs are deliberately not
// stored because they can contain recipient lists or other sensitive data.
import { db } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { taskRuns } from '../schema.js';
import { addSeconds, nowDate } from './text.js';
import { recordAnalyticsEvent } from './analytics.js';

const TASK_LEASE_SEC = 15 * 60;

export async function beginTask(taskName, { now = nowDate() } = {}) {
  const [run] = await db.insert(taskRuns).values({
    taskName: String(taskName).slice(0, 80),
    status: 'running',
    startedAt: now,
    leaseUntil: addSeconds(now, TASK_LEASE_SEC),
    attempts: 1,
  }).returning();
  return run;
}

export async function finishTask(run, error = null, { now = nowDate() } = {}) {
  if (!run?.id) return null;
  const durationMs = Math.max(0, now.getTime() - run.startedAt.getTime());
  const [updated] = await db.update(taskRuns).set({
    status: error ? 'failed' : 'succeeded',
    finishedAt: now,
    durationMs,
    leaseUntil: null,
    error: error ? String(error.message ?? error).slice(0, 500) : null,
  }).where(and(eq(taskRuns.id, run.id), eq(taskRuns.status, 'running'))).returning();
  if (updated?.length && error) {
    await recordAnalyticsEvent('task_failed', {
      at: now,
      metadata: { task: run.taskName },
      dedupeKey: `taskfailed:${run.id}`,
    }).catch(() => {});
  }
  return updated ?? null;
}

export async function recoverStaleTaskRuns({ now = nowDate(), limit = 20 } = {}) {
  const nowSec = Math.floor(now.getTime() / 1000);
  const stale = await db.select().from(taskRuns).where(and(
    eq(taskRuns.status, 'running'),
    sql`((${taskRuns.leaseUntil} IS NOT NULL AND ${taskRuns.leaseUntil} <= ${nowSec}) OR (${taskRuns.leaseUntil} IS NULL AND ${taskRuns.startedAt} < ${nowSec - TASK_LEASE_SEC}))`,
  )).limit(limit).all();
  let recovered = 0;
  for (const run of stale) {
    const finished = await finishTask(run, new Error('Task lease expired; inspect the worker and retry safely'), { now });
    if (finished) recovered++;
  }
  return recovered;
}

export async function withTaskObservability(taskName, fn) {
  const run = await beginTask(taskName);
  try {
    const result = await fn();
    if (result && result.ok === false) {
      await finishTask(run, new Error(result.reason ?? 'Task returned a failure result'));
    } else {
      await finishTask(run);
    }
    return result;
  } catch (error) {
    await finishTask(run, error).catch(() => {});
    throw error;
  }
}
