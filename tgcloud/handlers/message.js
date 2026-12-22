// Telegram Serverless handler: incoming message updates.
import { seedDefaults } from '../lib/config.js';
import { claimUpdate } from '../lib/updateDedup.js';
import { routeMessage } from '../lib/routers/messageRouter.js';

export default async function (message, ctx) {
  if (!(await claimUpdate(ctx))) return;
  await seedDefaults();
  await routeMessage(message);
}
