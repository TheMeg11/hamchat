import { EndpointError } from 'sdk';
import { requireEndpointAdmin, logAudit } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { decideReport } from '../lib/reportFlow.js';

export default endpoint('decideReport', async (input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'reports.resolve');
  const reportId = Number(input?.reportId);
  const action = String(input?.action ?? '');
  const note = String(input?.note ?? '').slice(0, 1000);
  if (!Number.isSafeInteger(reportId) || reportId <= 0) {
    throw new EndpointError('Valid reportId required', { code: 'INVALID_REPORT_ID' });
  }
  const res = await decideReport(reportId, action, admin.tgId, note);
  if (!res.ok) throw new EndpointError(res.reason, { code: res.reason });
  await logAudit(admin.tgId, admin.role, `reports.${action}`, 'report', String(reportId), { note });
  return res;
});
