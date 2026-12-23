// Evidence-backed reports (anti-fake reporting, v2.14 contract):
// - Three steps: reason -> evidence selection (last 6 partner messages) -> confirm.
// - Gates: min chat seconds, min partner messages, daily cap, false-report suspension.
// - Auto-ban counts ONLY trusted reports (verified evidence + aged/experienced reporter + no fake history).
// - Blocking always remains available regardless of report suspension.
import { db } from 'sdk';
import { eq, and, desc, gte, inArray, isNull, sql } from 'sdk/db';
import { reports, chats, chatMessages, anonMessages, anonThreads, users } from '../schema.js';
import { getAdminRole } from './adminCore.js';
import { getSetting } from './config.js';
import { liveTime, tr } from './i18n.js';
import { sendText } from './outbox.js';
import { applyBan, banReasonText, sanctionBlock } from './sanctions.js';
import { addSeconds, escapeHtml, nowDate } from './text.js';

export const REPORT_REASONS = [
  { key: 'harassment', fa: 'توهین و آزار', en: 'Harassment', ru: 'Оскорбления' },
  { key: 'sexual', fa: 'محتوای جنسی یا نامناسب', en: 'Sexual content', ru: 'Сексуальный контент' },
  { key: 'spam', fa: 'اسپم / تبلیغات', en: 'Spam / ads', ru: 'Спам / реклама' },
  { key: 'contact', fa: 'درخواست پی‌وی / تماس', en: 'Contact info / DM request', ru: 'Контакты / переход в ЛС' },
  { key: 'bad_name', fa: 'نام نامناسب', en: 'Inappropriate name', ru: 'Неприемлемое имя' },
  { key: 'other', fa: 'سایر موارد', en: 'Other', ru: 'Другое' },
];

// What a banned member is told (HTML).
export function bannedText(user, ban) {
  const lang = user.language;
  return tr(lang, 'banned_notice', {
    reason: escapeHtml(banReasonText(lang, ban.reason)), until: ban.expiresAt ? tr(lang, 'banned_until', { until: liveTime(lang, ban.expiresAt) }) : '',
  });
}

export function reasonLabel(key, lang = 'fa') {
  const found = REPORT_REASONS.find((r) => r.key === key);
  if (!found) return key;
  return found[lang] ?? found.fa;
}

export async function checkReporterGates(reporterId, chat = null) {
  const modCfg = await getSetting('moderation');
  const now = nowDate();

  // Suspension check after false reports in last 30 days
  const falseLimit = Math.max(1, Number(modCfg?.reportFalseLimit ?? 2));
  const suspendDays = Math.max(1, Number(modCfg?.reportSuspendDays ?? 7));
  const thirtyDaysAgo = addSeconds(now, -30 * 86400);
  const falseRows = await db.select({ resolvedAt: reports.resolvedAt }).from(reports)
    .where(and(
      eq(reports.reporterId, Number(reporterId)),
      eq(reports.status, 'false_report'),
      gte(reports.resolvedAt, thirtyDaysAgo),
    ))
    .orderBy(desc(reports.resolvedAt))
    .all();

  if (falseRows.length >= falseLimit) {
    const latest = falseRows[0]?.resolvedAt;
    if (latest && addSeconds(latest, suspendDays * 86400).getTime() > now.getTime()) {
      return { ok: false, reason: 'REPORT_SUSPENDED', falseCount: falseRows.length };
    }
  }

  // Daily report cap
  const dailyLimit = Math.max(1, Number(modCfg?.reportDailyLimit ?? 5));
  const dayAgo = addSeconds(now, -86400);
  const recentCount = await db.$count(reports, and(
    eq(reports.reporterId, Number(reporterId)),
    gte(reports.createdAt, dayAgo),
  ));
  if (recentCount >= dailyLimit) {
    return { ok: false, reason: 'DAILY_LIMIT', limit: dailyLimit };
  }

  // Chat age & partner message gates
  if (chat) {
    const minSec = Math.max(0, Number(modCfg?.reportMinChatSeconds ?? 20));
    const ageSec = (now.getTime() - chat.startedAt.getTime()) / 1000;
    if (ageSec < minSec) {
      return { ok: false, reason: 'CHAT_TOO_NEW', waitSec: Math.ceil(minSec - ageSec) };
    }
    const partnerId = chat.userAId === Number(reporterId) ? chat.userBId : chat.userAId;
    const minPartnerMsgs = Math.max(0, Number(modCfg?.reportMinPartnerMessages ?? 1));
    if (minPartnerMsgs > 0) {
      const partnerMsgs = await db.$count(chatMessages, and(
        eq(chatMessages.chatId, chat.id),
        eq(chatMessages.senderId, partnerId),
        eq(chatMessages.filtered, false),
      ));
      if (partnerMsgs < minPartnerMsgs) {
        return { ok: false, reason: 'NO_PARTNER_MESSAGES' };
      }
    }
  }

  return { ok: true };
}

