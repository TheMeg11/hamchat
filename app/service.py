"""Core business logic: settings, economy, matching, moderation, reports."""
from __future__ import annotations

import copy
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from sqlalchemy import delete, func, select, update, or_
from sqlalchemy.exc import IntegrityError

from . import db
from . import fee_policy
from .db import (AdminNotification, AllowlistPhrase, Appeal, AppSetting, AuditLog,
                 Ban, Block, Chat, ChatMessage, CoinTransaction,
                 DailyClaim, DictionaryWord, MediaType, Payment, ProcessedUpdate,
                 QueueEntry, RecentPair, Referral, Report, RolePermission, StorePackage,
                 SupportMessage, SupportTicket, User, ViolationLog, utcnow)

DEFAULT_SETTINGS: dict[str, Any] = {
    "economy": {"initialReward": 20, "messageCost": 1, "dailyBonus": 5,
                "genderFilterMatchCost": 5, "referralRewardPerParty": 50,
                "nameChangeCost": 10, "ageChangeCost": 10, "birthdayReward": 10,
                "accountLinkReward": 50,
                # v2.10: lifetime referral commission on real-money purchases
                "referralCommissionPercent": 20, "referralMinWithdrawToman": 100000,
                "updatedBy": "system", "updatedAt": None},
    # v2.4: friend-list feature + signup-rescue cadence + panel alerting
    "growth": {"rescueEnabled": True, "rescueMaxPerDay": 200,
               "reminderHours": [6, 24, 72], "maxFriends": 50,
               "updatedBy": "system", "updatedAt": None},
    # v2.4: age-group separation between 13-17 and 18-60 is REMOVED by product
    # decision (chats are fully moderated) — the matching engine no longer
    # filters on age_group; the column stays for analytics only.
    "matching": {"enabled": True, "maxQueueSize": 1000, "searchTimeoutSec": 300,
                 "idleTimeoutSec": 900, "repeatMatchCooldownMin": 30,
                 "genderFilterEnabled": True, "ageGroupSeparation": False},
    "moderation": {"blockUrls": True, "blockTelegramHandles": True, "blockPhoneNumbers": True,
                   "blockInstagramIds": True, "autoBanReportThreshold": 3,
                   "autoBanWindowHours": 24, "autoBanDurationHours": 24,
                   "profanityEscalationHours": [24, 168, 720, 0],  # 0 = permanent
                   # v2.14 anti-fake reports (see create_report / report_flow)
                   "reportMinChatSeconds": 20,      # no report in the first seconds of a chat
                   "reportMinPartnerMessages": 1,   # the partner must have written something
                   "reportDailyLimit": 5,           # reports per reporter per 24 h
                   "reportFalseLimit": 2,           # false reports (30 days) before suspension
                   "reportSuspendDays": 7,          # reporting suspension after that
                   "autoBanMinReporterAgeHours": 24,  # reporter account age to count for auto-ban
                   "autoBanMinReporterChats": 3},     # reporter chat history to count for auto-ban
    "app": {"maintenanceMode": False, "maintenanceMessage": "سیستم در حال به‌روزرسانی است.",
            "allowNewRegistrations": True, "enableReferralSystem": True,
            "enableDailyRewards": True, "enableGenderFilter": True,
            "enableSupportTickets": True, "defaultLanguage": "fa",
            "maxMessageLength": 4000, "supportBotHandle": "@kanarchatbot",
            "paymentsTelegramEnabled": True, "paymentsBaleEnabled": False},
    "history_backup": {},
    "privacy": {"chatRetentionDays": 30, "accountDeletionGraceHours": 0,
                "deleteChatsOnAccountDeletion": True,
                "privacyPolicyFa": "", "rulesFa": "", "autoPurgeSchedule": "hourly",
                "backupRetentionDisclosureFa": "آرشیوهای پشتیبان رمزنگاری‌شده ممکن است متن گفتگوهای قدیمی‌تر از ۳۰ روز را در نسخه‌های قبلی خود حفظ کنند."},
    "backup": {"autoBackupEnabled": True, "scheduleTimeTehran": "03:00",
               "retentionDays": 90, "encryptionEnabled": True, "lastRunDate": ""},
    # v2.2: coin-store conversion rates (changeable via settings/economy);
    # v2.4.4: default rate 200 Toman = 1 coin (live value changed 2026-11-17)
    "store": {"tomanPerCoin": 200,        # 200 Toman = 1 coin
              "coinsPerStar": 20,         # 1 Telegram Star = 20 coins
              "customMinCoins": 10, "customMaxCoins": 5000,
              "updatedBy": "system", "updatedAt": None},
    "platforms": {
        "telegram": {"pollingFallback": True, "dropPendingOnRestart": False,
                     "webhookMaxConnections": 60, "retryAttempts": 4},
        "bale": {"pollingFallback": True, "dropPendingOnRestart": False,
                 "webhookMaxConnections": 40, "retryAttempts": 4}},
}

ROLE_DEFAULT_PERMISSIONS = {
    "owner": ["*"],
    "senior_admin": ["dashboard.view", "users.view", "users.edit", "users.ban", "users.coins",
                     "chats.view_reported", "reports.view", "reports.resolve", "moderation.manage",
                     "bans.manage", "economy.view", "store.manage", "payments.view", "payments.refund",
                     "referrals.view", "withdrawals.manage", "daily_rewards.manage", "media.configure", "broadcast.send",
                     "support.view", "support.reply", "audit.view", "backups.view", "backups.create",
                     "monitoring.view", "platforms.manage"],
    "moderator": ["dashboard.view", "users.view", "chats.view_reported", "reports.view",
                  "reports.resolve", "moderation.manage", "bans.manage", "appeals.review",
                  "support.view", "audit.view"],
    "support": ["dashboard.view", "users.view", "support.view", "support.reply",
                "reports.view", "payments.view"],
}

PERMISSION_KEYS = [
    "dashboard.view", "users.view", "users.edit", "users.delete", "users.ban", "users.coins",
    "chats.view_reported", "chats.view_all", "reports.view", "reports.resolve",
    "moderation.manage", "bans.manage", "appeals.review", "economy.view", "economy.configure",
    "store.manage", "payments.view", "payments.refund", "referrals.view",
    "withdrawals.manage", "daily_rewards.manage", "media.configure", "matching.configure", "broadcast.send",
    "support.view", "support.reply", "admins.manage", "roles.manage", "audit.view",
    "backups.view", "backups.create", "backups.restore", "platforms.manage",
    "settings.manage", "privacy.manage", "security.manage", "monitoring.view",
]

MEDIA_KEYS = ["text", "photo", "voice", "video", "document", "audio", "sticker", "gif",
              "location", "contact", "video_note", "poll"]

TEHRAN = timezone(timedelta(hours=3, minutes=30))


def tehran_now() -> datetime:
    return datetime.now(TEHRAN)


def tehran_day(d: Optional[datetime] = None) -> str:
    return (d or tehran_now()).strftime("%Y-%m-%d")


# ------------------------------------------------------------- settings ----
_SETTINGS_CACHE = {}
_MOD_CACHE = {}


def invalidate_cache():
    _SETTINGS_CACHE.clear()
    _MOD_CACHE.clear()


