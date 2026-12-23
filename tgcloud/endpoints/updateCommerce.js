import { db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { storePackages, promoCodes } from '../schema.js';
import { requireEndpointAdmin, logAudit } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { normalizePromoCode, clampInt } from '../lib/validators.js';
import { toDate } from '../lib/text.js';

// Prices must be exact: reject out-of-range input instead of clamping it.
function strictInt(value, min, max) {
  const n = typeof value === 'string' && !value.trim() ? NaN : Number(value);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

export default endpoint('updateCommerce', async (input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'store.manage');
  const action = String(input?.action ?? '');

  if (action === 'upsert_package') {
    const id = String(input?.id ?? '').trim();
    const coins = strictInt(input?.coins, 1, 100000);
    const starsPrice = strictInt(input?.starsPrice, 1, 100000);
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(id) || !coins || !starsPrice) {
      throw new EndpointError('Valid id, coins and starsPrice required', { code: 'INVALID_PACKAGE' });
    }
    const row = {
      id,
      labelFa: String(input?.labelFa ?? `🪙 ${coins} سکه`).slice(0, 64),
      labelEn: String(input?.labelEn ?? `🪙 ${coins} Coins`).slice(0, 64),
      labelRu: String(input?.labelRu ?? `🪙 ${coins} монет`).slice(0, 64),
      coins,
      starsPrice,
      sortOrder: clampInt(input?.sortOrder, 0, 999, 0),
      active: input?.active !== false,
    };
    const before = await db.select().from(storePackages).where(eq(storePackages.id, id)).get();
    await db.insert(storePackages).values(row)
      .onConflictDoUpdate({ target: storePackages.id, set: row }).run();
    await logAudit(admin.tgId, admin.role, 'store.package_upserted', 'package', id, null, { before: before ?? null, after: row });
    return { ok: true, package: row };
  }

  if (action === 'create_promo') {
    const code = normalizePromoCode(input?.code ?? '');
    const value = strictInt(input?.value, 1, 90);
    const maxUses = strictInt(input?.maxUses ?? 100, 1, 100000);
    const expiresAt = input?.expiresAt ? toDate(input.expiresAt) : null;
    if (!code || !value || !maxUses || (input?.expiresAt && !(expiresAt?.getTime() > Date.now()))) throw new EndpointError('Valid promo code, percentage, usage limit and future expiry required', { code: 'INVALID_PROMO' });
    const row = {
      code,
      kind: 'discount_pct',
      value,
      maxUses,
      skuFilter: input?.skuFilter ? String(input.skuFilter).slice(0, 32) : null,
      expiresAt,
      active: true,
    };
    const created = await db.insert(promoCodes).values(row).onConflictDoNothing({ target: promoCodes.code }).returning({ code: promoCodes.code });
    if (!created.length) throw new EndpointError('Promo code already exists', { code: 'PROMO_EXISTS' });
    await logAudit(admin.tgId, admin.role, 'store.promo_created', 'promo', code, null, { after: row });
    return { ok: true, promo: row };
  }

  if (action === 'toggle_promo') {
    const code = normalizePromoCode(input?.code ?? '');
    const active = Boolean(input?.active);
    const before = await db.select().from(promoCodes).where(eq(promoCodes.code, code)).get();
    if (!before) throw new EndpointError('Promo code not found', { code: 'NOT_FOUND' });
    await db.update(promoCodes).set({ active }).where(eq(promoCodes.code, code)).run();
    await logAudit(admin.tgId, admin.role, 'store.promo_toggled', 'promo', code, null, { before: { active: before.active }, after: { active } });
    return { ok: true, code, active };
  }

  throw new EndpointError('Unsupported action', { code: 'INVALID_ACTION' });
});