export async function getPartnerEvidenceMessages(chatId, partnerId, limit = 6) {
  return await db.select().from(chatMessages)
    .where(and(
      eq(chatMessages.chatId, Number(chatId)),
      eq(chatMessages.senderId, Number(partnerId)),
      eq(chatMessages.filtered, false),
    ))
    .orderBy(desc(chatMessages.createdAt))
    .limit(limit)
    .all();
}

export async function isTrustedReporter(reporter, hasEvidence) {
  if (!hasEvidence || !reporter) return false;
  const modCfg = await getSetting('moderation');
  const minAgeHours = Math.max(0, Number(modCfg?.autoBanMinReporterAgeHours ?? 24));
  const minChats = Math.max(0, Number(modCfg?.autoBanMinReporterChats ?? 3));
  const ageHours = (Date.now() - reporter.registeredAt.getTime()) / 3_600_000;
  if (ageHours < minAgeHours) return false;
  if (Number(reporter.totalChats ?? 0) < minChats) return false;

  const thirtyDaysAgo = addSeconds(nowDate(), -30 * 86400);
  const falseCount = await db.$count(reports, and(
    eq(reports.reporterId, reporter.id),
    eq(reports.status, 'false_report'),
    gte(reports.resolvedAt, thirtyDaysAgo),
  ));
  return falseCount === 0;
}

