// In-bot admin panel (Telegram Serverless native).
// v2.20 guarantees:
// - Armed `adm_*` input steps run FIRST (never swallowed by reply keyboard or chat relay).
// - Any error in an admin step/button is caught, logged as AdminNotification, and answered cleanly.
import { db, tasks } from 'sdk';
import { eq, desc } from 'sdk/db';
import {
  reports,
  broadcastCampaigns,
  adminNotifications,
} from '../schema.js';
import { AUDIENCE_LABELS, getWebAppUrl } from './config.js';
import {
  getAdminRole,
  hasPermission,
  getDashboardStats,
  countBroadcastAudience,
  logAudit,
} from './adminCore.js';
import { resolveUser, getUserById, setState } from './users.js';
import { banUser, unbanUser } from './adminOps.js';
import { creditCoins, debitCoins } from './economy.js';
import { decideReport, reasonLabel } from './reportFlow.js';
import { extractMedia } from './chat.js';
import { exportUserTranscriptToChat } from './messageExport.js';
import { runLogicalBackup } from './backup.js';
import { sendText } from './outbox.js';
import { handleSupportAdminText } from './support.js';
import { inline, btn, webAppBtn } from './keyboards.js';
import { escapeHtml, formatInt, newToken, parseIntStrict } from './text.js';

const FAILURES = {
  TARGET_IS_OWNER: 'این کار روی مالک ربات انجام نمی‌شود.',
  TARGET_IS_ADMIN: 'فقط مالک می‌تواند این کار را روی یک مدیر انجام دهد.',
  NOT_FOUND: 'پیدا نشد.',
  NOT_PENDING: 'قبلاً به آن رسیدگی شده است.',
  INSUFFICIENT_COINS: 'سکهٔ کاربر برای این کم‌کردن کافی نیست.',
};
const failure = (reason) => `⚠️ ${FAILURES[reason] ?? `انجام نشد (${reason}).`}`;
const BAN_HOURS = [[24, '۲۴ ساعت'], [168, '۷ روز'], [0, 'برای همیشه']];

export async function showAdminHome(adminUser) {
  const role = await getAdminRole(adminUser.tgId);
  if (!role) return false;
  const stats = await getDashboardStats();
  const webUrl = await getWebAppUrl();

  const text =
    `🛠 <b>پنل مدیریت هم‌چت</b> (${role})\n\n` +
    `👥 کاربران: <b>${formatInt(stats.users.total)}</b> (جدید ۲۴س: ${stats.users.new24h})\n` +
    `💬 چت فعال: <b>${stats.chats.active}</b> | صف انتظار: <b>${stats.chats.queue}</b>\n` +
    `🚩 گزارش معلق: <b>${stats.moderation.pendingReports}</b>\n` +
    `⭐ درآمد کل Stars: <b>${formatInt(stats.economy.starsTotal)}</b>\n` +
    `📡 پخش فعال: <b>${stats.broadcasts.running}</b>`;

  const rows = [
    [btn('🔎 جستجوی کاربر', 'adm:search'), btn('🚩 گزارش‌ها', 'adm:reports')],
    [btn('📢 پخش همگانی', 'adm:bc_new'), btn('📦 پشتیبان فوری', 'adm:backup')],
  ];
  if (webUrl && webUrl.startsWith('https://')) {
    rows.push([webAppBtn('🌐 باز کردن پنل Mini App', webUrl)]);
  }
  rows.push([btn('✖️ بستن', 'adm:close')]);

  await sendText(adminUser.tgId, text, { parse_mode: 'HTML', reply_markup: inline(rows) });
  return true;
}

export async function showBroadcastPicker(adminUser) {
  const rows = Object.entries(AUDIENCE_LABELS).map(([key, labels]) => (
    [btn(labels.fa, `adm:bc_aud:${key}`)]
  ));
  rows.push([btn('↩️ بازگشت', 'adm:home')]);
  await sendText(
    adminUser.tgId,
    '📢 <b>پخش همگانی</b>\n\nمخاطبان پیام را انتخاب کنید:',
    { parse_mode: 'HTML', reply_markup: inline(rows) },
  );
}

