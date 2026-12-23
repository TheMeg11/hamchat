// Localized support entry points and durable, duplicate-safe support tickets.
// Tickets contain only the user's support request, never private chat content.
import { db } from 'sdk';
import { eq, and, desc, asc } from 'sdk/db';
import { botAdmins, supportMessages, supportTickets, users } from '../schema.js';
import { getOwnerIds } from './config.js';
import { getAdminRole, hasPermission, logAudit } from './adminCore.js';
import { allowAction } from './rateGate.js';
import { sendText } from './outbox.js';
import { btn, inline } from './keyboards.js';
import { tr } from './i18n.js';
import { escapeHtml, nowDate } from './text.js';

export const SUPPORT_KINDS = new Set(['general', 'payment']);

export async function showSupportMenu(user, kind = 'general') {
  const payment = kind === 'payment';
  const key = payment ? 'payment_support_body' : 'support_body';
  const createData = payment ? 'support:create:payment' : 'support:create';
  const otherKind = payment ? 'general' : 'payment';
  const otherData = payment ? 'support:menu:general' : 'support:menu:payment';
  const open = await db.select().from(supportTickets).where(and(
    eq(supportTickets.userId, user.id), eq(supportTickets.status, 'open'),
  )).get();
  const rows = [
    [btn(tr(user.language, 'support_create'), createData)],
    [btn(tr(user.language, payment ? 'support_general' : 'support_payment'), otherData)],
  ];
  if (open) rows.push([btn(tr(user.language, 'support_open_ticket', { id: String(open.id) }), `support:status:${open.id}`)]);
  await sendText(user.tgId, tr(user.language, key), { parse_mode: 'HTML', reply_markup: inline(rows) });
}

function cleanSupportText(value, fallback) {
  const text = String(value ?? '').trim();
  if (!text) return fallback;
  // Support requests are user-authored, but never accept chat transcripts or
  // banking credentials through this simple flow.
  if (/\b(?:card|cvv|cvc|password|pin)\b/i.test(text) || /(?:\b\d{16}\b|IR\d{20,})/i.test(text)) return null;
  if (text.length > 1200) return null;
  return text;
}

const KIND_FA = { general: 'عمومی', payment: 'پرداخت' };
const STATUS_FA = { open: 'باز', answered: 'پاسخ داده شد', closed: 'بسته' };

async function notifySupportAdmins(ticket) {
  const owners = await getOwnerIds();
  const admins = await db.select({ tgId: botAdmins.tgId }).from(botAdmins)
    .where(eq(botAdmins.active, true)).limit(10).all();
  const recipients = [...new Set([...owners, ...admins.map((a) => Number(a.tgId))].filter((id) => Number.isSafeInteger(id) && id > 0))].slice(0, 10);
  for (const tgId of recipients) {
    if (!(await hasPermission(tgId, 'support.view'))) continue;
    await sendText(tgId, `🆘 درخواست پشتیبانی تازه: ${ticket.id}\nموضوع: ${KIND_FA[ticket.kind] ?? ticket.kind}\nکاربر: ${ticket.userId}`, {
      reply_markup: inline([[btn('دیدن و پاسخ دادن', `adm:ticket:${ticket.id}`)]]),
    }).catch(() => {});
  }
}

