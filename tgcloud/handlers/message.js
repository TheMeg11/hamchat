// Telegram Serverless handler: incoming message updates.
import { seedDefaults } from '../lib/config.js';
import { watched } from '../lib/health.js';
import { claimUpdate } from '../lib/updateDedup.js';
import { routeMessage } from '../lib/routers/messageRouter.js';

export default async function (message, ctx) {
  if (!(await claimUpdate(ctx))) return;
  await watched('message', async () => {
    await seedDefaults();
    await routeMessage(message);
  });
}
