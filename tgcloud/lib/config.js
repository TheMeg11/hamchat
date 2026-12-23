// Serverless configuration, default settings, and kv-backed owner/runtime config.
// No process.env or Railway variables exist on Telegram Serverless.
// Bootstrap owner IDs once via:
//   await kv.set('config:owner_ids', [123456789])
import { db, kv, cache } from 'sdk';
import { and, eq, inArray } from 'sdk/db';
import { appSettings, mediaTypes, rolePermissions, dictionaryWords, allowlistPhrases, storePackages } from '../schema.js';
import { DEFAULT_DICTIONARY, DEFAULT_ALLOWLIST, RETIRED_WORDS } from './profanity.js';

export const BOT_SETUP_VERSION = '5.0.0';
export const SCHEMA_VERSION = '4.0.0';
export const BACKUP_FORMAT_VERSION = '1';
export const BACKUP_ENCRYPTION_KV_KEY = 'config:backup_encryption_key';

export const OWNER_IDS_KV_KEY = 'config:owner_ids';
export const BOT_USERNAME_KV_KEY = 'config:bot_username';
export const WEBAPP_URL_KV_KEY = 'config:webapp_url';

export const DEFAULT_SETTINGS = {
  economy: {
    initialReward: 20,
    messageCost: 1,
    dailyBonus: 5,
    referralRewardPerParty: 50,
    birthdayReward: 10,
    freeProfileMessages: 10,
    dailyQuestionReward: 3,
    trialVipDays: 1, // VIP for new members, 0 = off
    inviteVipCount: 5, // invited friends (after their first chat) for a one-time VIP gift, 0 = off
    inviteVipDays: 7,
    dailyStreakMax: 9, // most extra coins a claim streak can add
    // null = same price as a chat message
    anonMessageCost: null,
    profileMessageCost: null,
    referralCommissionPercent: 20,
    referralMinWithdrawToman: 100000,
    updatedBy: 'system',
    updatedAt: null,
  },
  growth: {
    maxFriends: 50,
    updatedBy: 'system',
    updatedAt: null,
  },
  matching: {
    enabled: true,
    maxQueueSize: 1000,
    searchTimeoutSec: 300,
    idleTimeoutSec: 900,
    repeatMatchCooldownMin: 30,
    preferenceRelaxSec: 45, // how long only the default gender is searched for before everybody is
  },
  moderation: {
    blockUrls: true,
    blockTelegramHandles: true,
    blockPhoneNumbers: true,
    blockInstagramIds: true,
    autoBanReportThreshold: 3,
    autoBanWindowHours: 24,
    autoBanDurationHours: 24,
    profanityEscalationHours: [24, 168, 720], // the last one repeats; only a person bans for good
    reportMinChatSeconds: 20,
    reportMinPartnerMessages: 1,
    reportDailyLimit: 5,
    reportFalseLimit: 2,
    reportSuspendDays: 7,
    autoBanMinReporterAgeHours: 24,
    autoBanMinReporterChats: 3,
    profileReview: 'before', // before = photos and bios are hidden until approved | after = shown, then reviewed
  },
  // Points per offence; they fade with time. See abuse.js for what a score does.
  antispam: {
    enabled: true,
    floodMessages: 15,
    floodSeconds: 10,
    floodPoints: 3,
    repeatMessages: 3, // the same longer text within ten minutes, to anybody
    repeatPoints: 3,
    strangersPerHour: 20,
    strangersPoints: 2,
    contactPoints: 2,
    warnAt: 4,
    slowAt: 8,
    slowSeconds: 5,
    pauseAt: 14,
    pauseMinutes: 15,
    reviewAt: 30,
    fadePerHour: 3,
  },
  app: {
    maintenanceMode: false,
    maintenanceMessage: '', // empty = the built-in text in the member's language
    allowNewRegistrations: true,
    enableReferralSystem: true,
    enableDailyRewards: true,
    enableGenderFilter: true,
    maxMessageLength: 4000,
    paymentsTelegramEnabled: true,
  },
  privacy: {
    chatRetentionDays: 30,
  },
  backup: {
    autoBackupEnabled: true,
    retentionDays: 90,
  },
  store: {
    tomanPerCoin: 200,
    coinsPerStar: 20,
    customMinCoins: 10,
    customMaxCoins: 5000,
    updatedBy: 'system',
    updatedAt: null,
  },
  monetization: {
    enabled: true,
    theme_ocean: 15,
    theme_garden: 15,
    theme_blossom: 20,
    theme_fire: 30,
    theme_galaxy: 40,
    rose: 5,
    candy: 6,
    heart: 7,
    coffee: 8,
    book: 10,
    balloon: 12,
    cake: 15,
    bouquet: 25,
    teddy: 50,
    reconnectToman: 1000,
    reconnectCoins: null, // null = reconnectToman converted with store.tomanPerCoin
    emojiStars: 1,
  },
};

