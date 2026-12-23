// HamChat (هم‌چت) — Telegram Serverless SQLite Schema (sdk/db)
//
// Rules enforced by the platform:
// - NO foreign keys (.references() and foreignKey() throw at declaration).
//   Relational integrity is enforced in tgcloud/lib/ (delete children before parents).
// - Drops happen ONLY via .deprecated('reason') + npx tgcloud migrate.
// - Always await every query. Single-statement atomic UPDATE/INSERT ... RETURNING
//   replaces SQL BEGIN/COMMIT transactions.
import {
  table,
  integer,
  text,
  boolean,
  json,
  index,
  uniqueIndex,
  check,
  sql,
} from 'sdk/db';

// ------------------------------------------------------------------ users ----
export const users = table('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  tgId: integer('tg_id').notNull().unique(),
  publicId: text('public_id'),                                // unique via uq_users_public_id (ALTER TABLE safe)
  username: text('username'),
  displayName: text('display_name').notNull().default(''),
  age: integer('age').notNull().default(0),
  gender: text('gender'),                                   // male | female | '' | null
  bio: text('bio'),
  photoFileId: text('photo_file_id'),
  language: text('language').notNull().default('fa'),       // fa | en | ru
  city: text('city').notNull().default(''),
  coinBalance: integer('coin_balance').notNull().default(0),
  status: text('status').notNull().default('active'),       // active | banned | deleted
  state: json('state'),                                     // bot FSM step + ts
  acceptedRulesAt: integer('accepted_rules_at', { mode: 'timestamp' }),
  registeredAt: integer('registered_at', { mode: 'timestamp' }).notNull().default(0),
  lastSeenAt: integer('last_seen_at', { mode: 'timestamp' }).notNull().default(0),
  referralCode: text('referral_code'),                      // unique via uq_users_referral_code (ALTER TABLE safe)
  referredById: integer('referred_by_id'),                  // logical ref -> users.id
  referralCount: integer('referral_count').notNull().default(0),
  refBalance: integer('ref_balance').notNull().default(0),          // Toman commission balance
  refEarnedTotal: integer('ref_earned_total').notNull().default(0), // lifetime Toman earned
  totalChats: integer('total_chats').notNull().default(0),
  totalMessages: integer('total_messages').notNull().default(0),
  reportsReceived: integer('reports_received').notNull().default(0),
  reportsSent: integer('reports_sent').notNull().default(0),
  banCount: integer('ban_count').notNull().default(0),
  profanityCount: integer('profanity_count').notNull().default(0),
  contactViolationCount: integer('contact_violation_count').notNull().default(0),
  firstChatCompletedAt: integer('first_chat_completed_at', { mode: 'timestamp' }),
  deletedAt: integer('deleted_at', { mode: 'timestamp' }),
  registrationRewarded: boolean('registration_rewarded').notNull().default(false),
  birthYear: integer('birth_year'),                         // Gregorian year
  birthMonth: integer('birth_month'),                       // 1-12
  birthDay: integer('birth_day'),                           // 1-31
  birthCalendar: text('birth_calendar'),                    // jalali | gregorian
  birthdayRewarded: boolean('birthday_rewarded').notNull().default(false),
  // Canonical Gregorian calendar date (YYYY-MM-DD, timezone independent) and
  // the user's original calendar representation for display.
  birthDate: text('birth_date'),
  birthDisplay: json('birth_display'),
  registrationCompletedAt: integer('registration_completed_at', { mode: 'timestamp' }),
  anonLinkCode: text('anon_link_code'),                     // unique via uq_users_anon_link_code (ALTER TABLE safe)
  lastInviteAt: integer('last_invite_at', { mode: 'timestamp' }),
  pendingFriendInvite: text('pending_friend_invite'),       // deep link (c/f/g…) opened before registration finished
  botBlocked: boolean('bot_blocked').notNull().default(false),
  reminderStage: integer('reminder_stage').notNull().default(0),
  lastReminderAt: integer('last_reminder_at', { mode: 'timestamp' }),
  anonNotify: boolean('anon_notify').notNull().default(true),
  showGiftCoins: boolean('show_gift_coins').notNull().default(false),
  linkMode: text('link_mode'),                              // null = not chosen yet | username | code (permanent)
  discoverStatus: text('discover_status'),                  // null = not told yet, never listed | on | off
  browseFilter: text('browse_filter').notNull().default('everyone'), // everyone | male | female
  filterChosen: boolean('filter_chosen').notNull().default(false),   // false = the soft default (opposite gender)
  browseCycle: integer('browse_cycle').notNull().default(1),         // one pass through all profiles
  browseCycleAt: integer('browse_cycle_at', { mode: 'timestamp' }),  // when the current pass began
  showPhoto: boolean('show_photo').notNull().default(true),          // privacy: what others may see
  showBio: boolean('show_bio').notNull().default(true),
  showLastSeen: boolean('show_last_seen').notNull().default(false),
  bioStatus: text('bio_status').notNull().default('pending'),        // pending | approved | rejected
  onlineAlertAt: integer('online_alert_at', { mode: 'timestamp' }),  // one-shot "tell me when somebody searches"
  remindersOff: boolean('reminders_off').notNull().default(false),
  mediaHidden: boolean('media_hidden').notNull().default(false),     // hidden by reports until reviewed
  adCampaignId: integer('ad_campaign_id'),                  // advertising link that brought this person
}, (t) => ({
  publicIdUq: uniqueIndex('uq_users_public_id').on(t.publicId),
  referralCodeUq: uniqueIndex('uq_users_referral_code').on(t.referralCode),
  anonLinkCodeUq: uniqueIndex('uq_users_anon_link_code').on(t.anonLinkCode),
  statusSeenIdx: index('ix_users_status_seen').on(t.status, t.lastSeenAt),
  usernameIdx: index('ix_users_username').on(sql`lower(${t.username})`),
  referredByIdx: index('ix_users_referred_by').on(t.referredById),
  registeredIdx: index('ix_users_registered_at').on(t.registeredAt),
  adCampaignIdx: index('ix_users_ad_campaign').on(t.adCampaignId),
  discoverIdx: index('ix_users_discover').on(t.discoverStatus, t.gender, t.lastSeenAt),
}));

