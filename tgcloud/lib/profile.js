// What a profile is made of: up to five photos/videos/GIFs plus the text card,
// and the single function that shows it to its owner or to somebody else.
import { api, db } from 'sdk';
import { eq, and, asc, sql } from 'sdk/db';
import { profileMedia, users } from '../schema.js';
import { extractMedia } from './chat.js';
import { decorateName, getMemberPerks } from './commerce.js';
import { getSetting } from './config.js';
import { countLikesReceived } from './friends.js';
import { genderLabel, liveTime, tr } from './i18n.js';
import { callApiSafe, sendMedia, sendText } from './outbox.js';
import { escapeHtml } from './text.js';
import { applyTheme } from './themes.js';

export const MAX_PROFILE_MEDIA = 5;
const KINDS = new Set(['photo', 'video', 'animation']);

export async function listProfileMedia(userId) {
  return await db.select().from(profileMedia).where(eq(profileMedia.userId, Number(userId)))
    .orderBy(asc(profileMedia.id)).limit(MAX_PROFILE_MEDIA).all();
}

// users.photoFileId mirrors the first photo for the admin panel.
async function syncMainPhoto(userId) {
  const first = await db.select().from(profileMedia)
    .where(and(eq(profileMedia.userId, Number(userId)), eq(profileMedia.kind, 'photo')))
    .orderBy(asc(profileMedia.id)).get();
  await db.update(users).set({ photoFileId: first?.fileId ?? null }).where(eq(users.id, Number(userId))).run();
}

async function addFile(userId, kind, fileId, fileUniqueId) {
  const [row] = await db.insert(profileMedia).values({ userId: Number(userId), kind, fileId, fileUniqueId })
    .onConflictDoNothing().returning();
  if (!row) return { ok: true, duplicate: true };
  // Album items arrive as parallel updates; trimming afterwards enforces the
  // limit no matter how they interleave.
  await db.run(sql`DELETE FROM profile_media WHERE user_id = ${Number(userId)} AND id NOT IN (
    SELECT id FROM profile_media WHERE user_id = ${Number(userId)} ORDER BY id LIMIT ${MAX_PROFILE_MEDIA})`);
  const kept = await db.select({ id: profileMedia.id }).from(profileMedia).where(eq(profileMedia.id, row.id)).get();
  if (!kept) return { ok: false, reason: 'FULL' };
  await syncMainPhoto(userId);
  return { ok: true };
}

export async function addProfileMedia(userId, msg) {
  const { msgType, fileId } = extractMedia(msg);
  if (!KINDS.has(msgType)) return { ok: false, reason: 'WRONG_TYPE' };
  const source = msgType === 'photo' ? msg.photo[msg.photo.length - 1] : msg[msgType];
  return await addFile(userId, msgType, fileId, source.file_unique_id ?? fileId);
}

export async function addTelegramPhoto(user) {
  const photos = await api.getUserProfilePhotos({ user_id: user.tgId, limit: 1 }).catch(() => null);
  const best = photos?.photos?.[0]?.at(-1);
  if (!best?.file_id) return { ok: false, reason: 'NO_PHOTO' };
  return await addFile(user.id, 'photo', best.file_id, best.file_unique_id ?? best.file_id);
}

export async function clearProfileMedia(userId) {
  await db.delete(profileMedia).where(eq(profileMedia.userId, Number(userId))).run();
  await db.update(users).set({ photoFileId: null, mediaHidden: false }).where(eq(users.id, Number(userId))).run();
}

// The one place that decides what others may see. The member's privacy choices
// and the review state both count, and anything not reviewed counts as hidden
// unless the owner chose to show first and review afterwards.
export async function publicView(user) {
  const showUnreviewed = (await getSetting('moderation'))?.profileReview === 'after';
  const allowed = (status) => status === 'approved' || (showUnreviewed && status === 'pending');
  return {
    bio: user.showBio !== false && user.bio && allowed(user.bioStatus) ? user.bio : '',
    lastSeen: user.showLastSeen === true,
    async media() {
      if (user.showPhoto === false || user.mediaHidden) return [];
      return (await listProfileMedia(user.id)).filter((item) => allowed(item.reviewStatus));
    },
  };
}

