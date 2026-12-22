import { db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { storePackages, promoCodes } from '../schema.js';
import { requireEndpointAdmin, logAudit } from '../lib/adminCore.js';
import { normalizePromoCode, clampInt } from '../lib/validators.js';

export default async function (input, ctx) {
  const admin = await requireEndpointAdmin(ctx, 'store.manage');
  const action = String(input?.action ?? '');

  if (action === 'upsert_package') {
    const id = String(input?.id ?? '').trim().slice(0, 32);
    const coins = clampInt(input?.coins, 1, 100000, 0);
    const starsPrice = clampInt(input?.starsPrice, 1, 100000, 0);
    if (!id || !coins || !starsPrice) {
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
    await db.insert(storePackages).values(row)
      .onConflictDoUpdate({ target: storePackages.id, set: row }).run();
    await logAudit(admin.tgId, admin.role, 'store.package_upserted', 'package', id, row);
    return { ok: true, package: row };
  }

  if (action === 'create_promo') {
    const code = normalizePromoCode(input?.code ?? '');
    const value = clampInt(input?.value, 1, 90, 10);
    const maxUses = clampInt(input?.maxUses, 1, 100000, 100);
    if (!code) throw new EndpointError('Valid promo code required', { code: 'INVALID_PROMO' });
    const row = {
      code,
      kind: 'discount_pct',
      value,
      maxUses,
      skuFilter: input?.skuFilter ? String(input.skuFilter).slice(0, 32) : null,
      active: true,
    };
    await db.insert(promoCodes).values(row).onConflictDoNothing({ target: promoCodes.code }).run();
    await logAudit(admin.tgId, admin.role, 'store.promo_created', 'promo', code, row);
    return { ok: true, promo: row };
  }

  if (action === 'toggle_promo') {
    const code = normalizePromoCode(input?.code ?? '');
    const active = Boolean(input?.active);
    await db.update(promoCodes).set({ active }).where(eq(promoCodes.code, code)).run();
    await logAudit(admin.tgId, admin.role, 'store.promo_toggled', 'promo', code, { active });
    return { ok: true, code, active };
  }

  throw new EndpointError('Unsupported action', { code: 'INVALID_ACTION' });
}