// ------------------------------------------------------------ matchmaking ----
export const queueEntries = table('queue_entries', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull().unique(),
  ageGroup: text('age_group').notNull().default('18-60'),   // legacy: the bot is 18+ only
  gender: text('gender'),                                   // male | female
  genderFilter: text('gender_filter').notNull().default('everyone'), // everyone | male | female
  genderStrict: boolean('gender_strict').notNull().default(true),    // false = preferred first, everybody later
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  expiresAt: integer('expires_at', { mode: 'timestamp' }),
  // Row presence alone is not a safe search state. These fields make claims,
  // cancellation, expiration, and delayed matcher callbacks distinguishable.
  status: text('status').notNull().default('waiting'), // waiting | matching | matched | cancelled | expired
  searchToken: text('search_token'),
  claimToken: text('claim_token'),
  chatId: integer('chat_id'),
  notifiedAt: integer('notified_at', { mode: 'timestamp' }),
  statusMsgId: integer('status_msg_id'),                    // the one-line "searching" message
}, (t) => ({
  createdIdx: index('ix_queue_created').on(t.createdAt),
  statusExpiryIdx: index('ix_queue_status_expiry').on(t.status, t.expiresAt),
  searchTokenIdx: index('ix_queue_search_token').on(t.searchToken),
  lineIdx: index('ix_queue_line').on(t.status, t.gender, t.genderFilter, t.createdAt),
  chatIdx: index('ix_queue_chat').on(t.chatId),
}));

export const chats = table('chats', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  kind: text('kind').notNull().default('anon'),             // anon | friend
  userAId: integer('user_a_id').notNull().default(0),
  userBId: integer('user_b_id').notNull().default(0),
  status: text('status').notNull().default('active'),       // active | ended
  startedAt: integer('started_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  endedAt: integer('ended_at', { mode: 'timestamp' }),
  endedById: integer('ended_by_id'),
  endReason: text('end_reason'),
  lastMessageAt: integer('last_message_at', { mode: 'timestamp' }).notNull().default(0),
  messageCount: integer('message_count').notNull().default(0),
  cardMsgA: integer('card_msg_a'),
  cardMsgB: integer('card_msg_b'),
  liveBalMsgA: integer('live_bal_msg_a'),
  liveBalMsgB: integer('live_bal_msg_b'),
  liveBalTextA: text('live_bal_text_a'),
  liveBalTextB: text('live_bal_text_b'),
  meta: json('meta'),
}, (t) => ({
  userAStatusIdx: index('ix_chats_user_a_status').on(t.userAId, t.status),
  userBStatusIdx: index('ix_chats_user_b_status').on(t.userBId, t.status),
  statusLastIdx: index('ix_chats_status_last').on(t.status, t.lastMessageAt),
  // All chat writers canonicalize userAId < userBId. These partial unique
  // indexes are the database-level guard against two active chats for a user,
  // including a user appearing on opposite sides of two rows.
  activeUserAUq: uniqueIndex('uq_chats_active_user_a').on(t.userAId).where(sql`${t.status} = 'active'`),
  activeUserBUq: uniqueIndex('uq_chats_active_user_b').on(t.userBId).where(sql`${t.status} = 'active'`),
}));

// A separate participation ledger makes the single-active-chat rule true even
// when two rows use opposite participant columns. The partial unique index is
// the authoritative cross-side guard; chats.user_a/user_b indexes remain useful
// for lookups and for databases created before this table was introduced.
export const chatParticipants = table('chat_participants', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  chatId: integer('chat_id').notNull(),
  userId: integer('user_id').notNull(),
  status: text('status').notNull().default('active'),       // active | ended
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  endedAt: integer('ended_at', { mode: 'timestamp' }),
}, (t) => ({
  chatUserUq: uniqueIndex('uq_chat_participant_pair').on(t.chatId, t.userId),
  activeUserUq: uniqueIndex('uq_chat_participant_active_user').on(t.userId).where(sql`${t.status} = 'active'`),
  chatIdx: index('ix_chat_participants_chat').on(t.chatId, t.status),
}));

export const chatMessages = table('chat_messages', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  chatId: integer('chat_id').notNull(),
  senderId: integer('sender_id').notNull(),
  recipientId: integer('recipient_id').notNull().default(0),
  msgType: text('msg_type').notNull().default('text'),
  textContent: text('text_content'),
  mediaFileId: text('media_file_id'),
  srcMsgId: integer('src_msg_id').notNull().default(0),
  dstMsgId: integer('dst_msg_id'),
  filtered: boolean('filtered').notNull().default(false),
  filterReason: text('filter_reason'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(0),
}, (t) => ({
  chatCreatedIdx: index('ix_chat_msgs_chat_created').on(t.chatId, t.createdAt),
  senderIdx: index('ix_chat_msgs_sender').on(t.senderId, t.createdAt),
  chatSrcMsgIdx: index('ix_chat_msgs_src').on(t.chatId, t.srcMsgId),
  chatDstMsgIdx: index('ix_chat_msgs_dst').on(t.chatId, t.dstMsgId),
}));

export const blocks = table('blocks', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  blockerId: integer('blocker_id').notNull(),
  blockedId: integer('blocked_id').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  pairUq: uniqueIndex('uq_blocks_pair').on(t.blockerId, t.blockedId),
  blockedIdx: index('ix_blocks_blocked').on(t.blockedId),
}));