export const ROLE_DEFAULT_PERMISSIONS = {
  owner: ['*'],
  senior_admin: [
    'dashboard.view', 'users.view', 'users.edit', 'users.ban', 'users.coins',
    'chats.view_reported', 'reports.view', 'reports.resolve', 'moderation.manage',
    'bans.manage', 'economy.view', 'store.manage', 'payments.view',
    'referrals.view', 'withdrawals.manage', 'daily_rewards.manage', 'media.configure',
    'broadcast.send', 'support.view', 'support.reply', 'audit.view', 'backups.view',
    'backups.create', 'monitoring.view',
  ],
  moderator: [
    'dashboard.view', 'users.view', 'chats.view_reported', 'reports.view',
    'reports.resolve', 'moderation.manage', 'bans.manage', 'appeals.review',
    'support.view', 'audit.view',
  ],
  support: [
    'dashboard.view', 'users.view', 'support.view', 'support.reply',
    'reports.view', 'payments.view',
  ],
};

// Never grantable to a limited role: Stars refunds, private conversations, and
// admin management belong to the owner. getRolePermissions() strips these even
// when an older role_permissions row still contains them.
export const OWNER_ONLY_PERMISSIONS = ['payments.refund', 'chats.view_all', 'admins.manage'];

// Permissions the owner can assign to a role or a single admin from the Mini App.
export const ASSIGNABLE_PERMISSIONS = [
  'dashboard.view', 'economy.view', 'monitoring.view', 'audit.view',
  'users.view', 'users.edit', 'users.ban', 'users.coins',
  'reports.view', 'reports.resolve', 'chats.view_reported', 'moderation.manage',
  'support.view', 'support.reply',
  'broadcast.send', 'ads.manage',
  'payments.view', 'withdrawals.manage', 'store.manage', 'economy.configure',
  'matching.configure', 'media.configure', 'settings.manage',
  'backups.view', 'backups.create', 'monitoring.manage',
];

// An action is useless without the page it lives on, so they switch together.
export const PERMISSION_NEEDS = {
  'users.edit': 'users.view', 'users.ban': 'users.view', 'users.coins': 'users.view',
  'reports.resolve': 'reports.view', 'chats.view_reported': 'reports.view',
  'support.reply': 'support.view', 'backups.create': 'backups.view', 'monitoring.manage': 'monitoring.view',
};

export const ADMIN_ROLES = ['senior_admin', 'moderator', 'support'];

export const SETTINGS_PERMISSIONS = {
  economy: 'economy.configure',
  growth: 'settings.manage',
  matching: 'matching.configure',
  moderation: 'moderation.manage',
  antispam: 'moderation.manage',
  app: 'settings.manage',
  privacy: 'settings.manage',
  backup: 'backups.create',
  store: 'store.manage',
  monetization: 'store.manage',
};

