// Shop screens: products, themes, discount codes and gifts for a chat partner.
import { cache } from 'sdk';
import { ownChat } from './chatScreens.js';
import {
  GIFT_ORDER, SHOP_PRODUCTS, VISUAL_GIFTS, checkPromo, confirmQuote, createQuote, findGiftTarget, getMemberPerks, getOwnedThemes, getProductPrice, setTheme,
} from './commerce.js';
import { listFriends } from './friends.js';
import { reasonMessage, tr } from './i18n.js';
import { btn, inline } from './keyboards.js';
import { partnerIdOf } from './matching.js';
import { sendText } from './outbox.js';
import { askFor, perkLines } from './screens.js';
import { THEMES, applyTheme, themeSku } from './themes.js';
import { escapeHtml } from './text.js';

const send = (user, text, rows = [], extra = {}) => sendText(user.tgId, text, { parse_mode: 'HTML', reply_markup: inline(rows), ...extra });
const sayReason = (user, reason) => send(user, reasonMessage(user.language, reason),
  reason === 'INSUFFICIENT_COINS' ? [[btn(tr(user.language, 'btn_get_coins'), 'wallet')]] : []);

// The code a member has typed waits here for their next purchase.
const PROMO_TTL = 3600;
const promoKey = (userId) => `promo:${userId}`;

async function getPromo(user) {
  const code = await cache.get(promoKey(user.id));
  if (!code) return null;
  const check = await checkPromo(code, user.id);
  if (check.ok) return check.promo;
  await cache.delete(promoKey(user.id));
  return null;
}

async function showShop(user, notice = '') {
  const lang = user.language;
  const [promo, { vipUntil, passUntil }] = await Promise.all([getPromo(user), getMemberPerks(user.id)]);
  const rows = [];
  for (const sku of ['vip30', 'msg_pass7']) {
    rows.push([btn(tr(lang, 'item_price', { name: SHOP_PRODUCTS[sku][lang], price: await getProductPrice(sku) }), `shop:quote:${sku}`)]);
  }
  rows.push([btn(tr(lang, 'btn_themes'), 'theme:menu'), btn(tr(lang, 'btn_name_emoji'), 'emoji:menu')]);
  rows.push([btn(tr(lang, 'btn_gift_friend'), 'gift:friends')]);
  rows.push([promo ? btn(tr(lang, 'btn_promo_off'), 'shop:promo_off') : btn(tr(lang, 'btn_promo'), 'shop:promo')]);
  const status = [...perkLines(lang, vipUntil, passUntil), promo && promoLine(lang, promo)].filter(Boolean).join('\n');
  await send(user, [notice, tr(lang, 'shop_title'), status].filter(Boolean).join('\n\n'), rows);
}

const promoLine = (lang, promo) => tr(lang, promo.skuFilter && SHOP_PRODUCTS[promo.skuFilter] ? 'promo_active_item' : 'promo_active', {
  code: promo.code, percent: promo.value, item: SHOP_PRODUCTS[promo.skuFilter]?.[lang] ?? '',
});

async function quoteProduct(user, sku, { recipient = null, chatId = null } = {}) {
  const lang = user.language;
  if (!Object.hasOwn(SHOP_PRODUCTS, sku)) return;
  const promo = await getPromo(user);
  // A code for another product stays saved; this one is offered at its own price.
  const fits = promo && (!promo.skuFilter || promo.skuFilter === sku);
  const result = await createQuote(user.id, sku, { promoCode: fits ? promo.code : null, recipientId: recipient?.id ?? null, chatId });
  if (!result.ok) return await sayReason(user, result.reason);
  const { quote } = result;
  const theme = sku.startsWith('theme_') ? sku.slice(6) : null;
  const about = theme
    ? `${tr(lang, 'theme_preview')}\n\n${applyTheme(theme, `👤 <b>${escapeHtml(user.displayName)}</b>\n📝 …`)}`
    : tr(lang, sku === 'vip30' ? 'vip_about' : 'pass_about');
  const ask = quote.finalPrice < quote.basePrice
    ? tr(lang, 'buy_confirm_promo', { name: SHOP_PRODUCTS[sku][lang], old: quote.basePrice, price: quote.finalPrice, percent: promo.value })
    : tr(lang, 'buy_confirm', { name: SHOP_PRODUCTS[sku][lang], price: quote.finalPrice });
  const to = recipient ? tr(lang, 'gift_to', { name: chatId ? tr(lang, 'your_partner') : escapeHtml(recipient.displayName) }) : '';
  await send(user, [about, to, ask].filter(Boolean).join('\n\n'), [[
    btn(tr(lang, 'btn_buy'), `shop:confirm:${quote.id}`), btn(tr(lang, 'btn_cancel_plain'), recipient ? 'cancel' : theme ? 'theme:menu' : 'shop:menu'),
  ]]);
}

async function confirmPurchase(user, quoteId) {
  const lang = user.language;
  const result = await confirmQuote(user, quoteId);
  if (!result.ok) return await sayReason(user, result.reason);
  const { quote } = result;
  if (quote.promoCode) await cache.delete(promoKey(user.id));
  if (quote.recipientId !== quote.payerId) return await send(user, tr(lang, 'gift_sent', { coins: Number(result.balance) }));
  const vip = quote.sku === 'vip30';
  const next = vip ? tr(lang, 'vip_welcome') : quote.sku.startsWith('theme_') ? tr(lang, 'theme_on') : '';
  await send(user, [tr(lang, 'buy_done', { coins: Number(result.balance) }), next].filter(Boolean).join('\n'),
    vip ? [[btn(tr(lang, 'btn_themes'), 'theme:menu')]] : next ? [[btn(tr(lang, 'btn_profile'), 'prof:show')]] : [], vip ? { effect: 'party' } : {});
}

