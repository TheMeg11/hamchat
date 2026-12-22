import { db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { mediaTypes } from '../schema.js';
import { requireEndpointAdmin, logAudit } from '../lib/adminCore.js';
import { DEFAULT_SETTINGS, setSetting, invalidateMediaRules } from '../lib/config.js';
import { validateGiftPrices } from '../lib/commerce.js';

export default async function (input, ctx) {
  if (input?.mediaType) {
    const admin = await requireEndpointAdmin(ctx, 'media.configure');
    const key = String(input.mediaType.key ?? '');
    const enabled = Boolean(input.mediaType.enabled);
    await db.update(mediaTypes).set({ enabled }).where(eq(mediaTypes.key, key)).run();
    await invalidateMediaRules();
    await logAudit(admin.tgId, admin.role, 'media.updated', 'media_type', key, { enabled });
    return { ok: true, key, enabled };
  }

  const section = String(input?.section ?? '');
  const value = input?.value;
  if (!(section in DEFAULT_SETTINGS) || !value || typeof value !== 'object') {
    throw new EndpointError('Invalid settings section or value', { code: 'INVALID_SETTINGS' });
  }

  const permMap = {
    economy: 'economy.configure',
    moderation: 'moderation.manage',
    matching: 'matching.configure',
    monetization: 'store.manage',
    store: 'store.manage',
    backup: 'backups.create',
  };
  const admin = await requireEndpointAdmin(ctx, permMap[section] ?? 'settings.manage');

  if (section === 'monetization') {
    try {
      const merged = { ...DEFAULT_SETTINGS.monetization, ...value };
      validateGiftPrices(merged);
    } catch (e) {
      throw new EndpointError(e.message, { code: e.message });
    }
  }

  const next = await setSetting(section, { ...value, updatedBy: String(admin.tgId) });
  await logAudit(admin.tgId, admin.role, `settings.${section}_updated`, 'settings', section, value);
  return { ok: true, section, value: next };
}