export const recentPairs = table('recent_pairs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userAId: integer('user_a_id').notNull(),
  userBId: integer('user_b_id').notNull(),
  endedAt: integer('ended_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  pairUq: uniqueIndex('uq_recent_pair').on(t.userAId, t.userBId),
  endedIdx: index('ix_recent_ended').on(t.endedAt),
}));

// --------------------------------------------------- friends & profile ----
export const friends = table('friends', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  friendId: integer('friend_id').notNull(),
  sourceChatId: integer('source_chat_id'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  pairUq: uniqueIndex('uq_friends_pair').on(t.userId, t.friendId),
  friendIdx: index('ix_friends_friend').on(t.friendId),
}));

// One row per direction; asking again reuses it.
export const friendRequests = table('friend_requests', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  requesterId: integer('requester_id').notNull(),
  targetId: integer('target_id').notNull(),
  chatId: integer('chat_id'),
  status: text('status').notNull().default('pending'),      // pending | accepted | declined
  requestedAt: integer('requested_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  pairUq: uniqueIndex('uq_friend_requests_pair').on(t.requesterId, t.targetId),
}));

export const friendshipInvites = table('friendship_invites', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ownerId: integer('owner_id').notNull().unique(),
  code: text('code').notNull().unique(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

export const profileLikes = table('profile_likes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  likerId: integer('liker_id').notNull(),
  likedId: integer('liked_id').notNull(),
  chatId: integer('chat_id'),
  notified: boolean('notified').notNull().default(false),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  pairUq: uniqueIndex('uq_profile_likes_pair').on(t.likerId, t.likedId),
  likedIdx: index('ix_profile_likes_liked').on(t.likedId),
}));

// Up to five photos, videos or GIFs per profile. One row per file, so albums
// (separate, concurrent updates) can never overwrite each other.
export const profileMedia = table('profile_media', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  kind: text('kind').notNull(),                             // photo | video | animation
  fileId: text('file_id').notNull(),
  fileUniqueId: text('file_unique_id').notNull(),
  // Anything other than `approved` is unreviewed, never "fine".
  reviewStatus: text('review_status').notNull().default('pending'), // pending | approved | rejected
  reviewedAt: integer('reviewed_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  userFileUq: uniqueIndex('uq_profile_media_file').on(t.userId, t.fileUniqueId),
  reviewIdx: index('ix_profile_media_review').on(t.reviewStatus, t.createdAt),
}));

// What a member already answered while browsing profiles.
export const profileViews = table('profile_views', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  viewerId: integer('viewer_id').notNull(),
  targetId: integer('target_id').notNull(),
  action: text('action').notNull(),                         // seen | skip | like | message | report
  hiddenUntil: integer('hidden_until', { mode: 'timestamp' }).notNull(),
  cycle: integer('cycle').notNull().default(0),             // the viewer's pass in which it was last shown
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  pairUq: uniqueIndex('uq_profile_views_pair').on(t.viewerId, t.targetId),
}));

// ------------------------------------------------------- daily question ----
export const dailyAnswers = table('daily_answers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  day: text('day').notNull(),                               // YYYY-MM-DD (Tehran)
  questionId: integer('question_id').notNull(),
  userId: integer('user_id').notNull(),
  body: text('body').notNull(),
  reports: integer('reports').notNull().default(0),
  hidden: boolean('hidden').notNull().default(false),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  dayUserUq: uniqueIndex('uq_daily_answers_day_user').on(t.day, t.userId),
}));

// -------------------------------------------------- reports / moderation ---
export const reports = table('reports', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  reporterId: integer('reporter_id').notNull(),
  reportedId: integer('reported_id').notNull(),
  chatId: integer('chat_id'),
  anonMessageId: integer('anon_message_id'),
  reason: text('reason').notNull(),
  evidence: json('evidence'),                               // selected message IDs / snapshot
  trusted: boolean('trusted').notNull().default(false),
  status: text('status').notNull().default('pending'),      // pending | dismissed | false_report | warned | banned
  moderatorId: integer('moderator_id'),
  moderatorNote: text('moderator_note'),
  resolvedAt: integer('resolved_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  statusCreatedIdx: index('ix_reports_status_created').on(t.status, t.createdAt),
  reportedIdx: index('ix_reports_reported').on(t.reportedId, t.createdAt),
  reporterIdx: index('ix_reports_reporter').on(t.reporterId, t.createdAt),
}));

export const bans = table('bans', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  reason: text('reason').notNull(),
  createdById: integer('created_by_id'),
  expiresAt: integer('expires_at', { mode: 'timestamp' }),  // null = permanent
  active: boolean('active').notNull().default(true),
  revokedAt: integer('revoked_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  userActiveIdx: index('ix_bans_user_active').on(t.userId, t.active),
  expiresIdx: index('ix_bans_expires').on(t.active, t.expiresAt),
}));

export const appeals = table('appeals', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  banId: integer('ban_id'),
  message: text('message').notNull(),
  status: text('status').notNull().default('pending'),      // pending | approved | rejected
  reviewerId: integer('reviewer_id'),
  note: text('note'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  resolvedAt: integer('resolved_at', { mode: 'timestamp' }),
}, (t) => ({
  statusIdx: index('ix_appeals_status').on(t.status, t.createdAt),
}));

export const violationLogs = table('violation_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  chatId: integer('chat_id'),
  kind: text('kind').notNull(),                             // profanity | url | phone | email | handle | instagram
  matched: text('matched'),
  snippet: text('snippet'),
  action: text('action').notNull().default('block_and_warn'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  userIdx: index('ix_violations_user').on(t.userId, t.createdAt),
}));

