import { db } from 'sdk';
import { desc } from 'sdk/db';
import { storePackages, promoCodes, payments } from '../schema.js';
import { requireEndpointAdmin } from '../lib/adminCore.js';
import { getSetting } from '../lib/config.js';
import { SHOP_PRODUCTS, VISUAL_GIFTS, EMOJI_SETS } from '../lib/commerce.js';

export default async function (_input, ctx) {
  await requireEndpointAdmin(ctx, 'store.manage');
  const [packages, promos, recentPayments, monetization, store] = await Promise.all([
    db.select().from(storePackages).all(),
    db.select().from(promoCodes).orderBy(desc(promoCodes.createdAt)).limit(50).all(),
    db.select().from(payments).orderBy(desc(payments.createdAt)).limit(30).all(),
    getSetting('monetization'),
    getSetting('store'),
  ]);
  return {
    packages,
    promos,
    recentPayments,
    monetization,
    store,
    catalog: {
      products: SHOP_PRODUCTS,
      visualGifts: VISUAL_GIFTS,
      emojiSets: EMOJI_SETS,
    },
  };
}
