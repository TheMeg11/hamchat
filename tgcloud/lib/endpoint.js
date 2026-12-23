// Every endpoint of the panel goes through here. A change that was refused or
// failed is part of the audit trail, and an unexpected error shows on the health
// page. The answer to the panel stays the same.
import { getAdminAccess, logAudit } from './adminCore.js';
import { countCall, recordError } from './health.js';

const errorCode = (error) => error?.parameters?.code ?? (typeof error?.code === 'string' ? error.code : null);

export function endpoint(name, handler) {
  return async function run(input, ctx) {
    await countCall('panel');
    try {
      return await handler(input, ctx);
    } catch (error) {
      const code = errorCode(error);
      if (!code) await recordError(`panel:${name}`, error);
      // Refused access is recorded by requireEndpointAdmin; audited() has written its own outcome.
      const known = ['UNAUTHORIZED', 'FORBIDDEN'].includes(code) || error?.audited;
      if (!known && !name.startsWith('get')) await recordFailure(name, input, ctx, code ?? 'INTERNAL_ERROR');
      throw error;
    }
  };
}

async function recordFailure(name, input, ctx, code) {
  const tgId = ctx?.initData?.user?.id;
  const access = tgId ? await getAdminAccess(tgId).catch(() => null) : null;
  if (!access) return;
  const target = input?.userId ?? input?.id ?? input?.reportId ?? input?.requestId ?? input?.paymentId ?? null;
  await logAudit(tgId, access.role, `panel.${name}`, null, ['string', 'number'].includes(typeof target) ? String(target).slice(0, 40) : null,
    { action: String(input?.action ?? '').slice(0, 40) || null, code: String(code).slice(0, 60) }, { result: 'failed' });
}