async def get_setting(session, key: str) -> Any:
    # Never cache coordination flags or read-your-own pending writes.
    cacheable = key in DEFAULT_SETTINGS and key != "history_backup" and not session.info.get("settings_changed")
    cached = _SETTINGS_CACHE.get(key) if cacheable else None
    if cached and time.monotonic() - cached[0] < 15:
        return copy.deepcopy(cached[1])
    row = await session.get(AppSetting, key)
    if row is None:
        # v2.3.4: hand out a COPY — the live DEFAULT_SETTINGS dict must never
        # leak to callers (a caller mutating the returned config corrupted the
        # process-wide defaults, e.g. maintenanceMode sticking on).
        # v2.5: DEEP copy — a shallow dict() still shared nested lists/dicts
        # (profanityEscalationHours, platforms.*, …), so editing them in place
        # mutated the module-level defaults.
        base = DEFAULT_SETTINGS.get(key)
        return copy.deepcopy(base)
    base = DEFAULT_SETTINGS.get(key)
    if isinstance(base, dict) and isinstance(row.value, dict):
        merged = copy.deepcopy(base)
        merged.update(copy.deepcopy(row.value))
        if cacheable:
            _SETTINGS_CACHE[key] = (time.monotonic(), copy.deepcopy(merged))
        return merged
    return copy.deepcopy(row.value)


async def set_setting(session, key: str, value: Any) -> None:
    session.info["settings_changed"] = True
    invalidate_cache()
    row = await session.get(AppSetting, key)
    if row is None:
        session.add(AppSetting(key=key, value=value))
    else:
        row.value = value


def has_perm(role: str, permissions: list, perm: str) -> bool:
    if role == "owner":
        return True
    return "*" in permissions or perm in permissions


async def role_permissions(session, role: str) -> list:
    row = await session.get(RolePermission, role)
    if row and row.permissions:
        return list(row.permissions)
    return list(ROLE_DEFAULT_PERMISSIONS.get(role, []))


async def audit(session, *, actor_type="web", admin_id="", admin_name="", admin_role="",
                action="", module="settings", target_type="", target_id="",
                result="success", ip="", details="") -> None:
    session.add(AuditLog(actor_type=actor_type, admin_id=str(admin_id), admin_name=admin_name,
                         admin_role=admin_role, action=action, module=module,
                         target_type=target_type, target_id=str(target_id), result=result,
                         ip_address=ip, details=details[:2000]))


async def notify(session, title: str, body: str, severity="info", route="/") -> None:
    session.add(AdminNotification(title=title[:120], body=body[:2000], severity=severity, route=route))


# --------------------------------------------------------------- economy ----
# ---- v2.7 wallet-transition watch -------------------------------------------
# Every successful wallet change records (balance_before, balance_after) per user
# on the ORM session. When the transaction COMMITS, registered listeners get the
# net transition per user (first "before", last "after") in a background task —
# never inside the transaction and never for rolled-back changes. bot.py uses it
# to tell both sides of an active chat when someone's coins are recharged.
COIN_LISTENERS: list = []
# v2.16: DEBIT_LISTENERS hear EVERY wallet decrease — including the
# coin_watch_muted ones (the per-message cost, which the chat flow handles
# itself). Kept as an observer API; balance changes must not send messages.
DEBIT_LISTENERS: list = []
_COIN_TASKS: set = set()


def _record_coin_event(session, user_id: int, before: int, after: int) -> None:
    info = session.info
    # The full (unmuted) batch feeds DEBIT_LISTENERS…
    all_events = info.setdefault("coin_events_all", {})
    first = all_events.get(user_id, (before, after))[0]
    all_events[user_id] = (first, after)
    if info.get("coin_watch_mute"):
        return
    # …while COIN_LISTENERS only see changes the caller didn't claim itself.
    events = info.setdefault("coin_events", {})
    first = events.get(user_id, (before, after))[0]
    events[user_id] = (first, after)


def _coin_after_commit(sync_session) -> None:
    events = sync_session.info.pop("coin_events", None)
    all_events = sync_session.info.pop("coin_events_all", None)
    # Commit-only UI work: no send/edit is ever scheduled for rolled-back
    # messages or chat endings. Import lazily to avoid service/db cycles.
    from . import live_balances
    for chat_id in sync_session.info.pop("balance_refresh_chats", set()):
        live_balances.request(chat_id)
    if all_events:
        try:
            import asyncio
            task = asyncio.get_running_loop().create_task(live_balances.on_wallet_events(dict(all_events)))
            _COIN_TASKS.add(task)
            task.add_done_callback(_COIN_TASKS.discard)
        except RuntimeError:
            pass
    if (not events or not COIN_LISTENERS) and (not all_events or not DEBIT_LISTENERS):
        return
    try:
        import asyncio
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    for listeners, batch in ((COIN_LISTENERS, events), (DEBIT_LISTENERS, all_events)):
        if not batch or not listeners:
            continue
        for listener in list(listeners):
            task = loop.create_task(listener(dict(batch)))
            _COIN_TASKS.add(task)
            task.add_done_callback(_COIN_TASKS.discard)


def _coin_after_rollback(sync_session, previous_transaction=None) -> None:
    # A rollback of the outer transaction discards the pending batch (a missed
    # cosmetic notice is fine, a notice for coins that never moved is not).
    # SAVEPOINT rollbacks keep it: wallet changes never run inside savepoints.
    if previous_transaction is not None and getattr(previous_transaction, "nested", False):
        return
    sync_session.info.pop("coin_events", None)
    sync_session.info.pop("coin_events_all", None)
    sync_session.info.pop("balance_refresh_chats", None)


def _balance_before_flush(sync_session, flush_context, instances) -> None:
    # Covers admin termination and every other ORM chat-ending path, not only
    # service.end_chat(). Actual edits are scheduled only on successful commit.
    from sqlalchemy import inspect
    for obj in sync_session.dirty:
        if isinstance(obj, Chat) and obj.id and inspect(obj).attrs.status.history.has_changes():
            sync_session.info.setdefault("balance_refresh_chats", set()).add(obj.id)


def _install_coin_watch() -> None:
    from sqlalchemy import event
    from sqlalchemy.orm import Session
    if not event.contains(Session, "after_commit", _coin_after_commit):
        event.listen(Session, "after_commit", _coin_after_commit)
        event.listen(Session, "before_flush", _balance_before_flush)
        event.listen(Session, "after_soft_rollback", _coin_after_rollback)


_install_coin_watch()


class coin_watch_muted:
    """Context manager: wallet changes inside are NOT reported to listeners
    (used where the caller handles the transition itself, e.g. message cost)."""

    def __init__(self, session):
        self.session = session

    def __enter__(self):
        self.prev = self.session.info.get("coin_watch_mute")
        self.session.info["coin_watch_mute"] = True
        return self

    def __exit__(self, *exc):
        if self.prev:
            self.session.info["coin_watch_mute"] = self.prev
        else:
            self.session.info.pop("coin_watch_mute", None)
        return False


async def drain_coin_events() -> None:
    """Await pending wallet-transition listeners (tests / graceful shutdown)."""
    import asyncio
    while _COIN_TASKS:
        await asyncio.gather(*list(_COIN_TASKS), return_exceptions=True)
    from . import live_balances
    await live_balances.drain()


async def _wallet_change(session, user, amount, type_, description, reference_id, idempotency_key):
    from sqlalchemy.orm.attributes import set_committed_value
    # Flush pending profile/state changes, then serialize ALL wallet operations.
    await session.flush()
    if session.bind.dialect.name == "postgresql":
        await session.execute(select(User.id).where(User.id == user.id).with_for_update())
    if idempotency_key:
        found = (await session.execute(select(CoinTransaction).where(
            CoinTransaction.idempotency_key == idempotency_key))).scalar_one_or_none()
        if found:
            await session.refresh(user, ["coin_balance"])
            return found
    query = update(User).where(User.id == user.id)
    if amount < 0:
        query = query.where(User.coin_balance >= -amount)
    balance = (await session.execute(query.values(coin_balance=User.coin_balance + amount)
        .returning(User.coin_balance).execution_options(synchronize_session=False))).scalar_one_or_none()
    if balance is None:
        return None
    set_committed_value(user, "coin_balance", balance)
    if amount:
        _record_coin_event(session, user.id, balance - amount, balance)
    txn = CoinTransaction(user_id=user.id, amount=amount, balance_after=balance,
        type=type_, description=description, reference_id=reference_id,
        idempotency_key=idempotency_key or None)
    session.add(txn)
    await session.flush()
    return txn


