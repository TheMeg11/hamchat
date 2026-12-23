// Sign-up: language, rules, name, birthday, gender, photo/video, final preview.
// Every step edits the previous question when it can, so the first contact with
// the bot stays one tidy conversation.
import { db } from 'sdk';
import { eq } from 'sdk/db';
import { users } from '../schema.js';
import { beginBirthday, showBirthdayStep } from './birthday.js';
import { getAdminRole } from './adminCore.js';
import { getModerationDictionary, getSetting } from './config.js';
import { awardAdGift } from './ads.js';
import { giveVip } from './commerce.js';
import { genderLabel, tr } from './i18n.js';
import { btn, inline, languageKeyboard } from './keyboards.js';
import { checkProfanity } from './moderation.js';
import { editText, sendText } from './outbox.js';
import { MAX_PROFILE_MEDIA, addProfileMedia, addTelegramPhoto, listProfileMedia, sendProfile } from './profile.js';
import { allowAction } from './rateGate.js';
import { normalizeDisplayName } from './validators.js';
import { escapeHtml, nowDate } from './text.js';
import { awardRegistrationBonus, isRegistered, nextRegistrationStep, setState } from './users.js';

const STEPS = { lang: 1, rules: 2, reg_name: 3, reg_birth: 4, reg_gender: 5, reg_media: 6 };

function progress(user, step) {
  // While correcting one field from the preview a step number would be wrong.
  if (user.state?.review) return '';
  return `<i>${tr(user.language, 'registration_progress', { step: STEPS[step], total: 6 })}</i>\n\n`;
}

async function enter(user, step, extra = {}) {
  user.state = await setState(user.id, { step, ...(user.state?.review ? { review: true } : {}), ...extra });
}

async function ask(user, step, body, rows, messageId) {
  const text = progress(user, step) + body;
  const extra = { parse_mode: 'HTML', reply_markup: inline(rows) };
  if (messageId && await editText(user.tgId, messageId, text, extra)) return;
  await sendText(user.tgId, text, extra);
}

export async function validDisplayName(raw) {
  const name = normalizeDisplayName(raw);
  const dict = await getModerationDictionary();
  return name.length >= 2 && checkProfanity(name, dict.words, dict.allow).ok ? name : null;
}

// Honors app.allowNewRegistrations; admins can always finish registering.
export async function registrationClosed(user) {
  const app = await getSetting('app');
  if (app?.allowNewRegistrations !== false || await getAdminRole(user.tgId)) return false;
  await sendText(user.tgId, tr(user.language, 'registration_closed'));
  return true;
}

export async function promptRegistrationStep(user, step, { messageId = null } = {}) {
  const lang = user.language;
  if (step === 'lang') {
    await enter(user, 'lang');
    await sendText(user.tgId, tr(lang, 'welcome'), { parse_mode: 'HTML', reply_markup: languageKeyboard() });
  } else if (step === 'rules') {
    await enter(user, 'rules');
    await ask(user, step, tr(lang, 'rules_full'), [[btn(tr(lang, 'accept'), 'reg_accept')]], messageId);
  } else if (step === 'reg_name') {
    await enter(user, 'reg_name');
    const current = await validDisplayName(user.displayName);
    await ask(user, step, tr(lang, 'ask_name'), current ? [[btn(tr(lang, 'btn_use_name', { name: current }), 'reg_name_ok')]] : [], messageId);
  } else if (step === 'reg_birth') {
    await showBirthdayStep(user, await beginBirthday(user), { messageId, prefix: progress(user, step) });
  } else if (step === 'reg_gender') {
    await enter(user, 'reg_gender');
    await ask(user, step, tr(lang, 'reg_gender_prompt'), [
      [btn(genderLabel('female', lang), 'reg_gender:female'), btn(genderLabel('male', lang), 'reg_gender:male')],
    ], messageId);
  } else if (step === 'reg_media') {
    await enter(user, 'reg_media');
    const hasMedia = (await listProfileMedia(user.id)).length > 0;
    await ask(user, step, tr(lang, 'media_prompt', { max: MAX_PROFILE_MEDIA }), [
      [btn(tr(lang, 'btn_use_tg_photo'), 'reg_tg_photo', { style: 'primary' })],
      hasMedia ? [btn(tr(lang, 'btn_continue'), 'reg_media_done', { style: 'success' })] : [btn(tr(lang, 'btn_skip'), 'reg_media_done')],
      ...(hasMedia ? [[btn(tr(lang, 'btn_media_clear'), 'reg_media_clear')]] : []),
    ], messageId);
  } else {
    await showReview(user);
  }
}

export async function showReview(user) {
  const lang = user.language;
  user.state = await setState(user.id, { step: 'reg_review' });
  await sendProfile(user, user, {
    own: true,
    footer: tr(lang, 'review_note'),
    reply_markup: inline([
      [btn(tr(lang, 'btn_change'), 'reg_edit', { style: 'primary' }), btn(tr(lang, 'btn_confirm'), 'reg_confirm', { style: 'success' })],
      [btn(tr(lang, 'set_visible', { state: tr(lang, user.discoverStatus === 'off' ? 'off' : 'on') }), 'reg_visible')],
    ]),
  });
}