export const MEDIA_KEYS = [
  'text', 'photo', 'voice', 'video', 'document', 'audio',
  'sticker', 'animation', 'location', 'contact', 'video_note', 'poll',
];

// Bigger packs carry a bonus (7, 14 and 20 percent) over 20 coins per Star.
export const DEFAULT_STORE_PACKAGES = [
  { id: 'pack_100', labelFa: '🪙 ۱۰۰ سکه', labelEn: '🪙 100 Coins', labelRu: '🪙 100 монет', coins: 100, starsPrice: 5, sortOrder: 1, active: true },
  { id: 'pack_300', labelFa: '🪙 ۳۲۰ سکه', labelEn: '🪙 320 Coins', labelRu: '🪙 320 монет', coins: 320, starsPrice: 15, sortOrder: 2, active: true },
  { id: 'pack_700', labelFa: '🪙 ۸۰۰ سکه', labelEn: '🪙 800 Coins', labelRu: '🪙 800 монет', coins: 800, starsPrice: 35, sortOrder: 3, active: true },
  { id: 'pack_1500', labelFa: '💎 ۱۸۰۰ سکه', labelEn: '💎 1800 Coins', labelRu: '💎 1800 монет', coins: 1800, starsPrice: 75, sortOrder: 4, active: true },
];

export const AUDIENCE_LABELS = {
  all: { fa: '👥 همه کاربران', en: '👥 All users', ru: '👥 Все пользователи' },
  vip: { fa: '⭐ VIP', en: '⭐ VIP', ru: '⭐ VIP' },
  non_vip: { fa: '👤 غیر VIP', en: '👤 Non-VIP', ru: '👤 Не VIP' },
  new_24h: { fa: '🆕 جدیدِ امروز', en: '🆕 New today (24h)', ru: '🆕 Новые за 24ч' },
  new_7d: { fa: '🌱 تازهٔ این هفته', en: '🌱 New this week (7d)', ru: '🌱 Новые за 7д' },
  new_30d: { fa: '📅 جدیدِ این ماه', en: '📅 New this month (30d)', ru: '📅 Новые за 30д' },
};

function clone(val) {
  return JSON.parse(JSON.stringify(val));
}

function assertNonNegativeInt(value, label, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(`INVALID_CONFIG:${label}`);
  }
  return n;
}