export const dictionaryWords = table('dictionary_words', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  word: text('word').notNull().unique(),
  severity: text('severity').notNull().default('medium'),   // low | medium | high
  action: text('action').notNull().default('block_and_warn'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

export const allowlistPhrases = table('allowlist_phrases', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  phrase: text('phrase').notNull().unique(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

// -------------------------------------------------- economy & commerce -----
export const coinTransactions = table('coin_transactions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  amount: integer('amount').notNull(),                      // + credit, - debit
  balanceAfter: integer('balance_after').notNull(),
  txType: text('tx_type').notNull(),
  reference: text('reference').unique(),                    // idempotency key
  note: text('note'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  userCreatedIdx: index('ix_coin_tx_user_created').on(t.userId, t.createdAt),
}));

export const invoiceOrders = table('invoice_orders', {
  id: text('id').primaryKey(),
  payerId: integer('payer_id').notNull(),
  recipientId: integer('recipient_id').notNull(),
  packageId: text('package_id'),
  coins: integer('coins').notNull(),
  amount: integer('amount').notNull(),                      // Telegram Stars (XTR)
  currency: text('currency').notNull().default('XTR'),
  status: text('status').notNull().default('pending'), // pending | paid | refunded | failed
  chargeId: text('charge_id'),
  expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
  paidAt: integer('paid_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  amountCheck: check('ck_order_positive_amount', sql`${t.amount} > 0`),
  coinsCheck: check('ck_order_positive_coins', sql`${t.coins} > 0`),
  payerIdx: index('ix_orders_payer').on(t.payerId, t.createdAt),
  chargeIdx: uniqueIndex('uq_orders_charge').on(t.chargeId),
}));

export const payments = table('payments', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),                     // payer/buyer user id
  recipientId: integer('recipient_id').notNull(),
  packageId: text('package_id'),
  coins: integer('coins').notNull(),
  amount: integer('amount').notNull(),                      // Stars (XTR)
  currency: text('currency').notNull().default('XTR'),
  status: text('status').notNull().default('succeeded'),    // succeeded | refunded | failed
  orderId: text('order_id'),
  chargeId: text('charge_id').notNull().unique(),
  invoicePayload: text('invoice_payload').notNull(),
  // Being paid and being delivered are two different facts.
  deliveryStatus: text('delivery_status').notNull().default('pending'), // pending | delivered | failed
  deliveredAt: integer('delivered_at', { mode: 'timestamp' }),
  refundedAt: integer('refunded_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  userIdx: index('ix_payments_user').on(t.userId, t.createdAt),
  statusIdx: index('ix_payments_status').on(t.status, t.createdAt),
  orderIdx: index('ix_payments_order').on(t.orderId),
}));

export const storePackages = table('store_packages', {
  id: text('id').primaryKey(),
  labelFa: text('label_fa').notNull(),
  labelEn: text('label_en').notNull(),
  labelRu: text('label_ru').notNull(),
  coins: integer('coins').notNull(),
  starsPrice: integer('stars_price').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  active: boolean('active').notNull().default(true),
});

export const memberProfiles = table('member_profiles', {
  userId: integer('user_id').primaryKey(),
  theme: text('theme').notNull().default('default'),
  nameEmoji: text('name_emoji').notNull().default(''),
  vipUntil: integer('vip_until', { mode: 'timestamp' }),
  messagePassUntil: integer('message_pass_until', { mode: 'timestamp' }),
  appliedGrants: text('applied_grants'),                    // the latest grants applied, so none is applied twice
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

export const memberGrants = table('member_grants', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  sku: text('sku').notNull(),
  purchaseId: text('purchase_id').notNull().unique(),
  expiresAt: integer('expires_at', { mode: 'timestamp' }),  // null = permanent
  days: integer('days'),                                    // days added; 0 = taken away; null = not a period
  appliedAt: integer('applied_at', { mode: 'timestamp' }),  // null = recorded but not in member_profiles yet
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  userSkuIdx: index('ix_grants_user_sku').on(t.userId, t.sku),
}));

export const shopQuotes = table('shop_quotes', {
  id: text('id').primaryKey(),
  payerId: integer('payer_id').notNull(),
  recipientId: integer('recipient_id').notNull(),
  chatId: integer('chat_id'),
  sku: text('sku').notNull(),
  basePrice: integer('base_price').notNull(),
  finalPrice: integer('final_price').notNull(),
  promoCode: text('promo_code'),
  status: text('status').notNull().default('quoted'),       // quoted | paid | refunded | expired
  deliveredAt: integer('delivered_at', { mode: 'timestamp' }), // paid without it = the worker is gone; finishQuotes() goes on
  expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  payerIdx: index('ix_quotes_payer').on(t.payerId, t.createdAt),
  statusIdx: index('ix_quotes_status').on(t.status, t.deliveredAt),
}));

export const promoCodes = table('promo_codes', {
  code: text('code').primaryKey(),
  kind: text('kind').notNull().default('discount_pct'),     // discount_pct | bonus_coins
  value: integer('value').notNull(),
  maxUses: integer('max_uses').notNull().default(100),
  usedCount: integer('used_count').notNull().default(0),
  skuFilter: text('sku_filter'),
  expiresAt: integer('expires_at', { mode: 'timestamp' }),
  active: boolean('active').notNull().default(true),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

export const promoUses = table('promo_uses', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  code: text('code').notNull(),
  userId: integer('user_id').notNull(),
  quoteId: text('quote_id'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  codeUserUq: uniqueIndex('uq_promo_code_user').on(t.code, t.userId),
}));

export const giftEvents = table('gift_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  senderId: integer('sender_id').notNull(),
  recipientId: integer('recipient_id').notNull(),
  chatId: integer('chat_id'),
  kind: text('kind').notNull(),                             // visual | coins | benefit
  sku: text('sku').notNull(),
  coins: integer('coins').notNull().default(0),
  paidAmount: integer('paid_amount').notNull().default(0),
  status: text('status').notNull().default('pending'),      // pending | delivered | refunded
  idempotencyKey: text('idempotency_key').notNull().unique(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  recipientIdx: index('ix_gifts_recipient').on(t.recipientId, t.status),
  senderIdx: index('ix_gifts_sender').on(t.senderId, t.createdAt),
}));

