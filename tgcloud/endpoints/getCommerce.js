import { db } from 'sdk';
import { asc, desc } from 'sdk/db';
import { storePackages, promoCodes } from '../schema.js';
import { requireEndpointAdmin } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { getSetting } from '../lib/config.js';
import { reconnectCoinCost } from '../lib/reconnect.js';
import { SHOP_PRODUCTS, VISUAL_GIFTS, EMOJI_SETS } from '../lib/commerce.js';

export default endpoint('getCommerce', async (_input, ctx) => {
  await requireEndpointAdmin(ctx, 'store.manage');
  const [packages, promos, monetization, store] = await Promise.all([
    db.select().from(storePackages).orderBy(asc(storePackages.sortOrder)).all(),
    db.select().from(promoCodes).orderBy(desc(promoCodes.createdAt)).limit(50).all(),
    getSetting('monetization'),
    getSetting('store'),
  ]);
  return {
    packages,
    promos,
    monetization: { ...monetization, reconnectCoins: await reconnectCoinCost() },
    store,
    catalog: {
      products: SHOP_PRODUCTS,
      visualGifts: VISUAL_GIFTS,
      emojiSets: EMOJI_SETS,
    },
  };
});