// Validate the merged configuration before it reaches app_settings. Financial
// values are integers in their native unit; no hidden exchange-rate conversion.
export function validateSettingsSection(key, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_CONFIG_SECTION');
  if (key === 'economy') {
    for (const field of ['initialReward', 'messageCost', 'dailyBonus', 'referralRewardPerParty', 'birthdayReward', 'freeProfileMessages', 'dailyQuestionReward', 'anonMessageCost', 'profileMessageCost', 'referralMinWithdrawToman']) {
      assertNonNegativeInt(value[field], `economy.${field}`);
    }
    assertNonNegativeInt(value.dailyStreakMax, 'economy.dailyStreakMax', { max: 9 });
    assertNonNegativeInt(value.trialVipDays, 'economy.trialVipDays', { max: 365 });
    assertNonNegativeInt(value.inviteVipCount, 'economy.inviteVipCount', { max: 1000 });
    assertNonNegativeInt(value.inviteVipDays, 'economy.inviteVipDays', { min: 1, max: 365 });
    assertNonNegativeInt(value.referralCommissionPercent, 'economy.referralCommissionPercent', { max: 100 });
  }
  if (key === 'store') {
    assertNonNegativeInt(value.tomanPerCoin, 'store.tomanPerCoin', { min: 1 });
    assertNonNegativeInt(value.coinsPerStar, 'store.coinsPerStar', { min: 1 });
    assertNonNegativeInt(value.customMinCoins, 'store.customMinCoins', { min: 1 });
    assertNonNegativeInt(value.customMaxCoins, 'store.customMaxCoins', { min: 1 });
    if (Number(value.customMinCoins) > Number(value.customMaxCoins)) throw new Error('INVALID_CONFIG:store.customRange');
  }
  if (key === 'matching') {
    assertNonNegativeInt(value.maxQueueSize, 'matching.maxQueueSize', { min: 1 });
    assertNonNegativeInt(value.searchTimeoutSec, 'matching.searchTimeoutSec', { min: 60 });
    assertNonNegativeInt(value.idleTimeoutSec, 'matching.idleTimeoutSec', { min: 120 });
    assertNonNegativeInt(value.repeatMatchCooldownMin, 'matching.repeatMatchCooldownMin');
    assertNonNegativeInt(value.preferenceRelaxSec, 'matching.preferenceRelaxSec', { max: 3600 });
  }
  if (key === 'monetization') {
    for (const [field, val] of Object.entries(value)) {
      if (['updatedBy', 'updatedAt'].includes(field)) continue;
      assertNonNegativeInt(val, `monetization.${field}`);
    }
    assertNonNegativeInt(value.emojiStars, 'monetization.emojiStars', { min: 1 });
  }
  if (key === 'growth') {
    assertNonNegativeInt(value.maxFriends, 'growth.maxFriends', { min: 1 });
  }
  if (key === 'backup') assertNonNegativeInt(value.retentionDays, 'backup.retentionDays', { min: 1 });
  if (key === 'moderation') {
    for (const field of ['autoBanWindowHours', 'autoBanDurationHours', 'reportDailyLimit', 'reportFalseLimit', 'reportSuspendDays']) {
      assertNonNegativeInt(value[field], `moderation.${field}`, { min: 1 });
    }
    assertNonNegativeInt(value.autoBanReportThreshold, 'moderation.autoBanReportThreshold', { min: 2 });
    for (const field of ['reportMinChatSeconds', 'reportMinPartnerMessages', 'autoBanMinReporterAgeHours', 'autoBanMinReporterChats']) {
      assertNonNegativeInt(value[field], `moderation.${field}`);
    }
    if (!['before', 'after'].includes(value.profileReview)) throw new Error('INVALID_CONFIG:moderation.profileReview');
    if (!Array.isArray(value.profanityEscalationHours) || !value.profanityEscalationHours.length || value.profanityEscalationHours.length > 10) {
      throw new Error('INVALID_CONFIG:moderation.profanityEscalationHours');
    }
    for (const hours of value.profanityEscalationHours) assertNonNegativeInt(hours, 'moderation.profanityEscalationHours', { min: 1 });
  }
  if (key === 'antispam') {
    for (const [field, val] of Object.entries(value)) {
      if (['enabled', 'updatedBy', 'updatedAt'].includes(field)) continue;
      assertNonNegativeInt(val, `antispam.${field}`, { min: field.endsWith('Points') ? 0 : 1, max: 100_000 });
    }
    // A step that cannot be reached, or comes before the one below it, is a mistake.
    if (!(value.warnAt < value.slowAt && value.slowAt < value.pauseAt && value.pauseAt < value.reviewAt)) throw new Error('INVALID_CONFIG:antispam.order');
  }
  if (key === 'privacy') assertNonNegativeInt(value.chatRetentionDays, 'privacy.chatRetentionDays', { min: 7, max: 3650 });
  if (key === 'app') assertNonNegativeInt(value.maxMessageLength, 'app.maxMessageLength', { min: 100, max: 4096 });
  return true;
}

export async function getOwnerIds() {
  const cached = await cache.get('cfg:owner_ids');
  if (Array.isArray(cached)) return cached.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  const stored = await kv.get(OWNER_IDS_KV_KEY);
  const ids = Array.isArray(stored)
    ? stored.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0)
    : [];
  await cache.set('cfg:owner_ids', ids, { ttl: 60 });
  return ids;
}

