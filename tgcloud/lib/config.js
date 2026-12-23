// Serverless configuration, default settings, and kv-backed owner/runtime config.
// No process.env or Railway variables exist on Telegram Serverless.
// Bootstrap owner IDs once via:
//   await kv.set('config:owner_ids', [123456789])
import { db, kv, cache } from 'sdk';
import { eq } from 'sdk/db';
import { appSettings, mediaTypes, rolePermissions, dictionaryWords, allowlistPhrases, storePackages } from '../schema.js';
import { DEFAULT_DICTIONARY, DEFAULT_ALLOWLIST } from './profanity.js';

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
    genderFilterMatchCost: 5,
    referralRewardPerParty: 50,
    nameChangeCost: 10,
    ageChangeCost: 10,
    birthdayReward: 10,
    freeProfileMessages: 10,
    dailyQuestionReward: 3,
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
    rescueEnabled: true,
    rescueMaxPerDay: 200,
    reminderHours: [6, 24, 72],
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
    genderFilterEnabled: true,
  },
  moderation: {
    blockUrls: true,
    blockTelegramHandles: true,
    blockPhoneNumbers: true,
    blockInstagramIds: true,
    autoBanReportThreshold: 3,
    autoBanWindowHours: 24,
    autoBanDurationHours: 24,
    profanityEscalationHours: [24, 168, 720, 0], // 0 = permanent
    reportMinChatSeconds: 20,
    reportMinPartnerMessages: 1,
    reportDailyLimit: 5,
    reportFalseLimit: 2,
    reportSuspendDays: 7,
    autoBanMinReporterAgeHours: 24,
    autoBanMinReporterChats: 3,
  },
  app: {
    maintenanceMode: false,
    maintenanceMessage: 'سیستم در حال به‌روزرسانی است.',
    allowNewRegistrations: true,
    enableReferralSystem: true,
    enableDailyRewards: true,
    enableGenderFilter: true,
    enableSupportTickets: true,
    defaultLanguage: 'fa',
    maxMessageLength: 4000,
    // Support is handled by durable in-bot tickets; no unrelated bot handle.
    supportBotHandle: '',
    paymentsTelegramEnabled: true,
  },
  privacy: {
    chatRetentionDays: 30,
    accountDeletionGraceHours: 0,
    deleteChatsOnAccountDeletion: true,
    privacyPolicyFa: '',
    rulesFa: '',
    autoPurgeSchedule: 'daily',
  },
  backup: {
    autoBackupEnabled: true,
    scheduleTimeUtc: '23:30', // 03:00 Tehran
    retentionDays: 90,
    lastRunDate: '',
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
    games: 25,
    theme_ocean: 15,
    theme_garden: 15,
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
    firstBaseCoins: 100,
    firstBonusPct: 50,
    emojiStars: 1,
    emojiToman: 1000,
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

export const DEFAULT_STORE_PACKAGES = [
  { id: 'pack_100', labelFa: '🪙 ۱۰۰ سکه', labelEn: '🪙 100 Coins', labelRu: '🪙 100 монет', coins: 100, starsPrice: 5, sortOrder: 1, active: true },
  { id: 'pack_300', labelFa: '🪙 ۳۰۰ سکه', labelEn: '🪙 300 Coins', labelRu: '🪙 300 монет', coins: 300, starsPrice: 15, sortOrder: 2, active: true },
  { id: 'pack_700', labelFa: '🪙 ۷۰۰ سکه', labelEn: '🪙 700 Coins', labelRu: '🪙 700 монет', coins: 700, starsPrice: 35, sortOrder: 3, active: true },
  { id: 'pack_1500', labelFa: '💎 ۱۵۰۰ سکه', labelEn: '💎 1500 Coins', labelRu: '💎 1500 монет', coins: 1500, starsPrice: 75, sortOrder: 4, active: true },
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
    for (const field of ['initialReward', 'messageCost', 'dailyBonus', 'genderFilterMatchCost', 'referralRewardPerParty', 'nameChangeCost', 'ageChangeCost', 'birthdayReward', 'freeProfileMessages', 'dailyQuestionReward', 'anonMessageCost', 'profileMessageCost', 'referralMinWithdrawToman']) {
      assertNonNegativeInt(value[field], `economy.${field}`);
    }
    assertNonNegativeInt(value.dailyStreakMax, 'economy.dailyStreakMax', { max: 9 });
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
  }
  if (key === 'monetization') {
    for (const [field, val] of Object.entries(value)) {
      if (['updatedBy', 'updatedAt'].includes(field)) continue;
      assertNonNegativeInt(val, `monetization.${field}`);
    }
    assertNonNegativeInt(value.emojiStars, 'monetization.emojiStars', { min: 1 });
  }
  if (key === 'growth') {
    assertNonNegativeInt(value.rescueMaxPerDay, 'growth.rescueMaxPerDay');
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
    if (!Array.isArray(value.profanityEscalationHours) || !value.profanityEscalationHours.length || value.profanityEscalationHours.length > 10) {
      throw new Error('INVALID_CONFIG:moderation.profanityEscalationHours');
    }
    for (const hours of value.profanityEscalationHours) assertNonNegativeInt(hours, 'moderation.profanityEscalationHours');
  }
  if (key === 'privacy') assertNonNegativeInt(value.chatRetentionDays, 'privacy.chatRetentionDays', { min: 7, max: 3650 });
  if (key === 'app') assertNonNegativeInt(value.maxMessageLength, 'app.maxMessageLength', { min: 100, max: 4096 });
  if (key === 'app' && value.defaultLanguage && !['fa', 'en', 'ru'].includes(value.defaultLanguage)) {
    throw new Error('INVALID_CONFIG:app.defaultLanguage');
  }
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

export async function seedDefaults() {
  const seeded = await cache.get('cfg:seeded_v4');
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
  await cache.set('cfg:seeded_v4', true, { ttl: 3600 });
}
