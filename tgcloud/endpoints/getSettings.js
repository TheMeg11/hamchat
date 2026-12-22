import { db } from 'sdk';
import { mediaTypes } from '../schema.js';
import { requireEndpointAdmin } from '../lib/adminCore.js';
import { DEFAULT_SETTINGS, getSetting } from '../lib/config.js';

export default async function (_input, ctx) {
  await requireEndpointAdmin(ctx, 'dashboard.view');
  const settings = {};
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    settings[key] = await getSetting(key);
  }
  const media = await db.select().from(mediaTypes).all();
  return { settings, mediaTypes: media };
}