export async function createSupportTicket(user, kind = 'general', { subject = null, body = null } = {}) {
  if (!SUPPORT_KINDS.has(kind)) return { ok: false, reason: 'INVALID_KIND' };
  const allowed = await allowAction(`support:${kind}`, user.id, 3, 60);
  if (!allowed) return { ok: false, reason: 'RATE_LIMITED' };
  const fallbackSubject = tr(user.language, kind === 'payment' ? 'support_payment' : 'support_general');
  const cleanSubject = cleanSupportText(subject, fallbackSubject);
  const cleanBody = cleanSupportText(body, `User requested ${kind} support through the bot.`);
  if (!cleanSubject || !cleanBody) return { ok: false, reason: 'INVALID_CONTENT' };

  const openKey = `open:${user.id}`;
  const [ticket] = await db.insert(supportTickets).values({
    userId: user.id,
    kind,
    subject: cleanSubject,
    status: 'open',
    openKey,
    lastMessageAt: nowDate(),
  }).onConflictDoNothing().returning();

  if (!ticket) {
    const existing = await db.select().from(supportTickets).where(eq(supportTickets.openKey, openKey)).get();
    return { ok: true, duplicate: true, ticket: existing ?? null };
  }
  await db.insert(supportMessages).values({
    ticketId: ticket.id,
    senderRole: 'user',
    senderTgId: user.tgId,
    body: cleanBody,
  }).run();
  await notifySupportAdmins(ticket);
  return { ok: true, duplicate: false, ticket };
}

export async function beginSupportTicket(user, kind = 'general') {
  if (!SUPPORT_KINDS.has(kind)) return { ok: false, reason: 'INVALID_KIND' };
  const existing = await db.select().from(supportTickets).where(and(
    eq(supportTickets.userId, user.id), eq(supportTickets.status, 'open'),
  )).get();
  if (existing) return { ok: true, duplicate: true, ticket: existing };
  const state = { step: 'support_compose', supportKind: kind, startedAt: Math.floor(Date.now() / 1000) };
  await db.update(users).set({ state }).where(eq(users.id, user.id)).run();
  user.state = state;
  await sendText(user.tgId, tr(user.language, 'support_compose_prompt'), {
    reply_markup: inline([[btn(tr(user.language, 'btn_cancel_plain'), 'cancel')]]),
  });
  return { ok: true, composing: true };
}

export async function getSupportTicket(ticketId) {
  return await db.select().from(supportTickets).where(eq(supportTickets.id, Number(ticketId))).get();
}

export async function listSupportTickets({ userId = null, limit = 30 } = {}) {
  let query = db.select().from(supportTickets).orderBy(desc(supportTickets.updatedAt)).limit(Math.max(1, Math.min(100, Number(limit) || 30)));
  if (userId) query = query.where(eq(supportTickets.userId, Number(userId)));
  return await query.all();
}

export async function listSupportMessages(ticketId, limit = 20) {
  return await db.select().from(supportMessages).where(eq(supportMessages.ticketId, Number(ticketId)))
    .orderBy(asc(supportMessages.createdAt)).limit(Math.max(1, Math.min(100, Number(limit) || 20))).all();
}

export async function resolveSupportTicket(ticketId, adminTgId, resolution, nextStatus = 'closed') {
  if (!(await hasPermission(adminTgId, 'support.reply'))) return { ok: false, reason: 'FORBIDDEN' };
  if (!['answered', 'closed'].includes(nextStatus)) return { ok: false, reason: 'INVALID_STATUS' };
  const cleanResolution = String(resolution ?? '').trim();
  if (!cleanResolution || cleanResolution.length > 2000) return { ok: false, reason: 'RESOLUTION_REQUIRED' };
  const ticket = await getSupportTicket(ticketId);
  if (!ticket) return { ok: false, reason: 'NOT_FOUND' };
  if (ticket.status === 'closed') return { ok: false, reason: 'ALREADY_CLOSED' };
  const [updated] = await db.update(supportTickets).set({
    status: nextStatus,
    resolution: cleanResolution,
    resolvedById: Number(adminTgId),
    resolvedAt: nowDate(),
    openKey: null,
    updatedAt: nowDate(),
    lastMessageAt: nowDate(),
  }).where(and(eq(supportTickets.id, ticket.id), eq(supportTickets.status, ticket.status))).returning();
  if (!updated) return { ok: false, reason: 'CONCURRENT_UPDATE' };
  await db.insert(supportMessages).values({
    ticketId: ticket.id,
    senderRole: 'admin',
    senderTgId: Number(adminTgId),
    body: cleanResolution,
  }).run();
  const user = await db.select().from(users).where(eq(users.id, ticket.userId)).get();
  if (user && !user.botBlocked) {
    await sendText(user.tgId, tr(user.language, 'support_resolution_sent', { id: String(ticket.id), resolution: escapeHtml(cleanResolution) }), { parse_mode: 'HTML' }).catch(() => {});
  }
  await logAudit(adminTgId, await getAdminRole(adminTgId), 'support.resolved', 'support_ticket', String(ticket.id), { status: nextStatus });
  return { ok: true, ticket: updated };
}

