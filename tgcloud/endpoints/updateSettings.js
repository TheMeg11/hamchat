import { db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { mediaTypes } from '../schema.js';
import { requireEndpointAdmin, logAudit } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { DEFAULT_SETTINGS, MEDIA_KEYS, SETTINGS_PERMISSIONS, getSetting, setSetting, invalidateMediaRules } from '../lib/config.js';
import { SHOP_PRODUCTS } from '../lib/commerce.js';

export default endpoint('updateSettings', async (input, ctx) => {
  if (input?.mediaType) {
    const admin = await requireEndpointAdmin(ctx, 'media.configure');
    const key = String(input.mediaType.key ?? '');
    if (!MEDIA_KEYS.includes(key)) throw new EndpointError('Unknown media type', { code: 'INVALID_MEDIA_TYPE' });
    const changes = {};
    if (input.mediaType.enabled !== undefined) changes.enabled = Boolean(input.mediaType.enabled);
    if (input.mediaType.maxBytes !== undefined) {
      const maxBytes = Number(input.mediaType.maxBytes);
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 1024 || maxBytes > 50 * 1024 * 1024) {
        throw new EndpointError('maxBytes must be between 1 KiB and 50 MiB', { code: 'INVALID_MAX_BYTES' });
      }
      changes.maxBytes = maxBytes;
    }
    if (!Object.keys(changes).length) throw new EndpointError('Nothing to update', { code: 'INVALID_SETTINGS' });
    await db.update(mediaTypes).set(changes).where(eq(mediaTypes.key, key)).run();
    await invalidateMediaRules();
    await logAudit(admin.tgId, admin.role, 'media.updated', 'media_type', key, changes);
    return { ok: true, key, ...changes };
  }

  const section = String(input?.section ?? '');
  const value = input?.value;
  if (!Object.hasOwn(DEFAULT_SETTINGS, section) || !value || typeof value !== 'object' || Array.isArray(value)) {
    await requireEndpointAdmin(ctx, 'dashboard.view');
    throw new EndpointError('Invalid settings section or value', { code: 'INVALID_SETTINGS' });
  }

  const admin = await requireEndpointAdmin(ctx, SETTINGS_PERMISSIONS[section]);

  // Partial update: unsent fields keep their current value, unknown ones are dropped.
  const current = await getSetting(section);
  // Product prices such as vip30 have a built-in fallback and no stored default.
  const known = (key) => Object.hasOwn(DEFAULT_SETTINGS[section], key) || (section === 'monetization' && Object.hasOwn(SHOP_PRODUCTS, key));
  const changes = Object.fromEntries(Object.entries(value).filter(([key]) => known(key) && key !== 'updatedBy' && key !== 'updatedAt'));
  if (!Object.keys(changes).length) throw new EndpointError('Nothing to update', { code: 'INVALID_SETTINGS' });
  // The panel lists the three message prices separately, so changing the chat
  // price must not silently move the two that still follow it.
  if (section === 'economy' && changes.messageCost !== undefined) {
    for (const key of ['anonMessageCost', 'profileMessageCost']) changes[key] ??= current[key] ?? current.messageCost;
  }
  const merged = { ...current, ...changes };

  let next;
  try {
    next = await setSetting(section, { ...merged, updatedBy: String(admin.tgId) });
  } catch (e) {
    const code = String(e?.message ?? '');
    if (!/^[A-Z_]+(:[A-Za-z_.]+)?$/.test(code)) throw e;
    throw new EndpointError(code, { code });
  }
  await logAudit(admin.tgId, admin.role, `settings.${section}_updated`, 'settings', section, null, {
    before: Object.fromEntries(Object.keys(changes).map((key) => [key, current?.[key] ?? null])), after: changes,
  });
  return { ok: true, section, value: next };
});