// -------------------------------------------------- referrals & wallet -----
export const referrals = table('referrals', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  referrerId: integer('referrer_id').notNull(),
  referredId: integer('referred_id').notNull().unique(),
  source: text('source').notNull().default('direct'),       // direct | friend_link
  rewarded: boolean('rewarded').notNull().default(false),
  rewardedAt: integer('rewarded_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  referrerIdx: index('ix_referrals_referrer').on(t.referrerId, t.rewarded),
}));

export const refWalletTxns = table('ref_wallet_txns', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  amountToman: integer('amount_toman').notNull(),           // + commission, - convert/withdraw/reversal
  balanceAfter: integer('balance_after').notNull(),
  txType: text('tx_type').notNull(),                        // commission | reversal | convert | withdraw | withdraw_refund
  reference: text('reference').unique(),
  paymentId: integer('payment_id'),
  note: text('note'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  userIdx: index('ix_ref_txns_user').on(t.userId, t.createdAt),
}));

export const withdrawalRequests = table('withdrawal_requests', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  amountToman: integer('amount_toman').notNull(),
  destType: text('dest_type').notNull(),                    // card | iban
  destMasked: text('dest_masked').notNull(),
  destFull: text('dest_full').notNull(),                    // masked in list endpoints; full revealed on audited admin request
  status: text('status').notNull().default('pending'),      // preparing | pending | paid | rejected
  trackingCode: text('tracking_code'),
  adminNote: text('admin_note'),
  handledById: integer('handled_by_id'),
  handledAt: integer('handled_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  statusIdx: index('ix_withdrawals_status').on(t.status, t.createdAt),
  userIdx: index('ix_withdrawals_user').on(t.userId, t.createdAt),
}));

export const dailyClaims = table('daily_claims', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  day: text('day').notNull(),                               // YYYY-MM-DD (Tehran)
  streak: integer('streak').notNull().default(1),
  reward: integer('reward').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  userDayUq: uniqueIndex('uq_daily_user_day').on(t.userId, t.day),
}));

// ------------------------------------------------ anonymous messages -------
export const anonThreads = table('anon_threads', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ownerId: integer('owner_id').notNull(),
  senderId: integer('sender_id').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  pairUq: uniqueIndex('uq_anon_thread_pair').on(t.ownerId, t.senderId),
}));

export const anonMessages = table('anon_messages', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  threadId: integer('thread_id').notNull(),
  ownerId: integer('owner_id').notNull(),
  senderId: integer('sender_id').notNull(),
  direction: text('direction').notNull().default('to_owner'), // to_owner | reply
  kind: text('kind').notNull().default('anon'),             // anon | profile | profile_reply | friend
  msgType: text('msg_type').notNull().default('text'),
  textContent: text('text_content'),
  mediaFileId: text('media_file_id'),
  payload: json('payload'),                                 // location or contact, which have no file
  ownerMsgId: integer('owner_msg_id'),
  senderMsgId: integer('sender_msg_id'),                    // the sender's own message, for "seen" replies
  replyToId: integer('reply_to_id'),
  seenAt: integer('seen_at', { mode: 'timestamp' }),        // opened with the button (anonymous messages only)
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  ownerIdx: index('ix_anon_msgs_owner').on(t.ownerId, t.createdAt),
  senderIdx: index('ix_anon_msgs_sender').on(t.senderId, t.createdAt),
  threadIdx: index('ix_anon_msgs_thread').on(t.threadId, t.createdAt),
}));

// ---------------------------------------------------- advertising links ----
export const adCampaigns = table('ad_campaigns', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  code: text('code').notNull().unique(),                    // lower-case start parameter
  note: text('note'),
  costToman: integer('cost_toman').notNull().default(0),
  giftCoins: integer('gift_coins').notNull().default(0),
  active: boolean('active').notNull().default(true),
  createdById: integer('created_by_id').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

// One row per person and campaign.
export const adClicks = table('ad_clicks', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  campaignId: integer('campaign_id').notNull(),
  userId: integer('user_id').notNull(),
  opens: integer('opens').notNull().default(1),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  lastAt: integer('last_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  campaignUserUq: uniqueIndex('uq_ad_clicks_campaign_user').on(t.campaignId, t.userId),
}));

// -------------------------------------------------- games & reconnect ------
export const reconnectRequests = table('reconnect_requests', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  chatId: integer('chat_id').notNull().unique(),
  requesterId: integer('requester_id').notNull(),
  targetId: integer('target_id').notNull(),
  status: text('status').notNull().default('pending'),      // pending | accepted | declined | expired
  costCoins: integer('cost_coins').notNull().default(0),
  expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  targetIdx: index('ix_reconnect_target').on(t.targetId, t.status),
}));

export const socialGames = table('social_games', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  chatId: integer('chat_id').notNull(),
  kind: text('kind').notNull(),                             // ttt | coop | compat | wyr | icebreaker | truthdare | guess
  status: text('status').notNull().default('invited'),      // invited | active | finished | declined | cancelled
  initiatorId: integer('initiator_id').notNull(),
  opponentId: integer('opponent_id').notNull(),
  turnUserId: integer('turn_user_id'),
  version: integer('version').notNull().default(0),
  state: json('state'),
  result: text('result'),
  msgA: integer('msg_a'),
  msgB: integer('msg_b'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  chatStatusIdx: index('ix_games_chat_status').on(t.chatId, t.status),
}));

