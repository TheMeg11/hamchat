import { db } from 'sdk';
import { mediaTypes } from '../schema.js';
import { requireEndpointAdmin, can } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { getMessageCost } from '../lib/economy.js';
import { DEFAULT_SETTINGS, SETTINGS_PERMISSIONS, getSetting } from '../lib/config.js';

// Returns only the sections this role may edit.
export default endpoint('getSettings', async (_input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'dashboard.view');
  const settings = {};
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (can(admin, SETTINGS_PERMISSIONS[key])) settings[key] = await getSetting(key);
  }
  if (settings.economy) {
    // The panel shows what is really charged, not "same as a chat message".
    settings.economy.anonMessageCost = await getMessageCost('anon');
    settings.economy.profileMessageCost = await getMessageCost('profile');
  }
  const media = can(admin, 'media.configure') ? await db.select().from(mediaTypes).all() : [];
  return { settings, mediaTypes: media };
});