export async function showReviewEdit(user) {
  const lang = user.language;
  await sendText(user.tgId, tr(lang, 'review_what'), { reply_markup: inline([
    [btn(tr(lang, 'field_name'), 'reg_edit:reg_name'), btn(tr(lang, 'field_birth'), 'reg_edit:reg_birth')],
    [btn(tr(lang, 'field_gender'), 'reg_edit:reg_gender'), btn(tr(lang, 'field_media'), 'reg_edit:reg_media')],
    [btn(tr(lang, 'btn_step_back'), 'reg_review')],
  ]) });
}

// After a field is saved: back to the preview when it was a correction,
// otherwise on to the next question.
export async function continueRegistration(user, after, options = {}) {
  if (user.state?.review) return await showReview(user);
  const order = ['rules', 'reg_name', 'reg_birth', 'reg_gender', 'reg_media', 'reg_review'];
  let next = order[order.indexOf(after) + 1];
  // Never skip a field that is still missing.
  user.state = { step: next };
  const required = nextRegistrationStep(user);
  if (required && order.indexOf(required) < order.indexOf(next)) next = required;
  await promptRegistrationStep(user, next, options);
}

export async function saveRegistrationName(user, raw, options = {}) {
  const name = await validDisplayName(raw);
  if (!name) {
    await sendText(user.tgId, tr(user.language, 'name_invalid'));
    return;
  }
  await db.update(users).set({ displayName: name }).where(eq(users.id, user.id)).run();
  user.displayName = name;
  await continueRegistration(user, 'reg_name', options);
}

// One answer per album: its photos arrive as separate messages.
export async function receiveProfileMedia(user, msg, keyboard) {
  const lang = user.language;
  const result = await addProfileMedia(user.id, msg);
  const first = !msg.media_group_id || await allowAction(`album:${msg.media_group_id}:${result.ok}`, user.id, 1, 86400);
  if (!first) return result;
  const key = result.ok ? 'media_saved' : result.reason === 'FULL' ? 'media_full' : 'media_wrong';
  await sendText(user.tgId, tr(lang, key, { max: MAX_PROFILE_MEDIA }), { reply_markup: inline(keyboard) });
  return result;
}

export async function handleRegistrationMessage(user, msg, text) {
  const step = user.state?.step === 'lang' ? 'lang' : nextRegistrationStep(user);
  if (step === 'reg_name' && text) return await saveRegistrationName(user, text);
  if (step === 'reg_media' && !text) {
    return await receiveProfileMedia(user, msg, [[btn(tr(user.language, 'btn_continue'), 'reg_media_done', { style: 'success' })]]);
  }
  await promptRegistrationStep(user, step ?? 'reg_review');
}

export async function useTelegramPhoto(user) {
  const result = await addTelegramPhoto(user);
  if (result.ok) return true;
  await sendText(user.tgId, tr(user.language, result.reason === 'FULL' ? 'media_full' : 'media_no_tg_photo', { max: MAX_PROFILE_MEDIA }));
  return false;
}

export async function saveGender(user, gender, options) {
  await db.update(users).set({ gender }).where(eq(users.id, user.id)).run();
  user.gender = gender;
  await continueRegistration(user, 'reg_gender', options);
}

export async function toggleReviewVisibility(user) {
  user.discoverStatus = user.discoverStatus === 'off' ? null : 'off';
  await db.update(users).set({ discoverStatus: user.discoverStatus }).where(eq(users.id, user.id)).run();
  return user.discoverStatus !== 'off';
}

// Final confirmation. Returns the welcome text, or null when a required field
// is missing or the profile was already confirmed.
export async function completeRegistration(user) {
  user.state = { step: 'reg_review' };
  const missing = nextRegistrationStep(user);
  if (missing !== 'reg_review') {
    if (missing) await promptRegistrationStep(user, missing);
    return null;
  }
  Object.assign(user, { state: null, registrationCompletedAt: nowDate(), discoverStatus: user.discoverStatus === 'off' ? 'off' : 'on' });
  if (!isRegistered(user)) throw new Error('REGISTRATION_INCOMPLETE');
  await db.update(users).set({
    state: null, registrationCompletedAt: user.registrationCompletedAt, discoverStatus: user.discoverStatus,
  }).where(eq(users.id, user.id)).run();
  const bonus = await awardRegistrationBonus(user.id);
  const gift = await awardAdGift(user);
  const vipDays = Number((await getSetting('economy'))?.trialVipDays ?? 0);
  const vip = await giveVip(user.id, vipDays, `trialvip:${user.id}`);
  user.coinBalance = Number(user.coinBalance ?? 0) + bonus.coins + gift;
  return tr(user.language, 'registration_complete', { name: escapeHtml(user.displayName), coins: bonus.coins })
    + (gift ? `\n\n${tr(user.language, 'ad_gift', { coins: gift })}` : '')
    + (vip ? `\n\n${tr(user.language, 'trial_vip', { days: vipDays })}` : '');
}