export async function submitChatReport(reporter, chatId, reason, selectedMsgIds = []) {
  const chat = await db.select().from(chats).where(eq(chats.id, Number(chatId))).get();
  if (!chat || (chat.userAId !== reporter.id && chat.userBId !== reporter.id)) {
    return { ok: false, reason: 'INVALID_CHAT' };
  }
  const gate = await checkReporterGates(reporter.id, reason === 'bad_name' ? null : chat);
  if (!gate.ok) return gate;

  const reportedId = chat.userAId === reporter.id ? chat.userBId : chat.userAId;
  const reported = await db.select().from(users).where(eq(users.id, reportedId)).get();
  if (!reported) return { ok: false, reason: 'USER_NOT_FOUND' };

  let evidence;
  let hasEvidence = false;
  if (reason === 'bad_name') {
    evidence = { kind: 'display_name', displayName: reported.displayName };
    hasEvidence = true;
  } else {
    const cleanIds = [...new Set(selectedMsgIds.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];
    if (!cleanIds.length) return { ok: false, reason: 'EVIDENCE_REQUIRED' };
    // Verify EVERY selected message belongs to this chat and the reported partner
    const verified = await db.select().from(chatMessages)
      .where(and(
        eq(chatMessages.chatId, chat.id),
        eq(chatMessages.senderId, reportedId),
        eq(chatMessages.filtered, false),
        inArray(chatMessages.id, cleanIds),
      ))
      .all();
    if (!verified.length || verified.length !== cleanIds.length) {
      return { ok: false, reason: 'INVALID_EVIDENCE' };
    }
    evidence = {
      kind: 'messages',
      messages: verified.map((m) => ({
        id: m.id,
        msgType: m.msgType,
        text: (m.textContent ?? '').slice(0, 300),
        hasMedia: Boolean(m.mediaFileId),
      })),
    };
    hasEvidence = true;
  }

  const trusted = await isTrustedReporter(reporter, hasEvidence);
  const [rep] = await db.insert(reports).values({
    reporterId: reporter.id,
    reportedId,
    chatId: chat.id,
    reason,
    evidence,
    trusted,
    status: 'pending',
  }).returning();

  await db.update(users).set({ reportsSent: sql`${users.reportsSent} + 1` }).where(eq(users.id, reporter.id)).run();
  await db.update(users).set({ reportsReceived: sql`${users.reportsReceived} + 1` }).where(eq(users.id, reportedId)).run();

  // Trusted auto-ban evaluation
  let autoBanned = false;
  if (trusted) {
    const modCfg = await getSetting('moderation');
    const threshold = Math.max(2, Number(modCfg?.autoBanReportThreshold ?? 3));
    const windowHours = Math.max(1, Number(modCfg?.autoBanWindowHours ?? 24));
    const banHours = Math.max(1, Number(modCfg?.autoBanDurationHours ?? 24));
    const since = addSeconds(nowDate(), -windowHours * 3600);
    const trustedCount = await db.$count(reports, and(
      eq(reports.reportedId, reportedId),
      eq(reports.trusted, true),
      gte(reports.createdAt, since),
    ));
    // Admins are left to the owner's judgement; the reports stay in the panel.
    if (trustedCount >= threshold && reported.status !== 'banned' && !(await sanctionBlock(reported, null))) {
      const { expiresAt } = await applyBan(reported, { hours: banHours, reason: 'auto_reports' });
      autoBanned = true;
      if (!reported.botBlocked) {
        await sendText(reported.tgId, bannedText(reported, { reason: 'auto_reports', expiresAt }), { parse_mode: 'HTML' }).catch(() => {});
      }
    }
  }

  return { ok: true, report: rep, trusted, autoBanned };
}

export async function submitAnonReport(reporter, anonMessageId, reason) {
  const gate = await checkReporterGates(reporter.id, null);
  if (!gate.ok) return gate;

  const am = await db.select().from(anonMessages).where(eq(anonMessages.id, Number(anonMessageId))).get();
  const thread = am ? await db.select().from(anonThreads).where(eq(anonThreads.id, am.threadId)).get() : null;
  if (!thread || am.senderId === reporter.id || (thread.ownerId !== reporter.id && thread.senderId !== reporter.id)) {
    return { ok: false, reason: 'INVALID_MESSAGE' };
  }
  const previous = await db.select({ id: reports.id }).from(reports)
    .where(and(eq(reports.reporterId, reporter.id), eq(reports.anonMessageId, am.id))).get();
  if (previous) return { ok: false, reason: 'ALREADY_REPORTED' };

  const trusted = await isTrustedReporter(reporter, true);
  const [rep] = await db.insert(reports).values({
    reporterId: reporter.id,
    reportedId: am.senderId,
    anonMessageId: am.id,
    reason,
    evidence: {
      kind: 'anon_message',
      anonMessageId: am.id,
      msgType: am.msgType,
      text: (am.textContent ?? '').slice(0, 300),
      hasMedia: Boolean(am.mediaFileId),
    },
    trusted,
    status: 'pending',
  }).returning();

  await db.update(users).set({ reportsSent: sql`${users.reportsSent} + 1` }).where(eq(users.id, reporter.id)).run();
  await db.update(users).set({ reportsReceived: sql`${users.reportsReceived} + 1` }).where(eq(users.id, am.senderId)).run();
  return { ok: true, report: rep, trusted };
}

export async function decideReport(reportId, action, moderatorTgId, note = '') {
  const allowed = new Set(['dismiss', 'false_report', 'warn', 'temp_ban', 'perm_ban']);
  if (!allowed.has(action)) return { ok: false, reason: 'INVALID_ACTION' };
  const cleanNote = String(note ?? '').trim().slice(0, 1000);

  const rep = await db.select().from(reports).where(eq(reports.id, Number(reportId))).get();
  if (!rep || rep.status !== 'pending') return { ok: false, reason: 'NOT_PENDING' };
  if (action === 'temp_ban' || action === 'perm_ban') {
    const target = await db.select().from(users).where(eq(users.id, rep.reportedId)).get();
    const blocked = target ? await sanctionBlock(target, await getAdminRole(moderatorTgId)) : null;
    if (blocked) return { ok: false, reason: blocked };
  }

  const statusMap = {
    dismiss: 'dismissed',
    false_report: 'false_report',
    warn: 'warned',
    temp_ban: 'banned',
    perm_ban: 'banned',
  };

  const claimed = await db.update(reports)
    .set({
      status: statusMap[action],
      moderatorId: Number(moderatorTgId),
      moderatorNote: cleanNote || null,
      resolvedAt: nowDate(),
    })
    .where(and(eq(reports.id, rep.id), eq(reports.status, 'pending')))
    .returning();
  if (!claimed.length) return { ok: false, reason: 'NOT_PENDING' };

  const [reported, reporter] = await Promise.all([
    db.select().from(users).where(eq(users.id, rep.reportedId)).get(),
    db.select().from(users).where(eq(users.id, rep.reporterId)).get(),
  ]);

  if (action === 'false_report') {
    await db.update(users)
      .set({ reportsReceived: sql`MAX(0, ${users.reportsReceived} - 1)` })
      .where(eq(users.id, rep.reportedId))
      .run();
    if (reporter && !reporter.botBlocked) {
      await sendText(reporter.tgId, tr(reporter.language, 'report_was_false'));
    }
  } else if (action === 'warn' && reported && !reported.botBlocked) {
    await sendText(reported.tgId, tr(reported.language, 'moderator_warning') + (cleanNote ? `\n📝 ${cleanNote}` : ''));
  } else if (action === 'temp_ban' || action === 'perm_ban') {
    if (reported) {
      await applyBan(reported, {
        hours: action === 'temp_ban' ? 24 : 0, reason: cleanNote || `گزارش شماره ${rep.id}`, createdById: Number(moderatorTgId), keepLonger: true,
      });
    }
    if (reported && !reported.botBlocked) {
      await sendText(reported.tgId, tr(reported.language, action === 'perm_ban' ? 'banned_for_good' : 'banned_for_day'));
    }
  }

  // Once every complaint about a profile was rejected, its media comes back.
  if (reported?.mediaHidden && (action === 'dismiss' || action === 'false_report')) {
    const open = await db.$count(reports, and(eq(reports.reportedId, reported.id), eq(reports.status, 'pending'), isNull(reports.chatId), isNull(reports.anonMessageId)));
    if (!open) await db.update(users).set({ mediaHidden: false }).where(eq(users.id, reported.id)).run();
  }

  return { ok: true, report: claimed[0] };
}
