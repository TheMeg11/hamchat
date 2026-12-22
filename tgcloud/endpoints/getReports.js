import { db } from 'sdk';
import { eq, and, desc, gte } from 'sdk/db';
import { reports, users } from '../schema.js';
import { requireEndpointAdmin } from '../lib/adminCore.js';
import { addSeconds, nowDate } from '../lib/text.js';
import { clampInt } from '../lib/validators.js';

export default async function (input, ctx) {
  await requireEndpointAdmin(ctx, 'reports.view');
  const status = String(input?.status ?? 'pending');
  const limit = clampInt(input?.limit, 1, 50, 25);

  const rows = status === 'all'
    ? await db.select().from(reports).orderBy(desc(reports.createdAt)).limit(limit).all()
    : await db.select().from(reports).where(eq(reports.status, status)).orderBy(desc(reports.createdAt)).limit(limit).all();

  const thirtyDaysAgo = addSeconds(nowDate(), -30 * 86400);
  const items = [];
  for (const r of rows) {
    const [reporter, reported, reporterFalse30d] = await Promise.all([
      db.select({ id: users.id, publicId: users.publicId, displayName: users.displayName, reportsSent: users.reportsSent })
        .from(users).where(eq(users.id, r.reporterId)).get(),
      db.select({ id: users.id, publicId: users.publicId, displayName: users.displayName, reportsReceived: users.reportsReceived, status: users.status })
        .from(users).where(eq(users.id, r.reportedId)).get(),
      db.$count(reports, and(
        eq(reports.reporterId, r.reporterId),
        eq(reports.status, 'false_report'),
        gte(reports.resolvedAt, thirtyDaysAgo),
      )),
    ]);
    items.push({
      ...r,
      reporter: reporter ? { ...reporter, falseReports30d: reporterFalse30d } : null,
      reported: reported ?? null,
    });
  }
  return { items };
}