export const gameInvites = table('game_invites', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  token: text('token').notNull().unique(),                  // g<16 hex>
  creatorId: integer('creator_id').notNull(),
  targetId: integer('target_id'),
  gameKind: text('game_kind').notNull(),
  status: text('status').notNull().default('open'),         // open | accepted | declined | expired
  chatId: integer('chat_id'),
  expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  creatorIdx: index('ix_game_invites_creator').on(t.creatorId, t.status),
  expiresIdx: index('ix_game_invites_expires').on(t.status, t.expiresAt),
}));

// -------------------------------------------------- settings & admin -------
export const appSettings = table('app_settings', {
  key: text('key').primaryKey(),
  value: json('value').notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

export const mediaTypes = table('media_types', {
  key: text('key').primaryKey(),
  enabled: boolean('enabled').notNull().default(true),
  maxBytes: integer('max_bytes').notNull().default(20 * 1024 * 1024),
});

export const botAdmins = table('bot_admins', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  tgId: integer('tg_id').notNull().unique(),
  role: text('role').notNull().default('moderator'),        // owner | senior_admin | moderator | support
  permissions: json('permissions'),                         // null = whatever the role allows; else this admin's own list
  note: text('note'),
  active: boolean('active').notNull().default(true),
  addedById: integer('added_by_id'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

export const rolePermissions = table('role_permissions', {
  role: text('role').primaryKey(),
  permissions: json('permissions').notNull(),
});

export const auditLogs = table('audit_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  actorTgId: integer('actor_tg_id'),
  actorRole: text('actor_role'),
  action: text('action').notNull(),
  targetType: text('target_type'),
  targetId: text('target_id'),
  detail: json('detail'),
  before: json('before'),
  after: json('after'),
  result: text('result').notNull().default('ok'),           // started | ok | failed | denied
  correlationId: text('correlation_id'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  createdIdx: index('ix_audit_created').on(t.createdAt),
  actionIdx: index('ix_audit_action').on(t.action, t.createdAt),
  targetIdx: index('ix_audit_target').on(t.targetType, t.targetId),
}));

export const securityEvents = table('security_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  kind: text('kind').notNull(),
  severity: text('severity').notNull().default('info'),     // info | warn | error
  actorTgId: integer('actor_tg_id'),
  detail: json('detail'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  createdIdx: index('ix_sec_events_created').on(t.createdAt),
}));

export const adminNotifications = table('admin_notifications', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  read: boolean('read').notNull().default(false),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  readCreatedIdx: index('ix_admin_notif_read').on(t.read, t.createdAt),
}));

export const adminNotes = table('admin_notes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  authorTgId: integer('author_tg_id').notNull(),
  body: text('body').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  userIdx: index('ix_admin_notes_user').on(t.userId, t.createdAt),
}));

export const adminTags = table('admin_tags', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  tag: text('tag').notNull(),
  authorTgId: integer('author_tg_id'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  userTagUq: uniqueIndex('uq_admin_user_tag').on(t.userId, t.tag),
}));

export const userPins = table('user_pins', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  adminTgId: integer('admin_tg_id').notNull(),
  userId: integer('user_id').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  adminUserUq: uniqueIndex('uq_user_pin').on(t.adminTgId, t.userId),
}));

// -------------------------------------------------- broadcasts & support ---
export const broadcastCampaigns = table('broadcast_campaigns', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  createdByTgId: integer('created_by_tg_id').notNull(),
  audience: text('audience').notNull().default('all'),      // all | vip | non_vip | new_24h | new_7d | new_30d
  kind: text('kind').notNull().default('text'),             // text | photo | video | animation | voice | audio | document | forward
  textContent: text('text_content'),
  mediaFileId: text('media_file_id'),
  sourceChatId: integer('source_chat_id'),
  sourceMessageId: integer('source_message_id'),
  withAttribution: boolean('with_attribution').notNull().default(false),
  status: text('status').notNull().default('queued'),       // scheduled | queued | running | completed | cancelled | failed
  scheduledAt: integer('scheduled_at', { mode: 'timestamp' }),
  cursorUserId: integer('cursor_user_id').notNull().default(0),
  totalTarget: integer('total_target').notNull().default(0),
  sentCount: integer('sent_count').notNull().default(0),
  failedCount: integer('failed_count').notNull().default(0),
  blockedCount: integer('blocked_count').notNull().default(0),
  startedAt: integer('started_at', { mode: 'timestamp' }),
  finishedAt: integer('finished_at', { mode: 'timestamp' }),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  lastError: text('last_error'),
  cancelledByTgId: integer('cancelled_by_tg_id'),
  cancelledAt: integer('cancelled_at', { mode: 'timestamp' }),
  ambiguousCount: integer('ambiguous_count').notNull().default(0),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  statusIdx: index('ix_broadcast_status').on(t.status, t.scheduledAt),
  updatedIdx: index('ix_broadcast_updated').on(t.status, t.updatedAt),
}));

export const supportTickets = table('support_tickets', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  kind: text('kind').notNull().default('general'),          // general | payment
  subject: text('subject').notNull(),
  status: text('status').notNull().default('open'),         // open | answered | closed
  // Non-null only while a ticket is open. SQLite unique indexes allow many
  // NULLs, giving a database-level guard against duplicate open requests.
  openKey: text('open_key'),
  resolution: text('resolution'),
  resolvedById: integer('resolved_by_id'),
  resolvedAt: integer('resolved_at', { mode: 'timestamp' }),
  lastMessageAt: integer('last_message_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  statusIdx: index('ix_tickets_status').on(t.status, t.updatedAt),
  userIdx: index('ix_tickets_user').on(t.userId),
  openKeyUq: uniqueIndex('uq_tickets_open_key').on(t.openKey),
}));