async def credit(session, user: User, amount: int, type_: str, description: str = "",
                 reference_id: str = "", idempotency_key: str = "") -> Optional[CoinTransaction]:
    if amount <= 0:
        return None
    return await _wallet_change(session, user, amount, type_, description, reference_id, idempotency_key)


async def debit(session, user: User, amount: int, type_: str, description: str = "",
                reference_id: str = "", idempotency_key: str = "") -> Optional[CoinTransaction]:
    if amount <= 0:
        raise ValueError("debit amount must be positive")
    charged = await fee_policy.fee_amount(session, user.id, amount, type_)
    if charged == 0:
        description = f"[superadmin test: waived {amount}] {description}"
    # Zero-amount ledger rows preserve idempotency/audit without issuing coins.
    return await _wallet_change(session, user, -charged, type_, description, reference_id, idempotency_key)


async def grant_daily_bonus(session, user: User) -> int:
    eco = await get_setting(session, "economy")
    if not (await get_setting(session, "app")).get("enableDailyRewards", True):
        return 0
    day = tehran_day()
    exists = await session.execute(
        select(DailyClaim).where(DailyClaim.user_id == user.id, DailyClaim.day == day))
    if exists.scalar_one_or_none():
        return 0
    session.add(DailyClaim(user_id=user.id, day=day, coins=eco["dailyBonus"]))
    await credit(session, user, eco["dailyBonus"], "daily_bonus",
                 f"پاداش روزانه {day}", idempotency_key=f"daily:{user.id}:{day}")
    return eco["dailyBonus"]


async def on_first_chat_completed(session, user: User) -> None:
    """Referral reward to both parties fires once — only after the referred
    user's first QUALIFYING anonymous conversation (spec §18): an anonymous
    chat with at least one successfully delivered user message.  A bare match,
    signup, game room or empty conversation must not trigger the reward."""
    if user.first_chat_completed_at is not None or not user.referred_by_id:
        return
    # Qualification check: ≥1 delivered message by the user in an anon chat.
    from sqlalchemy import exists as _exists
    from .db import Chat as _Chat, ChatMessage as _CM
    qualifying = await session.execute(select(_exists().where(
        _CM.sender_id == user.id,
        _CM.chat_id == _Chat.id,
        _Chat.kind == "anon",
    ).select_from(_CM)))
    if not qualifying.scalar_one():
        return
    user.first_chat_completed_at = utcnow()
    referrer = await session.get(User, user.referred_by_id)
    if referrer is None or referrer.status != "active":
        return
    if not (await get_setting(session, "app")).get("enableReferralSystem", True):
        return
    eco = await get_setting(session, "economy")
    reward = eco["referralRewardPerParty"]
    pair = await session.execute(select(Referral).where(
        Referral.referrer_id == referrer.id, Referral.referred_id == user.id))
    ref = pair.scalar_one_or_none()
    if ref is None:
        ref = Referral(code=referrer.referral_code, referrer_id=referrer.id, referred_id=user.id)
        session.add(ref)
    if ref.status == "rewarded":
        return
    # Anti-farming: same-platform only, referrer must be active, code used once per pair (unique).
    ref.status = "rewarded"
    referrer.referral_count += 1
    # Durable idempotent reward record (unique per referred user).
    from . import friends_v2
    await friends_v2.record_reward(session, user.id, referrer.id,
                                   coins=int(reward),
                                   source="friend_link" if getattr(
                                       user, "pending_friend_invite", None)
                                   else "referral_link")
    await credit(session, referrer, reward, "referral_reward",
                 f"دعوت کاربر {user.public_id}", idempotency_key=f"ref:ref:{user.id}")
    await credit(session, user, reward, "referral_reward",
                 f"پاداش دعوت از {referrer.public_id}", idempotency_key=f"ref:new:{user.id}")


# ------------------------------------------------------------- matching ----
async def active_chat_for(session, user_id: int) -> Optional[Chat]:
    res = await session.execute(
        select(Chat).where(Chat.status == "active",
                           (Chat.user_a_id == user_id) | (Chat.user_b_id == user_id)))
    return res.scalar_one_or_none()


async def is_blocked(session, blocker_id: int, target_id: int) -> bool:
    res = await session.execute(select(Block).where(
        Block.blocker_id == blocker_id, Block.blocked_id == target_id))
    return res.scalar_one_or_none() is not None


async def enqueue(session, user: User, gender_filter: str) -> bool:
    if await active_chat_for(session, user.id) is not None:
        return False
    exists = await session.execute(select(QueueEntry).where(QueueEntry.user_id == user.id))
    if exists.scalar_one_or_none():
        return False
    session.add(QueueEntry(user_id=user.id, age_group=age_group(user.age),
                           gender=user.gender, gender_filter=gender_filter))
    return True


def age_group(age: int) -> str:
    return "13-17" if age < 18 else "18-60"


# ------------------------------------------------- birthdays / dynamic age ----
JALALI_MONTH_DAYS = [31, 31, 31, 31, 31, 31, 30, 30, 30, 30, 30, 29]  # esfand 29 (leap ignored for range check)


