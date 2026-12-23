import { db, EndpointError } from 'sdk';
import { eq, desc, and, lte } from 'sdk/db';
import { reports, chatMessages, anonMessages, users } from '../schema.js';
import { requireEndpointAdmin, logAudit } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { listProfileMedia } from '../lib/profile.js';
import { addSeconds } from '../lib/text.js';

export default endpoint('getReportConversation', async (input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'chats.view_reported');
  const reportId = Number(input?.reportId);
  if (!Number.isSafeInteger(reportId) || reportId <= 0) {
    throw new EndpointError('Valid reportId required', { code: 'INVALID_REPORT_ID' });
  }
  const rep = await db.select().from(reports).where(eq(reports.id, reportId)).get();
  if (!rep) throw new EndpointError('Report not found', { code: 'NOT_FOUND' });

  await logAudit(admin.tgId, admin.role, 'reports.conversation_viewed', 'report', String(reportId));

  const cutoff = addSeconds(rep.createdAt, 5 * 60);
  // Newest messages up to the report are the relevant ones; show them in order.
  const msgs = rep.chatId
    ? (await db.select().from(chatMessages)
      .where(and(eq(chatMessages.chatId, rep.chatId), lte(chatMessages.createdAt, cutoff)))
      .orderBy(desc(chatMessages.createdAt), desc(chatMessages.id))
      .limit(200)
      .all()).reverse()
    : rep.anonMessageId
      ? await db.select().from(anonMessages).where(eq(anonMessages.id, rep.anonMessageId)).all()
      : [];

  const [reporter, reported, media] = await Promise.all([
    db.select({ id: users.id, publicId: users.publicId, displayName: users.displayName }).from(users).where(eq(users.id, rep.reporterId)).get(),
    db.select({ id: users.id, publicId: users.publicId, displayName: users.displayName, bio: users.bio, mediaHidden: users.mediaHidden })
      .from(users).where(eq(users.id, rep.reportedId)).get(),
    listProfileMedia(rep.reportedId),
  ]);

  return {
    kind: rep.chatId ? 'chat' : rep.anonMessageId ? 'anon_message' : 'profile',
    report: rep,
    profile: reported ? { bio: reported.bio, mediaHidden: reported.mediaHidden, media: media.map(({ kind, fileId }) => ({ kind, fileId })) } : null,
    participants: [reporter, reported].filter(Boolean),
    messages: msgs.map((m) => ({
      id: m.id,
      senderId: m.senderId,
      msgType: m.msgType,
      text: m.textContent,
      fileId: m.mediaFileId || null, // full file_id preserved (v2.21)
      filtered: Boolean(m.filtered),
      filterReason: m.filterReason ?? null,
      createdAt: m.createdAt,
    })),
  };
});