export async function setOwnerIds(ids) {
  const clean = [...new Set((ids ?? []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];
  await kv.set(OWNER_IDS_KV_KEY, clean);
  await cache.set('cfg:owner_ids', clean, { ttl: 60 });
  return clean;
}

export async function getBotUsername() {
  const cached = await cache.get('cfg:bot_username');
  if (typeof cached === 'string' && cached) return cached;
  const stored = await kv.get(BOT_USERNAME_KV_KEY);
  if (typeof stored === 'string' && stored) {
    await cache.set('cfg:bot_username', stored, { ttl: 3600 });
    return stored;
  }
  return '';
}

export async function getWebAppUrl() {
  const stored = await kv.get(WEBAPP_URL_KV_KEY);
  return typeof stored === 'string' ? stored : '';
}

export async function getSetting(key) {
  const cacheKey = `setting:${key}`;
  const cached = await cache.get(cacheKey);
  if (cached !== null) return clone(cached);
  const row = await db.select().from(appSettings).where(eq(appSettings.key, key)).get();
  const base = DEFAULT_SETTINGS[key];
  const merged = row?.value
    ? (base && typeof base === 'object' && !Array.isArray(base) ? { ...clone(base), ...clone(row.value) } : clone(row.value))
    : (base ? clone(base) : null);
  // Saved by earlier versions: 0 used to mean a permanent ban by the bot itself.
  if (key === 'moderation') {
    const steps = [].concat(merged.profanityEscalationHours).filter((hours) => hours > 0);
    merged.profanityEscalationHours = steps.length ? steps : clone(base.profanityEscalationHours);
  }
  if (merged !== null) {
    await cache.set(cacheKey, merged, { ttl: 30 });
  }
  return merged;
}

export async function setSetting(key, value) {
  const base = DEFAULT_SETTINGS[key];
  const next = base && typeof base === 'object' && !Array.isArray(base)
    ? { ...clone(base), ...clone(value), updatedAt: new Date().toISOString() }
    : clone(value);
  validateSettingsSection(key, next);
  await db.insert(appSettings)
    .values({ key, value: next, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value: next, updatedAt: new Date() },
    })
    .run();
  await cache.set(`setting:${key}`, next, { ttl: 30 });
  return next;
}

export async function getMediaRules() {
  const cached = await cache.get('cfg:media_types');
  if (cached && typeof cached === 'object') return cached;
  const rows = await db.select().from(mediaTypes).all();
  const map = {};
  for (const key of MEDIA_KEYS) {
    map[key] = { enabled: true, maxBytes: 20 * 1024 * 1024 };
  }
  for (const row of rows) {
    map[row.key] = { enabled: Boolean(row.enabled), maxBytes: Number(row.maxBytes || 20 * 1024 * 1024) };
  }
  await cache.set('cfg:media_types', map, { ttl: 60 });
  return map;
}

export async function invalidateMediaRules() {
  await cache.delete('cfg:media_types');
}

export async function getModerationDictionary() {
  const cached = await cache.get('cfg:mod_dict');
  if (cached && Array.isArray(cached.words) && Array.isArray(cached.allow)) {
    return cached;
  }
  const [dictRows, allowRows] = await Promise.all([
    db.select().from(dictionaryWords).all(),
    db.select().from(allowlistPhrases).all(),
  ]);
  const words = dictRows.length
    ? dictRows.map((r) => ({ word: r.word, severity: r.severity, action: r.action }))
    : DEFAULT_DICTIONARY;
  const allow = allowRows.length
    ? allowRows.map((r) => r.phrase)
    : DEFAULT_ALLOWLIST;
  const data = { words, allow };
  await cache.set('cfg:mod_dict', data, { ttl: 120 });
  return data;
}

export async function invalidateModerationDictionary() {
  await cache.delete('cfg:mod_dict');
}

// Corrects data that earlier versions wrote. Runs once; anything the owner has
// changed since (another price, a rewritten message) is left alone.
const UPGRADE_KV_KEY = 'upgrade:2026-12-store-and-filter';
const OLD_PACK_COINS = { pack_300: [300, 15], pack_700: [700, 35], pack_1500: [1500, 75] };

async function upgradeStoredDefaults() {
  if (await kv.get(UPGRADE_KV_KEY)) return;
  for (const [id, [coins, starsPrice]] of Object.entries(OLD_PACK_COINS)) {
    const { labelFa, labelEn, labelRu, coins: next } = DEFAULT_STORE_PACKAGES.find((pkg) => pkg.id === id);
    await db.update(storePackages).set({ labelFa, labelEn, labelRu, coins: next })
      .where(and(eq(storePackages.id, id), eq(storePackages.coins, coins), eq(storePackages.starsPrice, starsPrice))).run();
  }
  await db.delete(dictionaryWords).where(inArray(dictionaryWords.word, RETIRED_WORDS)).run();
  await db.insert(dictionaryWords).values(DEFAULT_DICTIONARY.map(({ word, severity, action }) => ({ word, severity, action })))
    .onConflictDoNothing({ target: dictionaryWords.word }).run();
  await invalidateModerationDictionary();
  const app = await getSetting('app');
  if (app?.maintenanceMessage === 'سیستم در حال به‌روزرسانی است.') await setSetting('app', { ...app, maintenanceMessage: '' });
  await kv.set(UPGRADE_KV_KEY, true);
}

// Set by lib/restore.js from the backup before the load until its end. Nobody may
// write a row in that time, or the result would not be the file.
export const CLOSED_KEY = 'restore:closed';
export const closedForRestore = async () => Boolean(await cache.get(CLOSED_KEY));

export async function seedDefaults() {
  if (await closedForRestore()) return;
  const seeded = await cache.get('cfg:seeded_v5');
  if (seeded) return;
  await db.insert(appSettings).values({ key: 'schema_version', value: SCHEMA_VERSION, updatedAt: new Date() })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: SCHEMA_VERSION, updatedAt: new Date() } }).run();

  for (const [key, val] of Object.entries(DEFAULT_SETTINGS)) {
    await db.insert(appSettings)
      .values({ key, value: val, updatedAt: new Date() })
      .onConflictDoNothing({ target: appSettings.key })
      .run();
  }
  for (const [role, permissions] of Object.entries(ROLE_DEFAULT_PERMISSIONS)) {
    await db.insert(rolePermissions)
      .values({ role, permissions })
      .onConflictDoNothing({ target: rolePermissions.role })
      .run();
  }
  for (const key of MEDIA_KEYS) {
    await db.insert(mediaTypes)
      .values({ key, enabled: true, maxBytes: 20 * 1024 * 1024 })
      .onConflictDoNothing({ target: mediaTypes.key })
      .run();
  }
  for (const pkg of DEFAULT_STORE_PACKAGES) {
    await db.insert(storePackages)
      .values(pkg)
      .onConflictDoNothing({ target: storePackages.id })
      .run();
  }
  const dictCount = await db.$count(dictionaryWords);
  if (dictCount === 0) {
    const chunk = DEFAULT_DICTIONARY.map((d) => ({
      word: d.word,
      severity: d.severity,
      action: d.action,
    }));
    await db.insert(dictionaryWords)
      .values(chunk)
      .onConflictDoNothing({ target: dictionaryWords.word })
      .run();
  }
  const allowCount = await db.$count(allowlistPhrases);
  if (allowCount === 0) {
    await db.insert(allowlistPhrases)
      .values(DEFAULT_ALLOWLIST.map((phrase) => ({ phrase })))
      .onConflictDoNothing({ target: allowlistPhrases.phrase })
      .run();
  }
  await upgradeStoredDefaults();
  await cache.set('cfg:seeded_v5', true, { ttl: 3600 });
}