function lastSeenLabel(lang, user) {
  const age = Date.now() - (user.lastSeenAt?.getTime() ?? 0);
  if (age < 5 * 60_000) return tr(lang, 'online_now');
  if (age < 86_400_000) return tr(lang, 'online_today');
  return age < 7 * 86_400_000 ? tr(lang, 'online_week') : '';
}

export async function profileText(user, lang, { own = false } = {}) {
  const [perks, likes, open] = await Promise.all([getMemberPerks(user.id), countLikesReceived(user.id), publicView(user)]);
  const bio = own ? user.bio : open.bio;
  return applyTheme(perks.theme, [
    `👤 <b>${escapeHtml(decorateName(user.displayName, perks))}</b>`,
    `🎂 ${tr(lang, 'years_old', { age: Number(user.age) || 0 })} · ${genderLabel(user.gender, lang)}`,
    own || !open.lastSeen ? '' : lastSeenLabel(lang, user),
    bio ? `📝 ${escapeHtml(bio)}` : own ? tr(lang, 'no_bio') : '',
    !own && likes > 0 ? tr(lang, 'likes_count', { count: likes }) : '',
    // Not known yet on the review screen of the sign-up.
    user.registrationCompletedAt ? tr(lang, 'member_since', { since: liveTime(lang, user.registrationCompletedAt) }) : '',
  ].filter(Boolean).join('\n'));
}

// Tells the owner of a profile what others cannot see yet, and why.
async function reviewNote(user, media) {
  if (!user.registrationCompletedAt) return '';
  const lang = user.language;
  const after = (await getSetting('moderation'))?.profileReview === 'after';
  const waiting = (status) => status === 'pending' && !after;
  return [
    user.mediaHidden || media.some((item) => waiting(item.reviewStatus)) ? tr(lang, 'media_under_review') : '',
    media.some((item) => item.reviewStatus === 'rejected') ? tr(lang, 'media_rejected') : '',
    user.bio && waiting(user.bioStatus) ? tr(lang, 'bio_under_review') : '',
    user.bio && user.bioStatus === 'rejected' ? tr(lang, 'bio_rejected') : '',
  ].filter(Boolean).join('\n');
}

// Shows a profile in `viewer`'s chat. One item carries the text as its caption;
// several are sent as an album followed by the text, because albums cannot have
// buttons. A media failure never hides the card itself.
export async function sendProfile(viewer, user, { own = false, header = '', footer = '', reply_markup } = {}) {
  const lang = viewer.language;
  const media = own ? await listProfileMedia(user.id) : await (await publicView(user)).media();
  const text = [header, await profileText(user, lang, { own }), own ? await reviewNote(user, media) : '', footer]
    .filter(Boolean).join('\n\n');
  const extra = { parse_mode: 'HTML', ...(reply_markup ? { reply_markup } : {}) };
  const direct = { queueOnThrottle: false };

  if (media.length === 1 && text.length <= 1000) {
    const sent = await sendMedia(viewer.tgId, media[0].kind, media[0].fileId, { ...extra, ...direct, caption: text }).catch(() => null);
    if (sent) return sent;
  } else {
    const album = media.filter((m) => m.kind !== 'animation');
    if (album.length > 1) {
      await callApiSafe('sendMediaGroup', {
        chat_id: Number(viewer.tgId), media: album.map((m) => ({ type: m.kind, media: m.fileId })),
      }, direct).catch(() => {});
    }
    // Telegram albums do not accept GIFs, so those go one by one.
    for (const m of media.filter((x) => x.kind === 'animation' || album.length === 1)) {
      await sendMedia(viewer.tgId, m.kind, m.fileId, direct).catch(() => {});
    }
  }
  return await sendText(viewer.tgId, text, extra);
}
