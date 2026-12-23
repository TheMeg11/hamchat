import test from 'node:test';
import assert from 'node:assert/strict';
import { toAsciiDigits, escapeHtml, parseIntStrict, sha256Hex } from '../tgcloud/lib/text.js';
import { normalizeDisplayName, normalizeBio, validateIranIban, luhnCheck, parseDestination, clampInt, normalizePromoCode } from '../tgcloud/lib/validators.js';
import { isValidJalaliDate, jalaliToGregorian, computeAge, tehranDay } from '../tgcloud/lib/dates.js';
import { normalizeQuery, escapeLike } from '../tgcloud/lib/search.js';
import { moderateText, checkProfanity, checkContact } from '../tgcloud/lib/moderation.js';
import { tr } from '../tgcloud/lib/i18n.js';
import { STRINGS as BASE_STRINGS } from '../tgcloud/lib/i18nData.js';
import { FLOW_STRINGS } from '../tgcloud/lib/i18nFlows.js';
import { homeReplyKeyboard, searchReplyKeyboard, chatReplyKeyboard, matchCardKeyboard, actionForLabel } from '../tgcloud/lib/keyboards.js';

test('text helpers: digits, HTML escape, strict int, sha256', async () => {
  assert.equal(toAsciiDigits('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(toAsciiDigits('٠١٢٣٤٥٦٧٨٩'), '0123456789');
  assert.equal(escapeHtml('<script>"&"</script>'), '&lt;script&gt;&quot;&amp;&quot;&lt;/script&gt;');
  assert.equal(parseIntStrict('۴۲'), 42);
  assert.equal(parseIntStrict('42abc'), null);
  const hash = await sha256Hex('abc');
  assert.equal(hash, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('validators: names, bio, IBAN, card Luhn & masking', () => {
  assert.equal(normalizeDisplayName('  علی   رضایی '), 'علی رضایی');
  assert.equal(normalizeBio('سلام دنیا'), 'سلام دنیا');
  assert.ok(validateIranIban('ir062960000000100324200001'));
  assert.equal(validateIranIban('XX1234'), null);
  assert.equal(luhnCheck('1234'), false);
  const dest = parseDestination('IR062960000000100324200001');
  assert.equal(dest?.type, 'iban');
  assert.ok(dest?.masked.includes('****'));
  assert.equal(clampInt('999', 1, 50, 10), 50);
  assert.equal(normalizePromoCode('save-20!'), 'SAVE-20');
});

test('dates: Jalali conversion, age, Tehran date key', () => {
  assert.equal(isValidJalaliDate(1375, 1, 15), true);
  assert.equal(isValidJalaliDate(1375, 13, 1), false);
  const g = jalaliToGregorian(1400, 1, 1);
  assert.equal(g.gy, 2021);
  assert.equal(g.gm, 3);
  assert.equal(g.gd, 21);
  assert.ok(computeAge(2000, 1, 1) >= 25);
  assert.match(tehranDay(), /^\d{4}-\d{2}-\d{2}$/);
});

test('search: Arabic-to-Persian normalization and LIKE escape', () => {
  assert.equal(normalizeQuery('علي كریم\u200cپور'), 'علی کریم پور');
  assert.equal(escapeLike('100%_test'), '100\\%\\_test');
});

test('moderation: profanity, homoglyphs, obfuscation, contact leaks, allowlist', () => {
  assert.equal(checkProfanity('سلام خوبی دوست من').ok, true);
  assert.equal(checkProfanity('تو یک جنده هستی').ok, false);
  assert.equal(checkProfanity('f.u.c.k').ok, false);
  assert.equal(checkProfanity('fuсk').ok, false); // Cyrillic с homoglyph
  assert.equal(checkContact('https://evil.example').ok, false);
  assert.equal(checkContact('t.me/mychannel').ok, false);
  assert.equal(checkContact('09123456789').ok, false);
  assert.equal(checkContact('۰۹۱۲۳۴۵۶۷۸۹').ok, false);
  assert.equal(checkContact('بیا دایرکت @myhandle123').ok, false);
  assert.equal(checkContact('insta: cool_user').ok, false);
  assert.equal(checkContact('test@example.com').ok, false);
  assert.equal(moderateText('سلام خوبی؟').ok, true);
  assert.equal(checkProfanity('کیر').ok, false);
  assert.equal(checkProfanity('آرش').ok, true);
});

const STRINGS = { ...BASE_STRINGS, ...FLOW_STRINGS };

test('i18n: trilingual lookup and zero Bale/account-link strings', () => {
  assert.ok(tr('fa', 'welcome').length > 0);
  assert.ok(tr('en', 'welcome').length > 0);
  assert.ok(tr('ru', 'welcome').length > 0);
  assert.equal('pay_bale' in STRINGS, false);
  const blob = JSON.stringify(STRINGS).toLowerCase();
  assert.equal(/پیام[\u200c ]?رسان بله|ربات بله|بله‌ای|\bbale\b/.test(blob), false, 'i18n should not mention Bale messenger');
  assert.equal(blob.includes('tapi.bale.ai'), false);
});

test('keyboards: zero raw i18n keys, all reply buttons map to actions in fa/en/ru', () => {
  const rawKeyRe = /^[a-z]+_[a-z0-9_]+$/;
  for (const lang of ['fa', 'en', 'ru']) {
    for (const kb of [
      homeReplyKeyboard(lang, { isAdmin: true }),
      searchReplyKeyboard(lang),
      chatReplyKeyboard(lang, { isFriendRoom: false }),
      chatReplyKeyboard(lang, { isFriendRoom: true }),
    ]) {
      for (const row of kb.keyboard) {
        for (const button of row) {
          assert.equal(rawKeyRe.test(button.text), false, `Raw key shown on ${lang} button: ${button.text}`);
          assert.ok(actionForLabel(button.text), `Button label has no action mapping (${lang}): ${button.text}`);
        }
      }
    }
    const mc = matchCardKeyboard(lang, 123, { liked: false, isFriendRoom: false });
    for (const row of mc.inline_keyboard) {
      for (const button of row) {
        assert.equal(rawKeyRe.test(button.text), false, `Raw key shown on ${lang} matchCard button: ${button.text}`);
      }
    }
  }
  assert.ok(tr('fa', 'accept') !== 'accept');
  // The app says «همچت» everywhere; these are the wrong words it replaced.
  // The search line alone keeps the exact text its specification asks for.
  const line = tr('fa', 'search_status');
  assert.equal(line, '🔎 در حال پیدا کردن هم‌صحبت...');
  assert.equal(/همدست|هم‌صحبت|هم صحبت/.test(JSON.stringify(STRINGS).replace(line, '')), false);
});
