// Telegram Serverless handler: track when a user blocks or unblocks the bot.
import { db } from 'sdk';
import { eq } from 'sdk/db';
import { users } from '../schema.js';

export default async function (memberUpdate) {
  const tgId = memberUpdate?.from?.id;
  const status = memberUpdate?.new_chat_member?.status;
  if (!tgId || !status) return;
  const blocked = status === 'kicked' || status === 'left';
  await db.update(users)
    .set({ botBlocked: blocked })
    .where(eq(users.tgId, Number(tgId)))
    .run();
}
