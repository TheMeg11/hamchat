// Telegram Serverless handler: inline keyboard callback queries.
import { seedDefaults } from '../lib/config.js';
import { claimUpdate } from '../lib/updateDedup.js';
import { routeCallback } from '../lib/routers/callbackRouter.js';

export default async function (callbackQuery, ctx) {
  if (!(await claimUpdate(ctx))) return;
  await seedDefaults();
  await routeCallback(callbackQuery);
}