export async function handleAdminCallback(adminUser, data) {
  const role = await getAdminRole(adminUser.tgId);
  if (!role) return false;

  try {
    if (data === 'adm:home') {
      await setState(adminUser.id, null);
      await showAdminHome(adminUser);
      return true;
    }
    if (data === 'adm:close') {
      await setState(adminUser.id, null);
      await sendText(adminUser.tgId, '✅ پنل مدیریت بسته شد.');
      return true;
    }
    if (data === 'adm:search') {
      if (!(await hasPermission(adminUser.tgId, 'users.view'))) {
        await sendText(adminUser.tgId, '⛔ دسترسی مشاهده کاربران ندارید.');
        return true;
      }
      await setState(adminUser.id, { step: 'adm_search_user' });
      await sendText(adminUser.tgId, '🔎 آیدی عددی، @username یا شناسه عمومی (مثلاً U1A2B3C4) کاربر را بفرستید (یا /cancel):');
      return true;
    }
    if (data === 'adm:reports') {
      if (!(await hasPermission(adminUser.tgId, 'reports.view'))) {
        await sendText(adminUser.tgId, '⛔ دسترسی مشاهده گزارش‌ها ندارید.');
        return true;
      }
      const pending = await db.select().from(reports)
        .where(eq(reports.status, 'pending'))
        .orderBy(desc(reports.createdAt))
        .limit(5)
        .all();
      if (!pending.length) {
        await sendText(adminUser.tgId, '✅ هیچ گزارش معلقی وجود ندارد.');
        return true;
      }
      for (const rep of pending) {
        const evText = rep.evidence?.messages?.map((m) => `• ${m.text || '[' + m.msgType + ']'}`).join('\n')
          ?? rep.evidence?.text
          ?? rep.evidence?.displayName
          ?? '—';
        await sendText(
          adminUser.tgId,
          `🚩 <b>گزارش #${rep.id}</b> ${rep.trusted ? '✅ معتبر' : '⚠️ نامطمئن'}\n` +
          `دلیل: ${reasonLabel(rep.reason)}\n` +
          `شواهد:\n${escapeHtml(evText)}`,
          {
            parse_mode: 'HTML',
            reply_markup: inline([
              [
                btn('رد', `adm:rep:dismiss:${rep.id}`),
                btn('گزارش فیک', `adm:rep:false_report:${rep.id}`),
              ],
              [
                btn('اخطار رسمی', `adm:rep:warn:${rep.id}`),
                btn('بن ۲۴س', `adm:rep:temp_ban:${rep.id}`),
              ],
            ]),
          },
        );
      }
      return true;
    }
    if (data.startsWith('adm:rep:')) {
      const [, , action, repId] = data.split(':');
      if (!(await hasPermission(adminUser.tgId, 'reports.resolve'))) {
        await sendText(adminUser.tgId, '⛔ دسترسی بررسی گزارش ندارید.');
        return true;
      }
      const res = await decideReport(Number(repId), action, adminUser.tgId, 'bot admin action');
      await logAudit(adminUser.tgId, role, `reports.${action}`, 'report', repId, res);
      await sendText(adminUser.tgId, res.ok ? `✅ گزارش #${repId} با تصمیم «${action}» بسته شد.` : failure(res.reason));
      return true;
    }
    if (data === 'adm:bc_new') {
      if (!(await hasPermission(adminUser.tgId, 'broadcast.send'))) {
        await sendText(adminUser.tgId, '⛔ دسترسی پخش همگانی ندارید.');
        return true;
      }
      await showBroadcastPicker(adminUser);
      return true;
    }
    if (data.startsWith('adm:bc_aud:')) {
      if (!(await hasPermission(adminUser.tgId, 'broadcast.send'))) {
        await sendText(adminUser.tgId, '⛔ دسترسی پخش همگانی ندارید.');
        return true;
      }
      const audience = data.slice('adm:bc_aud:'.length);
      if (!(audience in AUDIENCE_LABELS)) {
        await sendText(adminUser.tgId, '⚠️ مخاطب نامعتبر است.');
        return true;
      }
      const count = await countBroadcastAudience(audience);
      await setState(adminUser.id, { step: 'adm_bc_compose', audience });
      await sendText(
        adminUser.tgId,
        `📢 مخاطب: <b>${AUDIENCE_LABELS[audience].fa}</b> (${formatInt(count)} نفر)\n\n` +
        'حالا متن، عکس، ویدیو، GIF، ویس، موزیک، فایل یا پیام فورواردشده را بفرستید (یا /cancel):',
        { parse_mode: 'HTML' },
      );
      return true;
    }
    if (data === 'adm:bc_confirm_copy' || data === 'adm:bc_confirm_fwd') {
      if (!(await hasPermission(adminUser.tgId, 'broadcast.send'))) {
        await sendText(adminUser.tgId, '⛔ دسترسی پخش همگانی ندارید.');
        return true;
      }
      const st = adminUser.state;
      if (st?.step !== 'adm_bc_confirm') {
        await sendText(adminUser.tgId, '⚠️ پیش‌نویس پخش منقضی شده است.');
        return true;
      }
      const withAttribution = data === 'adm:bc_confirm_fwd';
      const total = await countBroadcastAudience(st.audience);
      const [campaign] = await db.insert(broadcastCampaigns).values({
        createdByTgId: adminUser.tgId,
        audience: st.audience,
        kind: st.kind ?? 'text',
        textContent: st.textContent ?? null,
        mediaFileId: st.mediaFileId ?? null,
        sourceChatId: st.sourceChatId ?? null,
        sourceMessageId: st.sourceMessageId ?? null,
        withAttribution,
        status: 'queued',
        totalTarget: total,
        cursorUserId: 0,
      }).returning();
      await setState(adminUser.id, null);
      await logAudit(adminUser.tgId, role, 'broadcast.created', 'broadcast', String(campaign.id), {
        audience: st.audience,
        totalTarget: total,
        withAttribution,
      });
      try {
        await tasks.enqueue('runBroadcast', { campaignId: campaign.id }, { delay: 1 });
      } catch {
        // Fallback: next minute maintenanceTick will pick up queued campaigns
      }
      await sendText(adminUser.tgId, `🚀 پخش همگانی #${campaign.id} در صف قرار گرفت (${formatInt(total)} مخاطب).`);
      return true;
    }
    if (data === 'adm:backup') {
      if (!(await hasPermission(adminUser.tgId, 'backups.create'))) {
        await sendText(adminUser.tgId, '⛔ دسترسی پشتیبان‌گیری ندارید.');
        return true;
      }
      const res = await runLogicalBackup({ targetTgId: adminUser.tgId, triggeredBy: `admin:${adminUser.tgId}` });
      await logAudit(adminUser.tgId, role, 'backups.created', 'backup', res.fileId ?? 'none', res);
      if (!res.ok) await sendText(adminUser.tgId, `⚠️ خطا در پشتیبان‌گیری: ${res.reason}`);
      return true;
    }
    if (data.startsWith('adm:ticket:')) {
      const { handleSupportAdminCallback } = await import('./support.js');
      return await handleSupportAdminCallback(adminUser, data);
    }
    if (data.startsWith('adm:ban:')) {
      const [uid, hours] = data.slice('adm:ban:'.length).split(':').map(Number);
      if (!(await hasPermission(adminUser.tgId, 'users.ban'))) {
        await sendText(adminUser.tgId, '⛔ دسترسی مسدودسازی کاربر ندارید.');
        return true;
      }
      const target = await getUserById(uid);
      // The first tap only asks for how long; choosing a duration confirms the ban.
      if (target && !BAN_HOURS.some(([h]) => h === hours)) {
        await sendText(adminUser.tgId, `🚫 «${target.displayName}» (#${uid}) برای چه مدت مسدود شود؟`, { reply_markup: inline([
          BAN_HOURS.map(([h, label]) => btn(label, `adm:ban:${uid}:${h}`, { style: 'danger' })), [btn('❌ لغو', 'adm:home')],
        ]) });
        return true;
      }
      const res = target
        ? await banUser({ tgId: adminUser.tgId, role }, target, { hours, reason: 'تصمیم مدیریت' })
        : { ok: false, reason: 'NOT_FOUND' };
      await sendText(adminUser.tgId, res.ok ? `🚫 کاربر #${uid} مسدود شد.` : failure(res.reason));
      return true;
    }
    if (data.startsWith('adm:unban:')) {
      const uid = Number(data.slice('adm:unban:'.length));
      if (!(await hasPermission(adminUser.tgId, 'users.ban'))) {
        await sendText(adminUser.tgId, '⛔ دسترسی رفع مسدودیت ندارید.');
        return true;
      }
      const target = await getUserById(uid);
      const res = target ? await unbanUser({ tgId: adminUser.tgId, role }, target) : { ok: false, reason: 'NOT_FOUND' };
      await sendText(adminUser.tgId, res.ok ? `✅ کاربر #${uid} رفع مسدودیت شد.` : failure(res.reason));
      return true;
    }
    if (data === 'adm:coins_confirm') {
      const st = adminUser.state;
      if (st?.step !== 'adm_coins_confirm') {
        await sendText(adminUser.tgId, '⚠️ این تغییر منقضی شده است.');
        return true;
      }
      await setState(adminUser.id, null);
      if (!(await hasPermission(adminUser.tgId, 'users.coins'))) {
        await sendText(adminUser.tgId, '⛔ دسترسی تغییر سکه ندارید.');
        return true;
      }
      const { targetUserId, delta, reason, opId } = st;
      const options = { note: `${adminUser.tgId}: ${reason}`.slice(0, 200), reference: `admadj:${opId}` };
      const res = delta > 0
        ? await creditCoins(targetUserId, delta, 'admin_adjust', options)
        : await debitCoins(targetUserId, -delta, 'admin_adjust', { ...options, applyFeePolicy: false });
      await logAudit(adminUser.tgId, role, 'users.coins_adjusted', 'user', String(targetUserId), { delta, reason, ok: res.ok });
      await sendText(adminUser.tgId, res.ok
        ? `✅ موجودی جدید کاربر #${targetUserId}: <b>${formatInt(res.balance)}</b> سکه` : failure(res.reason), { parse_mode: 'HTML' });
      return true;
    }
    if (data.startsWith('adm:coins:')) {
      const uid = Number(data.slice('adm:coins:'.length));
      if (!(await hasPermission(adminUser.tgId, 'users.coins'))) {
        await sendText(adminUser.tgId, '⛔ دسترسی تغییر سکه ندارید.');
        return true;
      }
      await setState(adminUser.id, { step: 'adm_adjust_coins', targetUserId: uid });
      await sendText(adminUser.tgId, '🪙 مقدار و دلیل را در یک پیام بفرستید. مثلاً:\n+50 جبران خطای ربات');
      return true;
    }
    if (data.startsWith('adm:export:')) {
      const uid = Number(data.slice('adm:export:'.length));
      if (!(await hasPermission(adminUser.tgId, 'chats.view_all'))) {
        await sendText(adminUser.tgId, '⛔ این عملیات فقط برای مالک (owner) مجاز است.');
        return true;
      }
      await exportUserTranscriptToChat(uid, adminUser.tgId, role);
      return true;
    }
    return false;
  } catch (e) {
    console.error('handleAdminCallback error:', data, e?.message);
    await db.insert(adminNotifications).values({
      kind: 'admin_error',
      title: 'Admin callback failure',
      body: `${data}: ${e?.message ?? String(e)}`,
    }).run().catch(() => {});
    await sendText(adminUser.tgId, '⚠️ خطایی در اجرای دستور مدیریت رخ داد. دوباره تلاش کنید.');
    return true;
  }
}