export const supportMessages = table('support_messages', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ticketId: integer('ticket_id').notNull(),
  senderRole: text('sender_role').notNull(),                // user | admin
  senderTgId: integer('sender_tg_id'),
  body: text('body').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  ticketIdx: index('ix_ticket_msgs_ticket').on(t.ticketId, t.createdAt),
}));

// ---------------------------------------------- backups & durable outbox ---
export const backupRecords = table('backup_records', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  kind: text('kind').notNull().default('logical_json'),
  status: text('status').notNull().default('completed'),    // running | completed | failed
  formatVersion: text('format_version').notNull().default('1'),
  schemaVersion: text('schema_version').notNull().default('4.0.0'),
  encrypted: boolean('encrypted').notNull().default(true),
  checksumAlgorithm: text('checksum_algorithm').notNull().default('SHA-256'),
  keyReference: text('key_reference'),
  parts: integer('parts').notNull().default(1),
  bytes: integer('bytes').notNull().default(0),
  sha256: text('sha256'),
  fileIds: json('file_ids'),
  triggeredBy: text('triggered_by').notNull().default('schedule'),
  note: text('note'),
  error: text('error'),
  // Each file has a key of its own, stored only here and wrapped by the master
  // key. Emptying it is how a backup expires: the file stays but is unreadable.
  wrappedKey: text('wrapped_key'),
  expiresAt: integer('expires_at', { mode: 'timestamp' }),
  keyDestroyedAt: integer('key_destroyed_at', { mode: 'timestamp' }),
  startedAt: integer('started_at', { mode: 'timestamp' }),
  finishedAt: integer('finished_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  createdIdx: index('ix_backups_created').on(t.createdAt),
}));

export const outboundMessages = table('outbound_messages', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  chatId: integer('chat_id').notNull(),
  method: text('method').notNull().default('sendMessage'),
  params: json('params').notNull(),
  priority: integer('priority').notNull().default(5),       // 1 = high, 5 = normal, 9 = bulk
  attempts: integer('attempts').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(5),
  nextAttemptAt: integer('next_attempt_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  status: text('status').notNull().default('pending'),      // pending | processing | retryable | ambiguous | sent | failed | dead_letter
  leaseUntil: integer('lease_until', { mode: 'timestamp' }),
  apiAttempted: boolean('api_attempted').notNull().default(false),
  ambiguous: boolean('ambiguous').notNull().default(false), // response may have reached Telegram
  lastError: text('last_error'),
  failureKind: text('failure_kind'),                        // temporary | rate_limit | permanent | ambiguous
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  deadAt: integer('dead_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  dueIdx: index('ix_outbox_due').on(t.status, t.nextAttemptAt, t.priority),
  leaseIdx: index('ix_outbox_lease').on(t.status, t.leaseUntil),
}));

// ---------------------------------------------------------- operational ----
export const analyticsEvents = table('analytics_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  event: text('event').notNull(),
  occurredAt: integer('occurred_at', { mode: 'timestamp' }).notNull(),
  day: text('day').notNull(),                              // UTC YYYY-MM-DD
  userId: integer('user_id'),                              // internal ID only; no profile/content
  value: integer('value'),                                 // optional numeric metric (seconds, Stars, coins)
  metadata: json('metadata'),
  dedupeKey: text('dedupe_key').unique(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  eventDayIdx: index('ix_analytics_event_day').on(t.event, t.day),
  dayIdx: index('ix_analytics_day').on(t.day),
  userIdx: index('ix_analytics_user').on(t.userId, t.occurredAt),
}));

export const taskRuns = table('task_runs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  taskName: text('task_name').notNull(),
  status: text('status').notNull().default('running'),      // running | succeeded | failed
  startedAt: integer('started_at', { mode: 'timestamp' }).notNull(),
  finishedAt: integer('finished_at', { mode: 'timestamp' }),
  durationMs: integer('duration_ms'),
  attempts: integer('attempts').notNull().default(1),
  leaseUntil: integer('lease_until', { mode: 'timestamp' }),
  error: text('error'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  taskStartedIdx: index('ix_task_runs_task_started').on(t.taskName, t.startedAt),
  statusIdx: index('ix_task_runs_status').on(t.status, t.startedAt),
}));

export const refunds = table('refunds', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  paymentId: integer('payment_id').notNull().unique(),
  chargeId: text('charge_id').notNull().unique(),
  adminTgId: integer('admin_tg_id').notNull(),
  reason: text('reason').notNull(),
  status: text('status').notNull().default('requested'),    // requested | approved | processing | completed | failed
  attempts: integer('attempts').notNull().default(0),
  requestedAt: integer('requested_at', { mode: 'timestamp' }).notNull(),
  approvedAt: integer('approved_at', { mode: 'timestamp' }),
  processingAt: integer('processing_at', { mode: 'timestamp' }),
  completedAt: integer('completed_at', { mode: 'timestamp' }),
  failedAt: integer('failed_at', { mode: 'timestamp' }),
  lastError: text('last_error'),
  ambiguous: boolean('ambiguous').notNull().default(false),
  leaseUntil: integer('lease_until', { mode: 'timestamp' }),
  apiAttempted: boolean('api_attempted').notNull().default(false),
  attemptToken: text('attempt_token'),
  telegramResult: json('telegram_result'),
  coinAdjustmentStatus: text('coin_adjustment_status').notNull().default('pending'), // pending | completed | manual_review
  commissionAdjustmentStatus: text('commission_adjustment_status').notNull().default('pending'), // pending | completed | not_applicable | manual_review
  idempotencyKey: text('idempotency_key').notNull().unique(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  statusIdx: index('ix_refunds_status').on(t.status, t.createdAt),
  adminIdx: index('ix_refunds_admin').on(t.adminTgId, t.createdAt),
}));