export async function showSupportTicketAdmin(adminUser, ticketId) {
  if (!(await hasPermission(adminUser.tgId, 'support.view'))) return { ok: false, reason: 'FORBIDDEN' };
  const ticket = await getSupportTicket(ticketId);
  if (!ticket) return { ok: false, reason: 'NOT_FOUND' };
  const [owner, messages] = await Promise.all([
    db.select().from(users).where(eq(users.id, ticket.userId)).get(),
    listSupportMessages(ticket.id),
  ]);
  const transcript = messages.map((message) => `${message.senderRole === 'admin' ? 'مدیر' : 'کاربر'}: ${message.body}`).join('\n\n');
  await sendText(adminUser.tgId,
    `🆘 درخواست ${ticket.id} · ${KIND_FA[ticket.kind] ?? ticket.kind} · ${STATUS_FA[ticket.status] ?? ticket.status}\nکاربر: ${owner?.displayName ?? '—'} (${ticket.userId}) · شناسه تلگرام: ${owner?.tgId ?? '—'}\n\n${transcript.slice(-3500) || 'پیامی ندارد'}`,
    { reply_markup: inline([
      [btn('✍️ پاسخ', `adm:ticket:resolve:${ticket.id}:answered`), btn('بستن', `adm:ticket:resolve:${ticket.id}:closed`)],
      [btn('بازگشت', 'adm:home')],
    ]) },
  );
  return { ok: true, ticket };
}

export async function beginSupportResolution(adminUser, ticketId, nextStatus) {
  if (!(await hasPermission(adminUser.tgId, 'support.reply'))) return { ok: false, reason: 'FORBIDDEN' };
  if (!['answered', 'closed'].includes(nextStatus)) return { ok: false, reason: 'INVALID_STATUS' };
  const ticket = await getSupportTicket(ticketId);
  if (!ticket) return { ok: false, reason: 'NOT_FOUND' };
  const state = { step: 'adm_support_resolution', ticketId: ticket.id, nextStatus };
  await db.update(users).set({ state }).where(eq(users.id, adminUser.id)).run();
  await sendText(adminUser.tgId, `جواب درخواست ${ticket.id} رو بنویس. برای کاربر فرستاده می‌شه.`);
  return { ok: true };
}

export async function handleSupportAdminText(adminUser, msg) {
  const state = adminUser.state;
  if (state?.step !== 'adm_support_resolution') return false;
  const result = await resolveSupportTicket(state.ticketId, adminUser.tgId, msg.text ?? '', state.nextStatus);
  await db.update(users).set({ state: null }).where(eq(users.id, adminUser.id)).run();
  await sendText(adminUser.tgId, result.ok ? `✅ جواب درخواست ${state.ticketId} ثبت شد.` : `⚠️ ثبت نشد (${result.reason})`);
  return true;
}

export async function handleSupportAdminCallback(adminUser, data) {
  if (!data.startsWith('adm:ticket:')) return false;
  const parts = data.split(':');
  if (parts[2] === 'resolve' && parts.length >= 5) {
    const result = await beginSupportResolution(adminUser, Number(parts[3]), parts[4]);
    if (!result.ok) await sendText(adminUser.tgId, `⚠️ ${result.reason}`);
    return true;
  }
  const ticketId = Number(parts[2]);
  const result = await showSupportTicketAdmin(adminUser, ticketId);
  if (!result.ok) await sendText(adminUser.tgId, `⚠️ ${result.reason}`);
  return true;
}
