import { db, EndpointError } from 'sdk';
import { eq, and, desc, lt } from 'sdk/db';
import { anonMessages, anonThreads, chatMessages, chats } from '../schema.js';
import { requireOwner, logAuditStrict } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { userBriefs } from '../lib/adminOps.js';
import { clampInt } from '../lib/validators.js';

// Owner-only conversation reader. The audit record is written before any
// content is loaded, and a failed audit write aborts the request.
export default endpoint('getChatMessages', async (input, ctx) => {
  const admin = await requireOwner(ctx);
  const anon = input?.kind === 'anon';
  const id = Number(input?.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new EndpointError('Valid conversation id required', { code: 'INVALID_CHAT_ID' });
  const beforeId = Number(input?.beforeId) || null;
  const limit = clampInt(input?.limit, 1, 100, 50);

  const chat = anon
    ? await db.select().from(anonThreads).where(eq(anonThreads.id, id)).get()
    : await db.select().from(chats).where(eq(chats.id, id)).get();
  if (!chat) throw new EndpointError('Conversation not found', { code: 'NOT_FOUND' });
  await logAuditStrict(admin.tgId, admin.role, 'chats.conversation_viewed', anon ? 'anon_thread' : 'chat', id, beforeId ? { beforeId } : null);

  const table = anon ? anonMessages : chatMessages;
  const key = anon ? anonMessages.threadId : chatMessages.chatId;
  const rows = await db.select().from(table)
    .where(beforeId ? and(eq(key, id), lt(table.id, beforeId)) : eq(key, id))
    .orderBy(desc(table.id)).limit(limit + 1).all();
  const hasMore = rows.length > limit;
  const sides = anon ? [chat.ownerId, chat.senderId] : [chat.userAId, chat.userBId];
  const briefs = await userBriefs(sides);
  return {
    kind: anon ? 'anon' : 'chat',
    chat: {
      id: chat.id, status: chat.status ?? null, kind: chat.kind ?? 'anon_dm', startedAt: chat.startedAt ?? chat.createdAt,
      endedAt: chat.endedAt ?? null, endReason: chat.endReason ?? null, messageCount: chat.messageCount ?? null,
    },
    participants: sides.map((uid) => briefs[uid] ?? { id: uid, displayName: `#${uid}` }),
    messages: rows.slice(0, limit).reverse().map((m) => ({
      id: m.id,
      senderId: m.senderId,
      msgType: m.msgType, text: m.textContent, fileId: m.mediaFileId || null,
      filtered: Boolean(m.filtered), filterReason: m.filterReason ?? null, createdAt: m.createdAt,
    })),
    hasMore,
  };
});