export const paymentAdjustments = table('payment_adjustments', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  paymentId: integer('payment_id').notNull(),
  kind: text('kind').notNull(),                            // paid_coins_reversal
  amount: integer('amount').notNull(),
  status: text('status').notNull().default('pending'),      // pending | completed | manual_review
  reference: text('reference').notNull().unique(),
  note: text('note'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

export const broadcastRecipients = table('broadcast_recipients', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  campaignId: integer('campaign_id').notNull(),
  userId: integer('user_id').notNull(),
  status: text('status').notNull().default('pending'),      // pending | processing | sent | failed | blocked | cancelled
  attempts: integer('attempts').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(5),
  nextAttemptAt: integer('next_attempt_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  leaseUntil: integer('lease_until', { mode: 'timestamp' }),
  apiAttempted: boolean('api_attempted').notNull().default(false),
  ambiguous: boolean('ambiguous').notNull().default(false),
  lastError: text('last_error'),
  sentAt: integer('sent_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  pairUq: uniqueIndex('uq_broadcast_recipient').on(t.campaignId, t.userId),
  campaignStatusIdx: index('ix_broadcast_recipient_status').on(t.campaignId, t.status),
  leaseIdx: index('ix_broadcast_recipient_lease').on(t.status, t.leaseUntil),
}));

// One row per member and UTC day they used the bot: the basis of exact D1/D7/D30.
export const activityDays = table('activity_days', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  day: text('day').notNull(),
}, (t) => ({
  userDayUq: uniqueIndex('uq_activity_user_day').on(t.userId, t.day),
  dayIdx: index('ix_activity_day').on(t.day),
}));

// "An administrator changed your account" messages: one per operation.
export const memberNotices = table('member_notices', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  opKey: text('op_key').notNull().unique(),
  userId: integer('user_id').notNull(),
  kind: text('kind').notNull(),
  status: text('status').notNull().default('pending'),      // pending | sent | queued | blocked | failed
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  userIdx: index('ix_member_notices_user').on(t.userId, t.createdAt),
  statusIdx: index('ix_member_notices_status').on(t.status, t.createdAt),
}));

// Payments that did not go the normal way. Reason codes only: no charge id, no text.
export const paymentIssues = table('payment_issues', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  kind: text('kind').notNull(),                             // refused | failed | duplicate | verification | delivery | ambiguous
  code: text('code').notNull(),
  orderId: text('order_id'),
  userId: integer('user_id'),
  amount: integer('amount'),
  dedupeKey: text('dedupe_key').unique(),
  resolvedAt: integer('resolved_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  kindIdx: index('ix_payment_issues_kind').on(t.kind, t.createdAt),
}));

// Current abuse score of a member. History is in security_events.
export const abuseStates = table('abuse_states', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull().unique(),
  score: integer('score').notNull().default(0),
  level: integer('level').notNull().default(0),             // 0 none | 1 warned | 2 slowed | 3 paused | 4 needs an admin
  restrictedUntil: integer('restricted_until', { mode: 'timestamp' }),
  lastRule: text('last_rule'),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  levelIdx: index('ix_abuse_level').on(t.level, t.updatedAt),
}));

export const wyrAnswers = table('wyr_answers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  questionId: integer('question_id').notNull(),
  choice: text('choice').notNull(),                         // a | b
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  userQuestionUq: uniqueIndex('uq_wyr_user_question').on(t.userId, t.questionId),
  questionIdx: index('ix_wyr_question').on(t.questionId, t.choice),
}));

// Money spent on advertising, typed in by an administrator.
export const adSpend = table('ad_spend', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  campaignId: integer('campaign_id').notNull(),
  day: text('day').notNull(),
  amountToman: integer('amount_toman').notNull(),
  note: text('note'),
  opKey: text('op_key').notNull().unique(),
  createdByTgId: integer('created_by_tg_id'),
  voidedAt: integer('voided_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (t) => ({
  amountCheck: check('ck_ad_spend_positive', sql`${t.amountToman} > 0`),
  campaignIdx: index('ix_ad_spend_campaign').on(t.campaignId, t.day),
}));

// Permanent deletions. Holds no personal data; the internal number stays so a
// restored backup can be cleaned of the same person.
export const deletionRecords = table('deletion_records', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull().unique(),
  status: text('status').notNull().default('running'),      // running | completed | failed
  step: text('step'),
  counts: json('counts'),
  lastError: text('last_error'),
  requestedByTgId: integer('requested_by_tg_id').notNull(),
  backupsClearAt: integer('backups_clear_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  completedAt: integer('completed_at', { mode: 'timestamp' }),
}, (t) => ({
  statusIdx: index('ix_deletions_status').on(t.status, t.createdAt),
}));

// Restore workflow. Every step is a state of its own.
export const restoreRuns = table('restore_runs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  backupId: integer('backup_id'),
  status: text('status').notNull(),                         // validating | validated | approved | running | completed | rolled_back | failed | cancelled
  sha256: text('sha256'),
  report: json('report'),
  lastError: text('last_error'),
  requestedByTgId: integer('requested_by_tg_id').notNull(),
  approvedByTgId: integer('approved_by_tg_id'),
  rollbackBackupId: integer('rollback_backup_id'),
  activeSlot: integer('active_slot').unique(),              // 1 while unfinished, null afterwards: only one at a time
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  finishedAt: integer('finished_at', { mode: 'timestamp' }),
}, (t) => ({
  createdIdx: index('ix_restore_created').on(t.createdAt),
}));