// Handles any armed `adm_*` input step. Never silently swallows or relays!
export async function handleAdminTextStep(adminUser, msg) {
  const st = adminUser.state;
  if (!st?.step || !String(st.step).startsWith('adm_')) return false;
  const role = await getAdminRole(adminUser.tgId);
  if (!role) {
    await setState(adminUser.id, null);
    return false;
  }

  try {
    if (st.step === 'adm_support_resolution') return await handleSupportAdminText(adminUser, msg);

    if (st.step === 'adm_search_user' && !(await hasPermission(adminUser.tgId, 'users.view'))) {
      await setState(adminUser.id, null);
      await sendText(adminUser.tgId, '⛔ دسترسی مشاهده کاربران ندارید.');
      return true;
    }
    if (st.step === 'adm_search_user') {
      const target = await resolveUser(msg.text ?? '');
      await setState(adminUser.id, null);
      if (!target) {
        await sendText(adminUser.tgId, '❌ کاربری با این مشخصات پیدا نشد.');
        return true;
      }
      const text =
        `👤 <b>${escapeHtml(target.displayName)}</b> (${target.publicId})\n` +
        `TG ID: <code>${target.tgId}</code> ${target.username ? '(@' + escapeHtml(target.username) + ')' : ''}\n` +
        `وضعیت: <b>${target.status}</b> | سن: ${target.age} | سکه: <b>${formatInt(target.coinBalance)}</b>\n` +
        `چت‌ها: ${target.totalChats} | پیام‌ها: ${target.totalMessages} | گزارش‌ها: ${target.reportsReceived}`;
      const actions = [];
      if (await hasPermission(adminUser.tgId, 'users.ban')) {
        actions.push(target.status === 'banned'
          ? btn('✅ رفع مسدودیت', `adm:unban:${target.id}`)
          : btn('🚫 مسدودسازی', `adm:ban:${target.id}`));
      }
      if (await hasPermission(adminUser.tgId, 'users.coins')) actions.push(btn('🪙 تغییر سکه', `adm:coins:${target.id}`));
      const rows = actions.length ? [actions] : [];
      if (role === 'owner') {
        rows.push([btn('📥 دریافت پیام‌ها', `adm:export:${target.id}`)]);
      }
      await sendText(adminUser.tgId, text, { parse_mode: 'HTML', ...(rows.length ? { reply_markup: inline(rows) } : {}) });
      return true;
    }

    if (st.step === 'adm_adjust_coins') {
      if (!(await hasPermission(adminUser.tgId, 'users.coins'))) {
        await setState(adminUser.id, null);
        await sendText(adminUser.tgId, '⛔ دسترسی تغییر سکه ندارید.');
        return true;
      }
      const [amount, ...words] = String(msg.text ?? '').trim().split(/\s+/);
      const delta = parseIntStrict(amount.replace(/^\+/, ''));
      const reason = words.join(' ').slice(0, 300);
      if (!delta || Math.abs(delta) > 1000000 || reason.length < 3) {
        await sendText(adminUser.tgId, '⚠️ عدد و دلیل را با هم بفرستید. مثلاً: +50 جبران خطای ربات (یا /cancel)');
        return true;
      }
      await setState(adminUser.id, { step: 'adm_coins_confirm', targetUserId: st.targetUserId, delta, reason, opId: newToken(10) });
      await sendText(adminUser.tgId,
        `🪙 کاربر #${st.targetUserId}\n${delta > 0 ? 'افزودن' : 'کم کردن'} <b>${formatInt(Math.abs(delta))}</b> سکه\nدلیل: ${escapeHtml(reason)}\n\nانجام شود؟`,
        { parse_mode: 'HTML', reply_markup: inline([[btn('✅ تأیید', 'adm:coins_confirm'), btn('❌ لغو', 'adm:home')]]) });
      return true;
    }

    if (st.step === 'adm_bc_compose') {
      const media = extractMedia(msg);
      const isForward = Boolean(msg.forward_origin || msg.forward_from || msg.forward_from_chat);
      const textContent = msg.text ?? msg.caption ?? '';
      if (!textContent && !media.fileId) {
        await sendText(adminUser.tgId, '⚠️ متن یا رسانه معتبری ارسال نشد.');
        return true;
      }
      const nextState = {
        step: 'adm_bc_confirm',
        audience: st.audience,
        kind: isForward ? 'forward' : media.msgType,
        textContent: textContent || null,
        mediaFileId: media.fileId ?? null,
        sourceChatId: msg.chat?.id ?? adminUser.tgId,
        sourceMessageId: msg.message_id ?? null,
      };
      await setState(adminUser.id, nextState);
      const rows = isForward
        ? [
          [btn('↪️ ارسال با منبع فوروارد', 'adm:bc_confirm_fwd')],
          [btn('📨 ارسال بدون منبع (کپی)', 'adm:bc_confirm_copy')],
        ]
        : [[btn('✅ تأیید و ارسال', 'adm:bc_confirm_copy')]];
      rows.push([btn('❌ لغو', 'adm:home')]);
      await sendText(
        adminUser.tgId,
        `پیش‌نویس آماده شد (${AUDIENCE_LABELS[st.audience]?.fa ?? st.audience}). ارسال شود؟`,
        { reply_markup: inline(rows) },
      );
      return true;
    }

    // Unknown/stale admin step — disarm and explain explicitly (never swallow silently!)
    await setState(adminUser.id, null);
    await sendText(adminUser.tgId, '⚠️ مرحله قبلی مدیریت نامعتبر بود و پاک شد. از /admin دوباره شروع کنید.');
    return true;
  } catch (e) {
    console.error('handleAdminTextStep error:', st.step, e?.message);
    await setState(adminUser.id, null);
    await db.insert(adminNotifications).values({
      kind: 'admin_error',
      title: 'Admin text step failure',
      body: `${st.step}: ${e?.message ?? String(e)}`,
    }).run().catch(() => {});
    await sendText(adminUser.tgId, '⚠️ خطایی در پردازش ورودی رخ داد و این مرحله لغو شد.');
    return true;
  }
}