export async function shop(user, [action, id]) {
  if (action === 'quote') return await quoteProduct(user, id);
  if (action === 'confirm') return await confirmPurchase(user, id);
  if (action === 'promo') return await askFor(user, { step: 'promo_code' }, tr(user.language, 'promo_ask'));
  if (action === 'promo_off') await cache.delete(promoKey(user.id));
  return await showShop(user);
}

// The typed code. False when it cannot be used, so the member can try another.
export async function enterPromo(user, text) {
  const lang = user.language;
  const check = await checkPromo(text, user.id);
  if (!check.ok) {
    await send(user, reasonMessage(lang, check.reason), [[btn(tr(lang, 'btn_cancel_plain'), 'cancel')]]);
    return false;
  }
  await cache.set(promoKey(user.id), check.promo.code, { ttl: PROMO_TTL });
  await showShop(user, tr(lang, 'promo_saved'));
  return true;
}

// ---- profile themes ----
export async function theme(user, [action, key = '']) {
  const lang = user.language;
  if (action === 'set') {
    const saved = await setTheme(user.id, key || null);
    return await send(user, saved ? tr(lang, key ? 'theme_on' : 'theme_off') : reasonMessage(lang, 'FALLBACK'), [[btn(tr(lang, 'btn_profile'), 'prof:show')]]);
  }
  const [perks, owned] = await Promise.all([getMemberPerks(user.id), getOwnedThemes(user.id)]);
  const cells = [];
  for (const [id, item] of Object.entries(THEMES)) {
    const name = `${item.emoji} ${item[lang]}`;
    if (perks.vipUntil || owned.has(id)) cells.push(btn(`${name}${perks.theme === id ? ' ✅' : ''}`, `theme:set:${id}`));
    else if (item.vipOnly) cells.push(btn(tr(lang, 'theme_vip_only', { name }), 'shop:quote:vip30'));
    else cells.push(btn(tr(lang, 'item_price', { name, price: await getProductPrice(themeSku(id)) }), `shop:quote:${themeSku(id)}`));
  }
  const rows = [];
  for (let i = 0; i < cells.length; i += 2) rows.push(cells.slice(i, i + 2));
  if (perks.theme) rows.push([btn(tr(lang, 'btn_theme_off'), 'theme:set:')]);
  await send(user, `${tr(lang, 'themes_title')}\n\n${tr(lang, perks.vipUntil ? 'themes_vip' : 'themes_note')}`, rows);
}

// ---- gifts ----
const BENEFITS = ['vip30', 'msg_pass7'];
const benefitRows = async (lang, target) => await Promise.all(BENEFITS.map(async (key) => (
  [btn(tr(lang, 'item_price', { name: SHOP_PRODUCTS[key][lang], price: await getProductPrice(key) }), `gift:${target}:${key}`)])));

// VIP or the message pass for a friend: choose who, then what, then confirm.
async function giftToFriend(user, [action, id, sku]) {
  const lang = user.language;
  if (action === 'friends') {
    const list = await listFriends(user.id, 30);
    if (!list.length) return await send(user, tr(lang, 'gift_no_friends'), [[btn(tr(lang, 'btn_friends'), 'friends')]]);
    return await send(user, tr(lang, 'gift_who'), list.map((friend) => [btn(friend.displayName, `gift:to:${friend.id}`)]));
  }
  const friend = await findGiftTarget(user.id, id);
  if (!friend) return await sayReason(user, 'RECIPIENT_UNAVAILABLE');
  if (action === 'give' && BENEFITS.includes(sku)) return await quoteProduct(user, sku, { recipient: friend });
  await send(user, tr(lang, 'gift_what', { name: escapeHtml(friend.displayName) }), await benefitRows(lang, `give:${friend.id}`));
}

export async function gift(user, [action, chatId, sku]) {
  const lang = user.language;
  if (['friends', 'to', 'give'].includes(action)) return await giftToFriend(user, [action, chatId, sku]);
  const chat = await ownChat(user, chatId);
  if (!chat || chat.status !== 'active') return await send(user, tr(lang, 'gift_only_chat'));
  if (action === 'benefit') {
    const partner = BENEFITS.includes(sku) && await findGiftTarget(user.id, partnerIdOf(chat, user.id), chat.id);
    return partner ? await quoteProduct(user, sku, { recipient: partner, chatId: chat.id }) : await sayReason(user, 'RECIPIENT_UNAVAILABLE');
  }
  if (action === 'send') {
    if (!Object.hasOwn(VISUAL_GIFTS, sku ?? '')) return;
    const item = VISUAL_GIFTS[sku];
    const result = await createQuote(user.id, sku, { recipientId: partnerIdOf(chat, user.id), chatId: chat.id });
    if (!result.ok) return await sayReason(user, result.reason);
    return await send(user, tr(lang, 'buy_confirm', { name: `${item.emoji} ${item[lang]}`, price: result.quote.finalPrice }), [[
      btn(tr(lang, 'btn_buy'), `shop:confirm:${result.quote.id}`), btn(tr(lang, 'btn_cancel_plain'), 'cancel'),
    ]]);
  }
  const cells = [];
  for (const key of GIFT_ORDER) {
    const item = VISUAL_GIFTS[key];
    cells.push(btn(tr(lang, 'item_price', { name: `${item.emoji} ${item[lang]}`, price: await getProductPrice(key) }), `gift:send:${chat.id}:${key}`));
  }
  const rows = [];
  for (let i = 0; i < cells.length; i += 2) rows.push(cells.slice(i, i + 2));
  rows.push(...await benefitRows(lang, `benefit:${chat.id}`));
  await send(user, tr(lang, 'gift_title'), rows);
}
