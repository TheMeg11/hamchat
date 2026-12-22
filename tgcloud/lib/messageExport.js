// Owner-level message transcript export (UTF-8 .txt uploaded via InputFile).
// Zero filesystem access — bytes built directly in memory.
import { api, db, InputFile } from 'sdk';
import { eq, or, asc } from 'sdk/db';
import { chatMessages, anonMessages, users } from '../schema.js';
import { tehranDateTime } from './dates.js';
import { logAudit } from './adminCore.js';

export async function exportUserTranscriptToChat(targetUserId, actorTgId, actorRole = 'owner') {
  const target = await db.select().from(users).where(eq(users.id, Number(targetUserId))).get();
  if (!target) return { ok: false, reason: 'USER_NOT_FOUND' };

  const chatRows = await db.select().from(chatMessages)
    .where(or(eq(chatMessages.senderId, target.id), eq(chatMessages.recipientId, target.id)))
    .orderBy(asc(chatMessages.createdAt))
    .limit(5000)
    .all();

  const anonRows = await db.select().from(anonMessages)
    .where(or(eq(anonMessages.ownerId, target.id), eq(anonMessages.senderId, target.id)))
    .orderBy(asc(anonMessages.createdAt))
    .limit(2000)
    .all();

  const lines = [
    `HamChat Transcript Export — ${target.publicId} (tg:${target.tgId})`,
    `Name: ${target.displayName} | Generated (Tehran): ${tehranDateTime()}`,
    `Chat messages: ${chatRows.length} | Anonymous messages: ${anonRows.length}`,
    '='.repeat(64),
    '',
    '--- CHAT MESSAGES ---',
  ];

  for (const m of chatRows) {
    const dir = m.senderId === target.id ? 'OUT' : 'IN';
    const mediaTag = m.msgType !== 'text' ? `[رسانه: ${m.msgType}] ` : '';
    const filtTag = m.filtered ? `[FILTERED:${m.filterReason}] ` : '';
    lines.push(`[${tehranDateTime(m.createdAt)}] chat#${m.chatId} ${dir} ${filtTag}${mediaTag}${m.textContent ?? ''}`);
  }

  lines.push('', '--- ANONYMOUS MESSAGES ---');
  for (const a of anonRows) {
    const dir = a.senderId === target.id ? 'OUT' : 'IN';
    const mediaTag = a.msgType !== 'text' ? `[رسانه: ${a.msgType}] ` : '';
    lines.push(`[${tehranDateTime(a.createdAt)}] thread#${a.threadId} ${dir} ${mediaTag}${a.textContent ?? ''}`);
  }

  const content = lines.join('\n');
  const bytes = new TextEncoder().encode(content);
  const file = new InputFile(bytes, `transcript_${target.publicId}.txt`, { type: 'text/plain; charset=utf-8' });

  await api.sendDocument({
    chat_id: Number(actorTgId),
    document: file,
    caption: `📥 خروجی پیام‌های ${target.displayName} (${target.publicId}) — ${chatRows.length} پیام چت، ${anonRows.length} پیام ناشناس`,
  });

  await logAudit(actorTgId, actorRole, 'users.messages_exported', 'user', String(target.id), {
    chatMessages: chatRows.length,
    anonMessages: anonRows.length,
    bytes: bytes.length,
  });

  return { ok: true, chatMessages: chatRows.length, anonMessages: anonRows.length, bytes: bytes.length };
}
