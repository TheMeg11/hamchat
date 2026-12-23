import { db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { reports, users } from '../schema.js';
import { requireEndpointAdmin, logAudit } from '../lib/adminCore.js';
import { decideReport } from '../lib/reportFlow.js';
import { closeUserActivity, sanctionBlock } from '../lib/adminOps.js';

export default async function (input, ctx) {
  const admin = await requireEndpointAdmin(ctx, 'reports.resolve');
  const reportId = Number(input?.reportId);
  const action = String(input?.action ?? '');
  const note = String(input?.note ?? '').slice(0, 1000);
  if (!Number.isSafeInteger(reportId) || reportId <= 0) {
    throw new EndpointError('Valid reportId required', { code: 'INVALID_REPORT_ID' });
  }
  const isBan = action === 'temp_ban' || action === 'perm_ban';
  if (isBan) {
    const report = await db.select().from(reports).where(eq(reports.id, reportId)).get();
    const target = report ? await db.select().from(users).where(eq(users.id, report.reportedId)).get() : null;
    const blocked = target ? await sanctionBlock(target, admin.role) : null;
    if (blocked) throw new EndpointError(blocked, { code: blocked });
  }
  const res = await decideReport(reportId, action, admin.tgId, note);
  if (!res.ok) throw new EndpointError(res.reason, { code: res.reason });
  if (isBan) await closeUserActivity(res.report.reportedId, 'banned');
  await logAudit(admin.tgId, admin.role, `reports.${action}`, 'report', String(reportId), { note });
  return res;
}