def jalali_to_gregorian(jy: int, jm: int, jd: int) -> tuple[int, int, int]:
    """Standard algorithm (Behrooz Farsi / jalaali) — no external deps."""
    jy += 1595
    days = -355668 + (365 * jy) + ((jy // 33) * 8) + (((jy % 33) + 3) // 4) + jd
    if jm < 7:
        days += (jm - 1) * 31
    else:
        days += ((jm - 7) * 30) + 186
    gy = 400 * (days // 146097)
    days %= 146097
    if days > 36524:
        days -= 1
        gy += 100 * (days // 36524)
        days %= 36524
        if days >= 365:
            days += 1
    gy += 4 * (days // 1461)
    days %= 1461
    if days > 365:
        gy += (days - 1) // 365
        days = (days - 1) % 365
    gd = days + 1
    sal_a = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334]
    gm = 0
    for i in range(12):
        if gd <= sal_a[i]:
            break
        gm = i + 1
    gd -= sal_a[gm - 1]
    if _is_gregorian_leap(gy) and gm > 2:
        # already accounted via sal_a? no: sal_a excludes leap day
        pass
    return gy, gm, gd


def _is_gregorian_leap(y: int) -> bool:
    return (y % 4 == 0 and y % 100 != 0) or y % 400 == 0


def gregorian_to_jalali(gy: int, gm: int, gd: int) -> tuple[int, int, int]:
    g_d_m = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334]
    gy2 = gy - 1600
    gm2 = gm - 1
    gd2 = gd - 1
    g_day_no = 365 * gy2 + (gy2 + 3) // 4 - (gy2 + 99) // 100 + (gy2 + 399) // 400
    g_day_no += g_d_m[gm2]
    if gm2 > 1 and ((gy2 % 4 == 0 and gy2 % 100 != 0) or (gy2 % 400 == 0)):
        g_day_no += 1
    g_day_no += gd2
    j_day_no = g_day_no - 79
    j_np = j_day_no // 12053
    j_day_no %= 12053
    jy = 979 + 33 * j_np + 4 * (j_day_no // 1461)
    j_day_no %= 1461
    if j_day_no >= 366:
        jy += (j_day_no - 1) // 365
        j_day_no = (j_day_no - 1) % 365
    if j_day_no < 186:
        jm = 1 + j_day_no // 31
        jd = 1 + (j_day_no % 31)
    else:
        jm = 7 + (j_day_no - 186) // 30
        jd = 1 + ((j_day_no - 186) % 30)
    return jy, jm, jd


def compute_age_from_birthday(by: int, bm: int, bd: int) -> int:
    """Age in whole years (gregorian reference)."""
    from datetime import date
    today = date.today()
    years = today.year - by
    if (today.month, today.day) < (bm, bd):
        years -= 1
    return years


async def update_dynamic_ages(session) -> int:
    """Refresh ages from stored birthdays (called daily)."""
    res = await session.execute(select(User).where(User.birth_year.isnot(None)))
    changed = 0
    for u in res.scalars():
        new_age = compute_age_from_birthday(u.birth_year, u.birth_month, u.birth_day)
        if new_age != u.age:
            u.age = max(13, min(60, new_age))
            # v2.4: queue re-join on age-group change is no longer needed —
            # matching no longer separates age groups.
            changed += 1
    return changed


async def today_birthdays(session) -> list[User]:
    import datetime as _dt
    today = _dt.date.today()
    res = await session.execute(select(User).where(
        User.birth_month == today.month, User.birth_day == today.day,
        User.status == "active"))
    return list(res.scalars())


async def grant_birthday_gift(session, user: User) -> int:
    """v2.1: 50-coin gift on the user's actual birthday (once per year, idempotent)."""
    import datetime as _dt
    eco = await get_setting(session, "economy")
    amount = eco.get("birthdayGiftCoins", 50)
    year = _dt.date.today().year
    key = f"bdaygift:{user.id}:{year}"
    exists = await session.execute(
        select(CoinTransaction).where(CoinTransaction.idempotency_key == key))
    if exists.scalar_one_or_none():
        return 0
    await credit(session, user, amount, "birthday_gift",
                 f"🎁 کادوی روز تولد {year}", idempotency_key=key)
    return amount


def birthday_month_days(calendar: str, year: int, month: int) -> int:
    if calendar not in {"jalali", "gregorian"} or not 1 <= month <= 12:
        raise ValueError("INVALID_BIRTH_DATE")
    if calendar == "gregorian":
        import calendar as cal
        return cal.monthrange(year, month)[1]
    if month != 12:
        return JALALI_MONTH_DAYS[month - 1]
    converted = jalali_to_gregorian(year, 12, 30)
    return 30 if gregorian_to_jalali(*converted) == (year, 12, 30) else 29


def save_birthday(user: User, calendar: str, y: int, m: int, d: int) -> int:
    """v2.1: store year/month/day + derive the age. Returns the new age."""
    if not 1 <= d <= birthday_month_days(calendar, y, m):
        raise ValueError("INVALID_BIRTH_DATE")
    if calendar == "jalali":
        gy, gm, gd = jalali_to_gregorian(y, m, d)
    else:
        gy, gm, gd = y, m, d
    age = compute_age_from_birthday(gy, gm, gd)
    user.birth_year, user.birth_month, user.birth_day, user.birth_calendar = gy, gm, gd, calendar
    user.age = max(13, min(60, age))
    return user.age


# --------------------------------------------- anonymous link & linking ----
def new_anon_code() -> str:
    return "a" + secrets.token_hex(5)


async def ensure_anon_link(session, user: User) -> str:
    if not user.anon_link_code:
        user.anon_link_code = new_anon_code()
    return user.anon_link_code


async def find_by_anon_code(session, code: str) -> Optional[User]:
    res = await session.execute(select(User).where(User.anon_link_code == code))
    return res.scalar_one_or_none()


def new_link_code() -> str:
    return "l" + secrets.token_hex(5)


async def start_account_link(session, user: User) -> str:
    user.link_code = new_link_code()
    user.link_code_expires = utcnow() + timedelta(minutes=10)
    return user.link_code


async def confirm_account_link(session, initiator: User, confirmer: User) -> str:
    """Link two cross-platform accounts; reward both once. Returns status."""
    if initiator.platform == confirmer.platform:
        return "same_platform"
    if initiator.linked_user_id or confirmer.linked_user_id:
        return "already"
    if not initiator.link_code or initiator.link_code_expires < utcnow():
        return "expired"
    eco = await get_setting(session, "economy")
    reward = eco.get("accountLinkReward", 50)
    initiator.linked_user_id = confirmer.id
    confirmer.linked_user_id = initiator.id
    initiator.link_code = None
    initiator.link_code_expires = None
    if not initiator.link_rewarded:
        await credit(session, initiator, reward, "account_link_reward",
                     "پاداش اتصال حساب",
                     idempotency_key=f"link:{min(initiator.id, confirmer.id)}:{max(initiator.id, confirmer.id)}:a")
        initiator.link_rewarded = True
    if not confirmer.link_rewarded:
        await credit(session, confirmer, reward, "account_link_reward",
                     "پاداش اتصال حساب",
                     idempotency_key=f"link:{min(initiator.id, confirmer.id)}:{max(initiator.id, confirmer.id)}:b")
        confirmer.link_rewarded = True
    return "ok"


def _filters_compatible(a: QueueEntry, b: QueueEntry) -> bool:
    if a.gender_filter == "female" and b.gender != "female":
        return False
    if a.gender_filter == "male" and b.gender != "male":
        return False
    if b.gender_filter == "female" and a.gender != "female":
        return False
    if b.gender_filter == "male" and a.gender != "male":
        return False
    return True


async def try_match(session) -> Optional[tuple[User, User, bool]]:
    """Bounded FIFO matching: fixed round-trips instead of a query per pair.

    Cross-age matching policy is intentionally unchanged pending owner choice.
    A Postgres transaction advisory lock serializes match creators; wallet
    updates use ascending user-id lock order to avoid cross-operation deadlocks.
    """
    from sqlalchemy import text, or_
    if session.bind.dialect.name == "postgresql":
        if not (await session.execute(text("SELECT pg_try_advisory_xact_lock(71389202)"))).scalar_one():
            return None
    eco = await get_setting(session, "economy")
    cfg = await get_setting(session, "matching")
    cost = eco["genderFilterMatchCost"]
    res = await session.execute(select(QueueEntry).join(User, User.id == QueueEntry.user_id)
        .where(User.status == "active", User.bot_blocked == False,
            or_(QueueEntry.gender_filter == "everyone", User.coin_balance >= cost,
                fee_policy.superadmin_clause()))
        .order_by(QueueEntry.created_at, QueueEntry.id).limit(500))
    entries = list(res.scalars())
    if len(entries) < 2:
        return None
    ids = [e.user_id for e in entries]
    people = {u.id:u for u in (await session.execute(select(User).where(User.id.in_(ids)))).scalars()}
    active = (await session.execute(select(Chat.user_a_id, Chat.user_b_id).where(Chat.status == "active",
        or_(Chat.user_a_id.in_(ids), Chat.user_b_id.in_(ids))))).all()
    busy = {uid for pair in active for uid in pair}
    blocked = {(a,b) for a,b in (await session.execute(select(Block.blocker_id, Block.blocked_id)
        .where(Block.blocker_id.in_(ids), Block.blocked_id.in_(ids)))).all()}
    since = utcnow() - timedelta(minutes=cfg.get("repeatMatchCooldownMin", 30))
    recent = {tuple(sorted((a,b))) for a,b in (await session.execute(
        select(RecentPair.user_a_id, RecentPair.user_b_id).where(RecentPair.ended_at >= since,
        RecentPair.user_a_id.in_(ids), RecentPair.user_b_id.in_(ids)))).all()}
    for i,a in enumerate(entries):
        if a.user_id in busy:
            continue
        for b in entries[i+1:]:
            if b.user_id in busy or not _filters_compatible(a,b):
                continue
            if (a.user_id,b.user_id) in blocked or (b.user_id,a.user_id) in blocked:
                continue
            if tuple(sorted((a.user_id,b.user_id))) in recent:
                continue
            ua,ub = people[a.user_id],people[b.user_id]
            # Acquire both wallet locks before checking the fresh balances.
            if session.bind.dialect.name == "postgresql":
                for uid in sorted((ua.id,ub.id)):
                    await session.execute(select(User.id).where(User.id == uid).with_for_update())
                    await session.refresh(people[uid])
            if any([e.gender_filter != "everyone" and people[e.user_id].coin_balance <
                    await fee_policy.fee_amount(session, e.user_id, cost, "gender_filter_cost")
                    for e in (a,b)]):
                continue
            chat = Chat(user_a_id=ua.id,user_b_id=ub.id,
                cross_platform=ua.platform != ub.platform,age_group=a.age_group)
            session.add(chat)
            await session.flush()
            charged = None
            for e in (a,b):
                if e.gender_filter != "everyone" and cost > 0:
                    await debit(session, people[e.user_id], cost, "gender_filter_cost",
                        "هزینه فیلتر جنسیت", reference_id=f"chat:{chat.id}",
                        idempotency_key=f"gf:{chat.id}:{e.user_id}")
                    charged = charged or e.user_id
            ua.total_chats += 1
            ub.total_chats += 1
            for e in (a,b):
                await session.delete(e)
            return ua,ub,charged
    return None


async def end_chat(session, chat: Chat, reason: str, by_user_id: Optional[int] = None) -> None:
    if chat.status != "active":
        return
    chat.status = "ended" if reason in ("left", "idle_timeout", "next") else "terminated"
    chat.end_reason = reason
    chat.ended_at = utcnow()
    session.info.setdefault("balance_refresh_chats", set()).add(chat.id)
    if (chat.kind or "anon") == "friend":
        # v2.9: private friend rooms never feed matching history / referral
        # rewards (a self-made room must not unlock «first chat» bonuses).
        return
    session.add(RecentPair(user_a_id=chat.user_a_id, user_b_id=chat.user_b_id))
    for uid in (chat.user_a_id, chat.user_b_id):
        u = await session.get(User, uid)
        if u:
            await on_first_chat_completed(session, u)
    if by_user_id:
        pass


# ------------------------------------------------------------ moderation ----
async def dictionary(session):
    cached = _MOD_CACHE.get("dictionary")
    if cached and time.monotonic() - cached[0] < 30:
        return cached[1]
    res = await session.execute(select(DictionaryWord).order_by(DictionaryWord.id.desc()))
    rows = [(w.word, w.severity, w.action) for w in res.scalars()]
    _MOD_CACHE["dictionary"] = (time.monotonic(), rows)
    return rows


async def allowlist(session):
    cached = _MOD_CACHE.get("allowlist")
    if cached and time.monotonic() - cached[0] < 30:
        return cached[1]
    rows = [p.phrase for p in (await session.execute(select(AllowlistPhrase))).scalars()]
    _MOD_CACHE["allowlist"] = (time.monotonic(), rows)
    return rows


async def check_message(session, body: str) -> tuple[bool, Optional[str]]:
    """Moderate an outbound message body (profanity + contact info)."""
    from . import moderation as mod
    if not body:
        return True, None
    if not mod.check_profanity(body, await dictionary(session), await allowlist(session)).ok:
        return False, "profanity"
    cfg = await get_setting(session, "moderation")
    if not mod.check_contact(body, cfg).ok:
        return False, "contact"
    return True, None


async def apply_violation(session, user: User, rule: str, snippet: str) -> dict:
    """Progressive penalty: warn -> 24h -> 7d -> 30d -> permanent."""
    cfg = await get_setting(session, "moderation")
    escalation = cfg.get("profanityEscalationHours", [24, 168, 720, 0])
    counter = user.profanity_count + (1 if rule == "profanity" else 0)
    if rule == "profanity":
        user.profanity_count = counter
    else:
        user.contact_violation_count += 1
        counter = user.contact_violation_count
    session.add(ViolationLog(user_id=user.id, rule=rule, snippet=snippet,
                             action_taken="warn" if counter == 1 else "ban"))
    if counter == 1:
        return {"action": "warn"}
    hours = escalation[min(counter - 2, len(escalation) - 1)]
    if hours == 0:
        await ban_user(session, user, "permanent", "content_filter",
                        f"تکرار نقض قوانین ({rule})", "system")
        return {"action": "perm_ban"}
    await ban_user(session, user, "temporary", "content_filter",
                   f"نقض قوانین ({rule}) — بار {counter}", "system", hours=hours)
    return {"action": "temp_ban", "hours": hours}


async def ban_user(session, user: User, type_: str, source: str, reason: str,
                   issued_by: str = "system", hours: Optional[int] = None) -> Ban:
    ban = Ban(user_id=user.id, type=type_, source=source, reason=reason, issued_by=issued_by,
              appeal_eligible=(type_ == "permanent"),
              expires_at=(utcnow() + timedelta(hours=hours)) if type_ == "temporary" and hours else None)
    session.add(ban)
    user.status = "banned"
    user.ban_count += 1
    # kick out of queue and chat
    await session.execute(delete(QueueEntry).where(QueueEntry.user_id == user.id))
    chat = await active_chat_for(session, user.id)
    if chat:
        await end_chat(session, chat, "terminated", user.id)
    await notify(session, f"مسدودسازی {user.public_id}",
                 f"کاربر {user.display_name} ({user.platform}) مسدود شد: {reason}",
                 "warning", "/bans")
    return ban


async def active_ban(session, user: User) -> Optional[Ban]:
    res = await session.execute(
        select(Ban).where(Ban.user_id == user.id, Ban.status == "active")
        .order_by(Ban.id.desc()))
    for ban in res.scalars():
        if ban.type == "permanent":
            return ban
        if ban.expires_at and ban.expires_at > utcnow():
            return ban
        ban.status = "expired"
    return None


# --------------------------------------------------- reports (v2.14) ----
# Every report used to be one or two taps away, so nearly all of them were
# fake (a dislike, a joke, revenge) and three of them auto-banned innocent
# users. Now a report needs real evidence, reporters have a daily cap, false
# reports suspend the reporter, and only TRUSTED reports count towards the
# automatic ban.
FALSE_REPORT_WINDOW_DAYS = 30


async def false_report_count(session, reporter_id: int, days: int = FALSE_REPORT_WINDOW_DAYS) -> int:
    return (await session.execute(select(func.count(Report.id)).where(
        Report.reporter_id == reporter_id, Report.status == "false_report",
        Report.resolved_at >= utcnow() - timedelta(days=days)))).scalar() or 0


async def report_block_reason(session, reporter: User, cfg: Optional[dict] = None
                              ) -> Optional[tuple[str, dict]]:
    """Why this user may NOT file a report right now — (i18n key, params) —
    or None when reporting is allowed."""
    cfg = cfg or await get_setting(session, "moderation")
    limit = int(cfg.get("reportFalseLimit", 2) or 0)
    if limit > 0:
        rows = list((await session.execute(select(Report.resolved_at).where(
            Report.reporter_id == reporter.id, Report.status == "false_report",
            Report.resolved_at >= utcnow() - timedelta(days=FALSE_REPORT_WINDOW_DAYS))
            .order_by(Report.resolved_at.desc()))).scalars())
        if len(rows) >= limit and rows[0] is not None:
            until = rows[0] + timedelta(days=int(cfg.get("reportSuspendDays", 7) or 0))
            if until > utcnow():
                left = until - utcnow()
                days = max(1, left.days + (1 if left.seconds else 0))
                return "report_suspended", {"days": days}
    daily = int(cfg.get("reportDailyLimit", 5) or 0)
    if daily > 0:
        sent = (await session.execute(select(func.count(Report.id)).where(
            Report.reporter_id == reporter.id,
            Report.created_at >= utcnow() - timedelta(hours=24)))).scalar() or 0
        if sent >= daily:
            return "report_daily_limit", {"n": daily}
    return None


async def reporter_is_trusted(session, reporter: User, cfg: Optional[dict] = None) -> bool:
    """Only established reporters without false reports can push a user
    towards the automatic ban. Throw-away accounts can still report (a
    moderator reviews it) but never ban anyone by themselves."""
    cfg = cfg or await get_setting(session, "moderation")
    hours = int(cfg.get("autoBanMinReporterAgeHours", 24) or 0)
    if reporter.registered_at and utcnow() - reporter.registered_at < timedelta(hours=hours):
        return False
    if (reporter.total_chats or 0) < int(cfg.get("autoBanMinReporterChats", 3) or 0):
        return False
    return await false_report_count(session, reporter.id) == 0


async def create_report(session, chat: Optional[Chat], reporter: User, reported: User,
                        reason: str, details: str,
                        evidence: Optional[list] = None) -> dict:
    """File a report. ``chat`` is None for anonymous-message reports (those
    are de-duplicated per pair for 24 h instead of per chat). Without
    ``evidence`` the report is stored for moderators but never counts towards
    the automatic ban."""
    if chat is not None:
        dup = await session.execute(select(Report.id).where(
            Report.chat_id == chat.id, Report.reporter_id == reporter.id,
            Report.reported_id == reported.id))
    else:
        dup = await session.execute(select(Report.id).where(
            Report.reporter_id == reporter.id, Report.reported_id == reported.id,
            Report.created_at >= utcnow() - timedelta(hours=24)))
    if dup.first():
        return {"created": False, "auto_ban": False, "trusted": False}
    cfg = await get_setting(session, "moderation")
    trusted = bool(evidence) and await reporter_is_trusted(session, reporter, cfg)
    rep = Report(chat_id=chat.id if chat is not None else None, reporter_id=reporter.id,
                 reported_id=reported.id, reason=reason[:24], details=(details or "—")[:2000],
                 evidence=evidence or None, trusted=trusted)
    session.add(rep)
    reported.reports_received += 1
    reporter.reports_sent += 1
    if chat is not None:
        chat.has_report = True
    await session.flush()
    if not trusted:
        return {"created": True, "auto_ban": False, "trusted": False, "id": rep.id}
    window = utcnow() - timedelta(hours=cfg.get("autoBanWindowHours", 24))
    unique = await session.execute(
        select(func.count(func.distinct(Report.reporter_id))).where(
            Report.reported_id == reported.id, Report.created_at >= window,
            Report.trusted == True,  # noqa: E712
            Report.status.in_(["pending", "under_review", "action_taken"])))
    count = unique.scalar() or 0
    if count >= cfg.get("autoBanReportThreshold", 3) and reported.status == "active":
        rep.auto_ban_triggered = True
        await ban_user(session, reported, "temporary", "auto_3_reports",
                       f"{count} گزارش مستقل و مستند در ۲۴ ساعت", "system",
                       hours=cfg.get("autoBanDurationHours", 24))
        return {"created": True, "auto_ban": True, "trusted": True, "id": rep.id}
    return {"created": True, "auto_ban": False, "trusted": True, "id": rep.id}


async def mark_false_report(session, report: Report, resolved_by: str) -> Optional[User]:
    """A moderator judged the report fake: it is closed as «false_report»,
    the reported user's counter is corrected, and the reporter collects a
    strike (``reportFalseLimit`` strikes in 30 days suspend reporting).
    Returns the reporter so the caller can notify them."""
    report.status = "false_report"
    report.trusted = False
    report.resolved_by = resolved_by
    report.resolved_at = utcnow()
    reported = await session.get(User, report.reported_id)
    if reported and reported.reports_received > 0:
        reported.reports_received -= 1
    return await session.get(User, report.reporter_id)


# ------------------------------------------------------------ retention ----
async def purge_expired(session) -> dict:
    cfg = await get_setting(session, "privacy")
    days = cfg.get("chatRetentionDays", 30)
    cutoff = utcnow() - timedelta(days=days)
    m = (await session.execute(delete(ChatMessage).where(ChatMessage.created_at < cutoff))).rowcount
    await session.execute(delete(db.AnonMessage).where(db.AnonMessage.created_at < cutoff))
    await session.execute(update(db.AnonThread).where(db.AnonThread.updated_at < cutoff).values(last_text=None))
    # v2.5 FK-SAFE: chats cannot be deleted while chat_messages/reports still
    # point at them (Postgres raised IntegrityError; SQLite silently kept
    # orphans). Delete the children of the expired chats first.
    old_chats = select(Chat.id).where(Chat.status != "active", Chat.ended_at < cutoff)
    await session.execute(delete(db.SocialGame).where(db.SocialGame.chat_id.in_(old_chats)))
    await session.execute(delete(db.ReconnectRequest).where(or_(db.ReconnectRequest.old_chat_id.in_(old_chats),db.ReconnectRequest.new_chat_id.in_(old_chats))))
    await session.execute(delete(ChatMessage).where(ChatMessage.chat_id.in_(old_chats)))
    await session.execute(delete(Report).where(Report.chat_id.in_(old_chats)))
    c = (await session.execute(delete(Chat).where(
        Chat.status != "active", Chat.ended_at < cutoff))).rowcount
    u = (await session.execute(delete(ProcessedUpdate).where(
        ProcessedUpdate.created_at < utcnow() - timedelta(hours=48)))).rowcount
    v = (await session.execute(delete(ViolationLog).where(
        ViolationLog.created_at < cutoff))).rowcount
    d = (await session.execute(delete(RecentPair).where(
        RecentPair.ended_at < utcnow() - timedelta(days=7)))).rowcount
    # v2.4: expired web-admin sessions (30-day trusted-device lifetime)
    w = (await session.execute(delete(db.WebSession).where(
        db.WebSession.created_at < utcnow() - timedelta(days=30)))).rowcount
    await session.execute(delete(db.UpdateInbox).where(
        db.UpdateInbox.status == "done", db.UpdateInbox.created_at < utcnow() - timedelta(hours=48)))
    await session.execute(delete(db.LoginChallenge).where(db.LoginChallenge.expires_at < utcnow()))
    await session.execute(delete(db.InvoiceOrder).where(db.InvoiceOrder.paid_at.is_(None), or_(db.InvoiceOrder.package_id.is_(None),db.InvoiceOrder.package_id != "first_offer"),
        db.InvoiceOrder.expires_at < utcnow() - timedelta(days=7)))
    from . import xpay
    await xpay.purge(session)
    await session.execute(delete(db.ShopQuote).where(db.ShopQuote.status.in_(["quoted","cancelled"]),
        db.ShopQuote.expires_at < utcnow()-timedelta(days=7)))
    await session.execute(delete(db.SocialGame).where(db.SocialGame.expires_at < utcnow()-timedelta(days=7)))
    # expired temporary bans
    await session.execute(update(Ban).where(
        Ban.type == "temporary", Ban.status == "active", Ban.expires_at < utcnow()).values(status="expired"))
    return {"messages": m, "chats": c, "updates": u, "violations": v, "pairs": d,
            "web_sessions": w}


async def delete_account(session, user: User) -> None:
    """Erase a user's personal data and account (GDPR-style).

    v2.5 FK-SAFE: every table that points at this user (or at one of their
    chats) is cleared first, in dependency order. The previous version deleted
    chats while messages/reports/appeals still referenced them — Postgres
    rejected the whole transaction, so «delete my account» silently failed on
    production while looking fine on SQLite.
    """
    uid = user.id
    # Resolve any undelivered virtual gifts before scrubbing either party.
    # Refund to the payer, not the deleted recipient, in this same transaction.
    pending_visual = list((await session.execute(select(db.ShopQuote).where(
        or_(db.ShopQuote.payer_id == uid, db.ShopQuote.recipient_id == uid),
        db.ShopQuote.sku.in_(["rose", "coffee", "book"]),
        db.ShopQuote.status == "paid").order_by(db.ShopQuote.id).with_for_update())).scalars())
    if pending_visual:
        from .commerce import lock_users
        payers = await lock_users(session, [q.payer_id for q in pending_visual])
        for q in pending_visual:
            await credit(session, payers[q.payer_id], q.coins, "shop_refund", "هدیه تحویل نشد",
                idempotency_key=f"shop-refund:{q.id}")
            q.status = "refunded"
    my_chats = select(Chat.id).where((Chat.user_a_id == uid) | (Chat.user_b_id == uid))
    await session.execute(delete(db.SocialGame).where(db.SocialGame.chat_id.in_(my_chats)))
    # v2.10: financial records (like payments) are kept; an unpaid cash-out
    # of a deleted account is cancelled so nobody pays to an erased user.
    await session.execute(update(db.WithdrawalRequest).where(
        db.WithdrawalRequest.user_id == uid, db.WithdrawalRequest.status == "pending").values(
        status="cancelled", admin_note="حساب کاربر حذف شد", decided_at=utcnow(), decided_by="system"))
    await session.execute(delete(db.GameInvite).where(or_(
        db.GameInvite.host_id == uid, db.GameInvite.target_id == uid, db.GameInvite.used_by == uid)))
    await session.execute(delete(db.ReconnectRequest).where(or_(db.ReconnectRequest.old_chat_id.in_(my_chats),db.ReconnectRequest.new_chat_id.in_(my_chats))))
    await session.execute(delete(db.TopicLink).where(db.TopicLink.owner_id == uid))
    await session.execute(delete(db.MemberProfile).where(db.MemberProfile.user_id == uid))
    await session.execute(delete(db.MemberGrant).where(db.MemberGrant.user_id == uid))
    await session.execute(update(db.ShopQuote).where(db.ShopQuote.payer_id == uid,
        db.ShopQuote.status == "quoted").values(status="cancelled"))
    # Financial quotes / promo uses retain only internal IDs for reconciliation
    # and quota enforcement, like the existing payment/coin ledger. User is soft-deleted.
    # 1) threads / friends / blocks / recent pairs that mention the user
    await session.execute(delete(db.AnonMessage).where(or_(
        db.AnonMessage.sender_id == uid, db.AnonMessage.recipient_id == uid)))
    await session.execute(delete(db.AnonThread).where(
        (db.AnonThread.owner_id == uid) | (db.AnonThread.sender_id == uid)))
    await session.execute(delete(db.Friend).where(
        (db.Friend.user_id == uid) | (db.Friend.friend_id == uid)))
    await session.execute(delete(db.ProfileLike).where(
        (db.ProfileLike.liker_id == uid) | (db.ProfileLike.liked_id == uid)))
    await session.execute(delete(Block).where(
        (Block.blocker_id == uid) | (Block.blocked_id == uid)))
    await session.execute(delete(RecentPair).where(
        (RecentPair.user_a_id == uid) | (RecentPair.user_b_id == uid)))
    # 2) support tickets + their messages
    my_tickets = select(SupportTicket.id).where(SupportTicket.user_id == uid)
    await session.execute(delete(SupportMessage).where(SupportMessage.ticket_id.in_(my_tickets)))
    await session.execute(delete(SupportTicket).where(SupportTicket.user_id == uid))
    # 3) moderation trail
    await session.execute(delete(ViolationLog).where(ViolationLog.user_id == uid))
    my_bans = select(Ban.id).where(Ban.user_id == uid)
    await session.execute(delete(Appeal).where(
        (Appeal.user_id == uid) | (Appeal.ban_id.in_(my_bans))))
    await session.execute(delete(Ban).where(Ban.user_id == uid))
    # 4) reports (as reporter, as reported, or filed inside one of their chats)
    await session.execute(delete(Report).where(
        (Report.reporter_id == uid) | (Report.reported_id == uid)
        | (Report.chat_id.in_(my_chats))))
    # 5) chat content, then the chats themselves
    await session.execute(delete(ChatMessage).where(
        (ChatMessage.sender_id == uid) | (ChatMessage.chat_id.in_(my_chats))))
    for chat in (await session.execute(select(Chat).where(
            (Chat.user_a_id == uid) | (Chat.user_b_id == uid)))).scalars():
        await session.delete(chat)
    # 6) wallet / queue / referral ledger
    for model in (QueueEntry, DailyClaim):
        await session.execute(delete(model).where(model.user_id == uid))
    await session.execute(delete(Referral).where(
        (Referral.referrer_id == uid) | (Referral.referred_id == uid)))
    # 7) self-references from OTHER users must not dangle
    await session.execute(update(User).where(User.referred_by_id == uid)
                          .values(referred_by_id=None))
    await session.execute(update(User).where(User.linked_user_id == uid)
                          .values(linked_user_id=None))
    # 8) scrub the row itself (kept for audit/ledger integrity)
    user.platform_user_id = "deleted:" + secrets.token_hex(12)
    user.city = ""
    user.linked_user_id = None
    user.referred_by_id = None
    user.last_invite_at = None
    user.display_name = "Deleted User"
    user.username = None
    user.bio = None
    user.photo_file_id = None
    if user.coin_balance:
        await debit(session, user, user.coin_balance, "account_closed", "تسویه حساب حذف‌شده")
    user.status = "deleted"
    user.deleted_at = utcnow()
    user.state = None
    user.anon_link_code = None
    user.link_code = None
    user.birth_year = None
    user.birth_month = None
    user.birth_day = None
    user.birth_calendar = None


# ------------------------------------------------------------ broadcast ----
# v2.20: the VIP segments. A VIP is a user holding an UNEXPIRED membership
# grant for one of these SKUs (see docs/MONETIZATION.md — vip30 is the 30-day
# subscription). Permanent packs (emoji sets, themes …) are NOT VIP.
VIP_SKUS: tuple[str, ...] = ("vip30",)


def _vip_user_ids():
    """Subquery of user ids with a live VIP grant (NULL expires_at = lifetime)."""
    return select(db.MemberGrant.user_id).where(
        db.MemberGrant.sku.in_(VIP_SKUS),
        or_(db.MemberGrant.expires_at.is_(None),
            db.MemberGrant.expires_at > utcnow())).scalar_subquery()


def _broadcast_query(audience: str):
    q = select(User).where(User.status == "active", User.bot_blocked == False)  # noqa
    if audience == "telegram":
        q = q.where(User.platform == "telegram")
    elif audience == "bale":
        q = q.where(User.platform == "bale")
    elif audience.startswith("language_"):
        q = q.where(User.language == audience.split("_", 1)[1])
    elif audience == "active_7d":
        q = q.where(User.last_seen_at >= utcnow() - timedelta(days=7))
    elif audience == "inactive_7d":
        q = q.where(User.last_seen_at < utcnow() - timedelta(days=7), User.age > 0)
    elif audience == "low_balance":
        q = q.where(User.coin_balance < 10)
    elif audience == "incomplete":
        # v2.4 segmented broadcast: users whose registration never completed
        q = q.where(User.age == 0)
    elif audience == "vip":
        # v2.20: active VIP subscribers only
        q = q.where(User.id.in_(_vip_user_ids()))
    elif audience == "non_vip":
        # v2.20: everyone else (still active, still not bot-blocked)
        q = q.where(~User.id.in_(_vip_user_ids()))
    elif audience == "new_24h":
        # v2.20: rolling windows, same convention as the panel's new24h /
        # new7d / new30d user filters (registered_at is stored in UTC).
        q = q.where(User.registered_at >= utcnow() - timedelta(hours=24))
    elif audience == "new_7d":
        q = q.where(User.registered_at >= utcnow() - timedelta(days=7))
    elif audience == "new_30d":
        q = q.where(User.registered_at >= utcnow() - timedelta(days=30))
    return q


async def broadcast_target_count(session, audience):
    return (await session.execute(select(func.count()).select_from(_broadcast_query(audience).subquery()))).scalar_one()


async def broadcast_targets(session, audience: str, after_id: int = 0, limit: int | None = None) -> list[User]:
    q = _broadcast_query(audience).where(User.id > after_id).order_by(User.id)
    if limit is not None:
        q = q.limit(limit)
    return list((await session.execute(q)).scalars())


AUDIENCE_LABELS = {
    "all": "همه کاربران (تلگرام + بله)", "telegram": "مخاطبان تلگرام", "bale": "مخاطبان بله",
    "language_fa": "کاربران فارسی‌زبان", "language_en": "کاربران انگلیسی‌زبان",
    "language_ru": "کاربران روسی‌زبان", "active_7d": "کاربران فعال ۷ روز اخیر",
    "inactive_7d": "کاربران غایب بیش از ۷ روز", "low_balance": "کاربران با موجودی کمتر از ۱۰ سکه",
    "incomplete": "ثبت‌نام‌های ناتمام",
    # v2.20: the segments asked for in the bot's inline audience picker.
    # Time windows are ROLLING (24 h / 7 d / 30 d), matching the panel's
    # new24h / new7d / new30d filters.
    "vip": "کاربران VIP (اشتراک فعال)",
    "non_vip": "کاربران غیر VIP",
    "new_24h": "کاربران جدیدِ امروز (۲۴ ساعت اخیر)",
    "new_7d": "کاربران تازهٔ این هفته (۷ روز اخیر)",
    "new_30d": "کاربران جدیدِ این ماه (۳۰ روز اخیر)",
}


# ----------------------------------------------------------------- seed ----
# v2.2 packages (item 3): 10k=20, 20k=40, 50k=100, 75k=150, 100k=200 coins
# Stars price = ceil(coins / coinsPerStar) with coinsPerStar = 20.
V22_PACKAGES = [
    ("pkg_20", 20, "۲۰ سکه", None, 1, 10_000),
    ("pkg_40", 40, "۴۰ سکه", None, 2, 20_000),
    ("pkg_100", 100, "۱۰۰ سکه", "محبوب", 5, 50_000),
    ("pkg_150", 150, "۱۵۰ سکه", "پرفروش", 8, 75_000),      # 7.5 stars -> 8
    ("pkg_200", 200, "۲۰۰ سکه", "بهترین ارزش", 10, 100_000),
]


def coins_price_toman(store_cfg: dict, coins: int) -> int:
    """Item 3: Toman price for N coins (rate kept in settings, changeable)."""
    return int(coins) * int(store_cfg.get("tomanPerCoin", 500))


def coins_price_stars(store_cfg: dict, coins: int) -> int:
    """Item 3: Telegram Stars price for N coins (Star invoices are integers)."""
    cps = max(1, int(store_cfg.get("coinsPerStar", 20)))
    import math
    return math.ceil(int(coins) / cps)


# Pricing rule (v2.2): 500 Toman = 1 coin, 1 Star = 20 coins; packages migrated
# in-place (old rows are deactivated, never deleted — payment history keeps working).
async def seed(session) -> None:
    marker = await session.get(AppSetting, "storePackagesVersion")
    if marker is None or marker.value != 2:
        v22_ids = {pid for pid, *_rest in V22_PACKAGES}
        for pid, coins, title, badge, stars, toman in V22_PACKAGES:
            p = await session.get(StorePackage, pid)
            if p is None:
                session.add(StorePackage(id=pid, coins=coins, title=title, badge=badge,
                                         telegram_stars_price=stars, bale_toman_price=toman,
                                         bale_enabled=True))
            else:
                p.coins, p.title, p.badge = coins, title, badge
                p.telegram_stars_price, p.bale_toman_price = stars, toman
                p.bale_enabled = True
        for p in (await session.execute(select(StorePackage))).scalars():
            if p.id not in v22_ids:
                p.active = False          # retire legacy packages, keep history
        await set_setting(session, "storePackagesVersion", 2)
    # v2.4: referral reward raised 20 -> 50 per party — only when the stored
    # value still equals the OLD default (admin-customized values are kept).
    eco_ver = await session.get(AppSetting, "economyDefaultsVersion")
    if eco_ver is None or eco_ver.value != 2:
        eco = await get_setting(session, "economy")
        if eco.get("referralRewardPerParty", 50) == 20:
            eco["referralRewardPerParty"] = 50
            eco["updatedBy"] = "seed:v2.4"
            eco["updatedAt"] = utcnow().isoformat()
            await set_setting(session, "economy", eco)
        await set_setting(session, "economyDefaultsVersion", 2)
    medias = await session.execute(select(MediaType))
    if list(medias.scalars()) == []:
        session.add_all([MediaType(key=k, enabled=True) for k in MEDIA_KEYS])
    for role, perms in ROLE_DEFAULT_PERMISSIONS.items():
        if await session.get(RolePermission, role) is None:
            session.add(RolePermission(role=role, permissions=perms))
    words = await session.execute(select(DictionaryWord).limit(1))
    if words.scalar_one_or_none() is None:
        from .moderation import DEFAULT_DICTIONARY
        for w, sev, act in DEFAULT_DICTIONARY:
            session.add(DictionaryWord(word=w, severity=sev, action=act, added_by="system"))
    for phrase in ("خودم", "خواهر", "امام", "اسلام"):
        if not (await session.execute(select(AllowlistPhrase).where(
                AllowlistPhrase.phrase == phrase))).scalar_one_or_none():
            session.add(AllowlistPhrase(phrase=phrase, note="جلوگیری از مثبت کاذب", added_by="system"))


# ------------------------------------------------------------ v2.11 likes ----
async def like_count(session, user_id: int) -> int:
    return int((await session.execute(select(func.count(db.ProfileLike.id)).where(
        db.ProfileLike.liked_id == user_id, db.ProfileLike.active.is_(True)))).scalar_one() or 0)


async def has_liked(session, liker_id: int, liked_id: int) -> bool:
    return (await session.execute(select(db.ProfileLike.id).where(
        db.ProfileLike.liker_id == liker_id, db.ProfileLike.liked_id == liked_id,
        db.ProfileLike.active.is_(True)))).first() is not None


async def toggle_like(session, liker_id: int, liked_id: int) -> tuple[bool, int, bool]:
    """Flip liker's like on liked. Returns (liked_now, new_count, first_time).
    ``first_time`` is True only when the pair never existed before — the
    «someone liked you» notice is sent once per pair, not on every toggle."""
    if liker_id == liked_id:
        return False, await like_count(session, liked_id), False
    row = (await session.execute(select(db.ProfileLike).where(
        db.ProfileLike.liker_id == liker_id, db.ProfileLike.liked_id == liked_id)
        .with_for_update())).scalar_one_or_none()
    first = False
    if row is None:
        first = True
        try:
            async with session.begin_nested():
                row = db.ProfileLike(liker_id=liker_id, liked_id=liked_id, active=True)
                session.add(row)
                await session.flush()
        except IntegrityError:   # double tap raced another worker
            first = False
            row = (await session.execute(select(db.ProfileLike).where(
                db.ProfileLike.liker_id == liker_id,
                db.ProfileLike.liked_id == liked_id))).scalar_one()
            row.active = not row.active
    else:
        row.active = not row.active
    row.updated_at = utcnow()
    await session.flush()
    return bool(row.active), await like_count(session, liked_id), first
