"""v2.10 referral commission wallet («درآمد دعوت»), in Toman.

* Every real-money purchase (Bale Toman / Telegram Stars) of a user who joined
  through someone's referral link pays the referrer ``referralCommissionPercent``
  (default 20 %) — for life. Stars are valued at the store's own Toman rate
  (stars × coinsPerStar × tomanPerCoin).
* A refunded purchase reverses its commission (the balance may go negative if
  the money was already withdrawn; future commissions settle the debt).
* Cash-out: the whole balance, at least ``referralMinWithdrawToman`` (default
  100,000), to a card number or IBAN; an admin pays manually and marks it
  paid / rejected in the web panel. Any balance can also be converted to coins
  instantly at the store rate.

Ledger: ``RefWalletTxn`` (append-only, idempotent) + ``User.ref_balance``.
Callback namespace: ``rw:``. Text steps: ``ref_wd_dest`` → ``ref_wd_name``.
"""
from __future__ import annotations

import logging
import re
from typing import Optional

from sqlalchemy import func, select

from . import db, security, service
from .commerce import local
from .config import RUNTIME, settings
from .platform import PlatformError

log = logging.getLogger("hamchat.refwallet")

NON_EARNING = {"rejected", "fraud", "flagged", "blocked", "cancelled"}
STEPS = ("ref_wd_dest", "ref_wd_name")
_DIGITS = str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")
_FA = str.maketrans("0123456789", "۰۱۲۳۴۵۶۷۸۹")


# ------------------------------------------------------------- helpers ----
def config(eco: dict) -> tuple[int, int]:
    """(percent, minimum withdrawal in Toman) with safe bounds."""
    try:
        pct = int(eco.get("referralCommissionPercent", 20))
    except (TypeError, ValueError):
        pct = 20
    try:
        min_wd = int(eco.get("referralMinWithdrawToman", 100000))
    except (TypeError, ValueError):
        min_wd = 100000
    return max(0, min(90, pct)), max(1000, min_wd)


def toman(user, n: int) -> str:
    s = f"{int(n):,}"
    if user.language == "fa":
        return s.replace(",", "٬").translate(_FA)
    return s


def num(user, n: int) -> str:
    return str(n).translate(_FA) if user.language == "fa" else str(n)


def L(user, fa, en=None, ru=None):
    return local(user, fa, en, ru)


def btn(text, data):
    return {"text": text, "callback_data": data}


def payment_toman(order, store: dict) -> int:
    """What the buyer actually paid, in Toman."""
    if order.currency == "IRR":
        return int(order.amount) // 10
    if order.currency == "XTR":
        return (int(order.amount) * max(1, int(store.get("coinsPerStar", 20)))
                * max(1, int(store.get("tomanPerCoin", 500))))
    return 0


def normalize_destination(text: str) -> Optional[tuple[str, str]]:
    """Validate a card number (16 digits, Luhn) or an Iranian IBAN
    (IR + 24 digits, mod-97). Returns (method, normalized) or None."""
    raw = re.sub(r"[\s\-_.]", "", (text or "").translate(_DIGITS)).upper()
    if re.fullmatch(r"\d{16}", raw):
        total = 0
        for i, ch in enumerate(reversed(raw)):
            d = int(ch)
            if i % 2:
                d = d * 2 - 9 if d > 4 else d * 2
            total += d
        return ("card", raw) if total % 10 == 0 else None
    if re.fullmatch(r"(IR)?\d{24}", raw):
        iban = raw if raw.startswith("IR") else "IR" + raw
        moved = iban[4:] + iban[:4]
        numeric = "".join(str(int(c, 36)) for c in moved)
        return ("sheba", iban) if int(numeric) % 97 == 1 else None
    return None


def mask(method: str, dest: str) -> str:
    if method == "card":
        return f"{dest[:4]}-{dest[4:6]}**-****-{dest[-4:]}"
    return f"{dest[:4]} **** **** {dest[-4:]}"


def seal(dest: str) -> str:
    return security.encrypt_field(dest, settings.encryption_key)


def unseal(token: str) -> str:
    try:
        return security.decrypt_field(token, settings.encryption_key)
    except Exception:  # noqa: BLE001 — key rotated / corrupted row
        return "—"


async def _lock_user(s, user_id: int):
    return (await s.execute(select(db.User).where(db.User.id == user_id)
                            .with_for_update())).scalar_one_or_none()


async def apply(s, user_id: int, amount: int, kind: str, key: Optional[str] = None,
                **fields) -> Optional[db.RefWalletTxn]:
    """Atomically move the Toman balance and append a ledger row. Idempotent
    on ``key`` (returns None when that key was already applied)."""
    if key:
        dup = (await s.execute(select(db.RefWalletTxn.id).where(
            db.RefWalletTxn.idempotency_key == key))).scalar_one_or_none()
        if dup:
            return None
    u = await _lock_user(s, user_id)
    if u is None:
        return None
    u.ref_balance = int(u.ref_balance or 0) + int(amount)
    if kind == "commission":
        u.ref_earned_total = int(u.ref_earned_total or 0) + int(amount)
    elif kind == "reversal":
        u.ref_earned_total = int(u.ref_earned_total or 0) + int(amount)  # amount < 0
    txn = db.RefWalletTxn(user_id=user_id, kind=kind, amount=int(amount),
                          balance_after=u.ref_balance, idempotency_key=key, **fields)
    s.add(txn)
    await s.flush()
    return txn


# ----------------------------------------------------- payment hooks ----
async def on_payment(s, order, payment) -> Optional[db.RefWalletTxn]:
    """Called inside the settlement transaction, right after the Payment row."""
    payer = await s.get(db.User, getattr(order, "buyer_id", None) or order.payer_id)
    if not payer or not payer.referred_by_id or payer.referred_by_id == payer.id:
        return None
    if not (await service.get_setting(s, "app")).get("enableReferralSystem", True):
        return None
    referrer = await s.get(db.User, payer.referred_by_id)
    if not referrer or referrer.status not in ("active", "banned"):
        return None
    ref = (await s.execute(select(db.Referral).where(
        db.Referral.referrer_id == referrer.id,
        db.Referral.referred_id == payer.id))).scalar_one_or_none()
    if ref is not None and ref.status in NON_EARNING:
        return None
    eco = await service.get_setting(s, "economy")
    pct, _ = config(eco)
    base = payment_toman(order, await service.get_setting(s, "store"))
    amount = base * pct // 100
    if pct <= 0 or amount <= 0:
        return None
    return await apply(s, referrer.id, amount, "commission", f"refc:{payment.id}",
                       referred_id=payer.id, payment_id=payment.id,
                       base_toman=base, percent=pct, note=f"خرید {payer.public_id}")


async def on_refund(s, payment) -> None:
    """Reverse the commission of a refunded purchase (once)."""
    txn = (await s.execute(select(db.RefWalletTxn).where(
        db.RefWalletTxn.idempotency_key == f"refc:{payment.id}"))).scalar_one_or_none()
    if not txn:
        return
    await apply(s, txn.user_id, -txn.amount, "reversal", f"refr:{payment.id}",
                referred_id=txn.referred_id, payment_id=payment.id,
                base_toman=txn.base_toman, percent=txn.percent, note="استرداد خرید")


async def notify_commission(charge: str) -> None:
    """After a successful settlement: tell the referrer they earned."""
    async with db.session_scope() as s:
        pay = (await s.execute(select(db.Payment).where(
            db.Payment.telegram_payment_charge_id == charge))).scalar_one_or_none()
        if not pay:
            return
        txn = (await s.execute(select(db.RefWalletTxn).where(
            db.RefWalletTxn.idempotency_key == f"refc:{pay.id}"))).scalar_one_or_none()
        if not txn:
            return
        referrer = await s.get(db.User, txn.user_id)
    if not referrer or referrer.status != "active" or referrer.bot_blocked:
        return
    await _say(referrer, L(
        referrer,
        f"🎉 یکی از دوستانی که دعوت کردی خرید کرد!\n"
        f"💰 {toman(referrer, txn.amount)} تومان ({num(referrer, txn.percent)}٪ خریدش) به درآمد دعوتت اضافه شد.\n"
        f"👛 موجودی درآمد دعوت: {toman(referrer, referrer.ref_balance)} تومان",
        f"🎉 Someone you invited made a purchase!\n"
        f"💰 {toman(referrer, txn.amount)} Toman ({txn.percent}% of it) was added to your referral earnings.\n"
        f"👛 Referral balance: {toman(referrer, referrer.ref_balance)} Toman",
        f"🎉 Приглашённый вами друг совершил покупку!\n"
        f"💰 {toman(referrer, txn.amount)} томанов ({txn.percent}%) добавлено к доходу.\n"
        f"👛 Баланс дохода: {toman(referrer, referrer.ref_balance)} томанов",
    ), [[btn(L(referrer, "💰 درآمد دعوت", "💰 Referral earnings", "💰 Доход"), "rw:home")]])


# ------------------------------------------------------------ stats ----
async def link_stats(s, user_id: int) -> dict:
    came = (await s.execute(select(func.count()).select_from(db.Referral).where(
        db.Referral.referrer_id == user_id))).scalar_one()
    registered = (await s.execute(
        select(func.count()).select_from(db.Referral)
        .join(db.User, db.User.id == db.Referral.referred_id)
        .where(db.Referral.referrer_id == user_id, db.User.age > 0,
               db.User.accepted_rules_at.is_not(None)))).scalar_one()
    rewarded = (await s.execute(select(func.count()).select_from(db.Referral).where(
        db.Referral.referrer_id == user_id, db.Referral.status == "rewarded"))).scalar_one()
    buyers = (await s.execute(select(func.count(func.distinct(db.RefWalletTxn.referred_id))).where(
        db.RefWalletTxn.user_id == user_id, db.RefWalletTxn.kind == "commission"))).scalar_one()
    return {"came": int(came), "registered": int(registered), "rewarded": int(rewarded),
            "buyers": int(buyers)}


async def stats_text(user) -> tuple[str, list]:
    """The counter block shown under the invite links."""
    async with db.session_scope() as s:
        st = await link_stats(s, user.id)
        u = await s.get(db.User, user.id)
        eco = await service.get_setting(s, "economy")
    pct, _ = config(eco)
    lines = [
        L(user, "📊 آمار لینک دعوت تو", "📊 Your invite link stats", "📊 Статистика ссылки"),
        L(user, f"👣 تا الان {num(user, st['came'])} نفر با لینک تو اومدن",
          f"👣 {st['came']} people have joined with your link so far",
          f"👣 По вашей ссылке пришли: {st['came']}"),
        L(user, f"✅ {num(user, st['registered'])} نفر ثبت‌نامشون رو کامل کردن",
          f"✅ {st['registered']} completed signup",
          f"✅ Завершили регистрацию: {st['registered']}"),
        L(user, f"🎁 {num(user, st['rewarded'])} دعوت موفق (پاداش سکه گرفتی)",
          f"🎁 {st['rewarded']} successful invites (coin reward received)",
          f"🎁 Успешных приглашений: {st['rewarded']}"),
    ]
    if pct > 0:
        lines += [
            "",
            L(user, f"💸 از هر خرید دوستانت {num(user, pct)}٪ به‌صورت تومان برای تو واریز می‌شه — برای همیشه!",
              f"💸 You earn {pct}% of every purchase your friends make — for life!",
              f"💸 Вы получаете {pct}% от каждой покупки друзей — навсегда!"),
            L(user, f"👛 درآمد دعوت: {toman(user, u.ref_balance)} تومان (مجموع: {toman(user, u.ref_earned_total)} تومان)",
              f"👛 Referral earnings: {toman(user, u.ref_balance)} Toman (total {toman(user, u.ref_earned_total)})",
              f"👛 Доход: {toman(user, u.ref_balance)} томанов (всего {toman(user, u.ref_earned_total)})"),
        ]
    rows = [[btn(L(user, "💰 درآمد دعوت و برداشت", "💰 Earnings & withdrawal", "💰 Доход и вывод"), "rw:home")]]
    return "\n".join(lines), rows


# ---------------------------------------------------------------- UI ----
async def _say(user, text, rows=None):
    from . import panels
    adp = RUNTIME.get(f"adapter_{user.platform}")
    if not adp:
        return
    try:
        await panels.send(adp, user.platform, user.platform_user_id, text,
                          keyboard=rows, kind="panel", chat_id=None)
    except PlatformError as exc:
        log.warning("ref wallet send failed to %s: %s", user.public_id, exc)


def _back(user):
    return [btn(L(user, "‹ دعوت دوستان", "‹ Invite friends", "‹ Приглашения"), "referral"),
            btn(L(user, "🏠 خانه", "🏠 Home", "🏠 Главное"), "back_home")]


async def show_home(user) -> None:
    async with db.session_scope() as s:
        u = await s.get(db.User, user.id)
        eco = await service.get_setting(s, "economy")
        store = await service.get_setting(s, "store")
        pending = (await s.execute(select(db.WithdrawalRequest).where(
            db.WithdrawalRequest.user_id == u.id,
            db.WithdrawalRequest.status == "pending"))).scalars().first()
        st = await link_stats(s, u.id)
    pct, min_wd = config(eco)
    rate = max(1, int(store.get("tomanPerCoin", 500)))
    bal = int(u.ref_balance or 0)
    lines = [
        L(user, "💰 درآمد دعوت", "💰 Referral earnings", "💰 Доход от приглашений"), "",
        L(user, f"👛 موجودی قابل برداشت: {toman(user, max(0, bal))} تومان",
          f"👛 Available: {toman(user, max(0, bal))} Toman", f"👛 Доступно: {toman(user, max(0, bal))} томанов"),
        L(user, f"📈 مجموع درآمد تا امروز: {toman(user, u.ref_earned_total)} تومان",
          f"📈 Total earned: {toman(user, u.ref_earned_total)} Toman",
          f"📈 Всего заработано: {toman(user, u.ref_earned_total)} томанов"),
        L(user, f"🛍 دوستانی که خرید کردن: {num(user, st['buyers'])} نفر",
          f"🛍 Friends who purchased: {st['buyers']}", f"🛍 Друзей с покупками: {st['buyers']}"),
        "",
        L(user, f"ℹ️ از هر خرید دوستانی که با لینک تو اومدن {num(user, pct)}٪ سهم توئه، برای همیشه. "
                f"حداقل برداشت نقدی {toman(user, min_wd)} تومانه؛ هر مبلغی رو هم می‌تونی همین حالا به سکه تبدیل کنی "
                f"(هر سکه {toman(user, rate)} تومان).",
          f"ℹ️ You get {pct}% of every purchase by friends who joined with your link, for life. "
          f"Minimum cash withdrawal is {toman(user, min_wd)} Toman; any amount can be converted to coins now "
          f"({toman(user, rate)} Toman per coin).",
          f"ℹ️ Вы получаете {pct}% от каждой покупки приглашённых, навсегда. "
          f"Минимальный вывод {toman(user, min_wd)} томанов; любую сумму можно обменять на монеты "
          f"({toman(user, rate)} томанов за монету)."),
    ]
    if bal < 0:
        lines.append(L(user, f"⚠️ به‌خاطر استرداد یک خرید، {toman(user, -bal)} تومان بدهی داری که از درآمدهای بعدی کسر می‌شه.",
                       f"⚠️ A refunded purchase left a {toman(user, -bal)} Toman debt; it is settled from future earnings.",
                       f"⚠️ Из-за возврата покупки долг {toman(user, -bal)} томанов; он спишется из будущего дохода."))
    rows = []
    if pending:
        lines += ["", L(user, f"⏳ درخواست برداشت {toman(user, pending.amount)} تومان به {pending.destination_mask} در حال بررسیه.",
                        f"⏳ Withdrawal of {toman(user, pending.amount)} Toman to {pending.destination_mask} is being processed.",
                        f"⏳ Вывод {toman(user, pending.amount)} томанов на {pending.destination_mask} в обработке.")]
        rows.append([btn(L(user, "❌ لغو درخواست برداشت", "❌ Cancel withdrawal", "❌ Отменить вывод"),
                         f"rw:wdcancel:{pending.id}")])
    else:
        rows.append([btn(L(user, "🏦 برداشت نقدی", "🏦 Cash withdrawal", "🏦 Вывести деньги"), "rw:wd")])
    if bal >= rate:
        rows.append([btn(L(user, "🪙 تبدیل به سکه", "🪙 Convert to coins", "🪙 Обменять на монеты"), "rw:conv")])
    rows.append([btn(L(user, "📜 ریز درآمدها", "📜 History", "📜 История"), "rw:hist")])
    rows.append(_back(user))
    await _say(user, "\n".join(lines), rows)


KIND_LABEL = {
    "commission": ("💸 سهم خرید دوست", "💸 Friend's purchase", "💸 Покупка друга"),
    "reversal": ("↩️ استرداد خرید", "↩️ Purchase refunded", "↩️ Возврат покупки"),
    "withdraw_hold": ("🏦 درخواست برداشت", "🏦 Withdrawal request", "🏦 Заявка на вывод"),
    "withdraw_release": ("🔁 برگشت برداشت", "🔁 Withdrawal returned", "🔁 Возврат вывода"),
    "convert": ("🪙 تبدیل به سکه", "🪙 Converted to coins", "🪙 Обмен на монеты"),
}


async def show_history(user) -> None:
    async with db.session_scope() as s:
        txns = list((await s.execute(select(db.RefWalletTxn).where(
            db.RefWalletTxn.user_id == user.id).order_by(db.RefWalletTxn.id.desc()).limit(15))).scalars())
    if not txns:
        text = L(user, "📜 هنوز درآمدی ثبت نشده. لینک دعوتت رو برای دوستات بفرست 🙂",
                 "📜 No earnings yet. Share your invite link with friends 🙂",
                 "📜 Пока нет дохода. Поделитесь ссылкой с друзьями 🙂")
    else:
        lines = [L(user, "📜 آخرین تراکنش‌های درآمد دعوت:", "📜 Latest referral wallet entries:",
                   "📜 Последние операции:"), ""]
        for t in txns:
            label = L(user, *KIND_LABEL.get(t.kind, (t.kind, t.kind, t.kind)))
            sign = "+" if t.amount > 0 else "−"
            day = service.tehran_day(t.created_at)
            lines.append(f"{label}: {sign}{toman(user, abs(t.amount))} · {day}")
        text = "\n".join(lines)
    await _say(user, text, [[btn(L(user, "‹ درآمد دعوت", "‹ Earnings", "‹ Доход"), "rw:home")]])


async def convert_prompt(user) -> None:
    async with db.session_scope() as s:
        u = await s.get(db.User, user.id)
        store = await service.get_setting(s, "store")
    rate = max(1, int(store.get("tomanPerCoin", 500)))
    coins = max(0, int(u.ref_balance or 0)) // rate
    if coins <= 0:
        await _say(user, L(user, f"برای تبدیل، حداقل {toman(user, rate)} تومان درآمد لازمه.",
                           f"You need at least {toman(user, rate)} Toman to convert.",
                           f"Нужно минимум {toman(user, rate)} томанов."),
                   [[btn(L(user, "‹ درآمد دعوت", "‹ Earnings", "‹ Доход"), "rw:home")]])
        return
    cost = coins * rate
    await _say(user, L(
        user,
        f"🪙 {toman(user, cost)} تومان از درآمد دعوتت به {num(user, coins)} سکه تبدیل بشه؟\n(هر سکه {toman(user, rate)} تومان؛ این کار برگشت‌پذیر نیست)",
        f"🪙 Convert {toman(user, cost)} Toman of your earnings into {coins} coins?\n({toman(user, rate)} Toman per coin; this can't be undone)",
        f"🪙 Обменять {toman(user, cost)} томанов на {coins} монет?\n({toman(user, rate)} томанов за монету; без возврата)",
    ), [[btn(L(user, f"✅ تبدیل به {num(user, coins)} سکه", f"✅ Convert to {coins} coins", f"✅ Обменять на {coins}"),
             f"rw:convok:{coins}:{rate}")],
        [btn(L(user, "‹ انصراف", "‹ Cancel", "‹ Отмена"), "rw:home")]])


async def convert(user, coins: int, rate: int) -> None:
    async with db.session_scope() as s:
        store = await service.get_setting(s, "store")
        cur_rate = max(1, int(store.get("tomanPerCoin", 500)))
        u = await _lock_user(s, user.id)
        cost = coins * rate
        if rate != cur_rate or coins <= 0 or int(u.ref_balance or 0) < cost:
            ok = False
        else:
            await apply(s, u.id, -cost, "convert", note=f"{coins} سکه")
            await service.credit(s, u, coins, "referral_convert", "تبدیل درآمد دعوت به سکه")
            ok = True
            balance = u.coin_balance
    if not ok:
        await _say(user, L(user, "این پیشنهاد دیگه معتبر نیست؛ دوباره امتحان کن.",
                           "This offer is no longer valid; please try again.",
                           "Предложение устарело; попробуйте снова."),
                   [[btn(L(user, "‹ درآمد دعوت", "‹ Earnings", "‹ Доход"), "rw:home")]])
        return
    await _say(user, L(user, f"✅ {num(user, coins)} سکه به کیف پولت اضافه شد. موجودی سکه: {num(user, balance)}",
                       f"✅ {coins} coins added. Coin balance: {balance}",
                       f"✅ Добавлено {coins} монет. Баланс: {balance}"),
               [[btn(L(user, "‹ درآمد دعوت", "‹ Earnings", "‹ Доход"), "rw:home")]])


async def withdraw_start(user) -> None:
    async with db.session_scope() as s:
        if await service.active_chat_for(s, user.id):
            in_chat = True
        else:
            in_chat = False
    if in_chat:
        # Card numbers / names typed during a chat could be relayed to the
        # partner by mistake — the cash-out form only runs outside a chat.
        await _say(user, L(user, "🏦 برای ثبت درخواست برداشت، اول گفتگوی فعلی‌ت رو تموم کن؛ بعد از منوی «درآمد دعوت» ادامه بده.",
                           "🏦 Please finish your current chat first, then continue from «Referral earnings».",
                           "🏦 Сначала завершите текущий чат, затем продолжите в «Доход»."),
                   [[btn(L(user, "‹ درآمد دعوت", "‹ Earnings", "‹ Доход"), "rw:home")]])
        return
    async with db.session_scope() as s:
        u = await s.get(db.User, user.id)
        eco = await service.get_setting(s, "economy")
        pending = (await s.execute(select(db.WithdrawalRequest.id).where(
            db.WithdrawalRequest.user_id == u.id,
            db.WithdrawalRequest.status == "pending"))).scalars().first()
        _, min_wd = config(eco)
        bal = int(u.ref_balance or 0)
        if pending:
            ok = "pending"
        elif bal < min_wd:
            ok = "low"
        else:
            u.state = {"step": "ref_wd_dest"}
            ok = "go"
    back = [[btn(L(user, "‹ درآمد دعوت", "‹ Earnings", "‹ Доход"), "rw:home")]]
    if ok == "pending":
        await show_home(user)
        return
    if ok == "low":
        await _say(user, L(
            user,
            f"🏦 حداقل مبلغ برداشت {toman(user, min_wd)} تومانه و موجودی فعلیت {toman(user, max(0, bal))} تومانه.\n"
            "با دعوت دوستای بیشتر زودتر به حداقل می‌رسی؛ یا همین حالا درآمدت رو به سکه تبدیل کن.",
            f"🏦 Minimum withdrawal is {toman(user, min_wd)} Toman; your balance is {toman(user, max(0, bal))}.\n"
            "Invite more friends, or convert your earnings to coins now.",
            f"🏦 Минимальный вывод {toman(user, min_wd)} томанов; ваш баланс {toman(user, max(0, bal))}.\n"
            "Пригласите больше друзей или обменяйте доход на монеты.",
        ), back)
        return
    await _say(user, L(
        user,
        f"🏦 برداشت کل موجودی ({toman(user, bal)} تومان)\n\n"
        "شماره کارت ۱۶ رقمی یا شماره شبا (با IR) رو بفرست 👇\nبرای انصراف: «لغو»",
        f"🏦 Withdraw your full balance ({toman(user, bal)} Toman)\n\n"
        "Send your 16-digit card number or IBAN (IR…) 👇\nType «cancel» to stop.",
        f"🏦 Вывод всего баланса ({toman(user, bal)} томанов)\n\n"
        "Отправьте номер карты (16 цифр) или IBAN (IR…) 👇\nДля отмены: «cancel».",
    ), back)


async def text_step(user, text: str) -> bool:
    """Handle ref_wd_* text steps. Returns True when consumed."""
    step = (user.state or {}).get("step")
    if step not in STEPS:
        return False
    back = [[btn(L(user, "‹ درآمد دعوت", "‹ Earnings", "‹ Доход"), "rw:home")]]
    if step == "ref_wd_dest":
        parsed = normalize_destination(text)
        if not parsed:
            await _say(user, L(user, "❌ شماره کارت یا شبا معتبر نیست. دوباره بفرست (۱۶ رقم کارت یا IR + ۲۴ رقم) یا «لغو».",
                               "❌ That card number / IBAN isn't valid. Send it again (16-digit card or IR + 24 digits) or «cancel».",
                               "❌ Неверный номер карты / IBAN. Отправьте снова или «cancel»."), back)
            return True
        method, dest = parsed
        async with db.session_scope() as s:
            u = await s.get(db.User, user.id)
            u.state = {"step": "ref_wd_name", "method": method, "dest": seal(dest),
                       "mask": mask(method, dest)}
        await _say(user, L(user, f"✅ {mask(method, dest)}\nحالا نام و نام خانوادگی صاحب حساب رو بفرست:",
                           f"✅ {mask(method, dest)}\nNow send the account holder's full name:",
                           f"✅ {mask(method, dest)}\nТеперь отправьте ФИО владельца счёта:"), back)
        return True
    name = " ".join((text or "").split())[:80]
    if len(name) < 3 or any(ch.isdigit() for ch in name.translate(_DIGITS)):
        await _say(user, L(user, "❌ نام صاحب حساب رو درست بفرست (بدون عدد).",
                           "❌ Please send a valid holder name (no digits).",
                           "❌ Укажите корректное имя (без цифр)."), back)
        return True
    async with db.session_scope() as s:
        u = await s.get(db.User, user.id)
        st = dict(u.state or {})
        st.update({"step": "ref_wd_confirm", "name": name})
        u.state = st
        bal = int(u.ref_balance or 0)
    await _say(user, L(
        user,
        f"🧾 تأیید درخواست برداشت\n\n💰 مبلغ: {toman(user, bal)} تومان (کل موجودی)\n"
        f"💳 مقصد: {st['mask']}\n👤 صاحب حساب: {name}\n\nواریز توسط پشتیبانی و معمولاً ظرف ۱ تا ۳ روز کاری انجام می‌شه.",
        f"🧾 Confirm withdrawal\n\n💰 Amount: {toman(user, bal)} Toman (full balance)\n"
        f"💳 To: {st['mask']}\n👤 Holder: {name}\n\nPaid by support, usually within 1–3 business days.",
        f"🧾 Подтвердите вывод\n\n💰 Сумма: {toman(user, bal)} томанов (весь баланс)\n"
        f"💳 Куда: {st['mask']}\n👤 Владелец: {name}\n\nВыплата обычно за 1–3 рабочих дня.",
    ), [[btn(L(user, "✅ ثبت درخواست", "✅ Submit", "✅ Отправить"), "rw:wdok")],
        [btn(L(user, "‹ انصراف", "‹ Cancel", "‹ Отмена"), "rw:home")]])
    return True


async def withdraw_confirm(user) -> None:
    async with db.session_scope() as s:
        u = await _lock_user(s, user.id)
        st = dict(u.state or {})
        eco = await service.get_setting(s, "economy")
        _, min_wd = config(eco)
        pending = (await s.execute(select(db.WithdrawalRequest.id).where(
            db.WithdrawalRequest.user_id == u.id,
            db.WithdrawalRequest.status == "pending"))).scalars().first()
        amount = int(u.ref_balance or 0)
        if st.get("step") != "ref_wd_confirm" or pending or amount < min_wd:
            u.state = None
            result = None
        else:
            req = db.WithdrawalRequest(user_id=u.id, amount=amount, method=st["method"],
                                       destination_enc=st["dest"], destination_mask=st["mask"],
                                       holder_name=st["name"])
            s.add(req)
            await s.flush()
            await apply(s, u.id, -amount, "withdraw_hold", f"rwh:{req.id}", withdrawal_id=req.id,
                        note=st["mask"])
            u.state = None
            await service.notify(s, "درخواست برداشت درآمد دعوت",
                                 f"{u.display_name} ({u.public_id}) — {amount:,} تومان به {st['mask']}",
                                 "warning", "/referral-earnings")
            result = req
    if not result:
        await _say(user, L(user, "این درخواست دیگه معتبر نیست؛ از منوی درآمد دعوت دوباره شروع کن.",
                           "This request is no longer valid; start again from the earnings menu.",
                           "Заявка устарела; начните заново из меню дохода."),
                   [[btn(L(user, "‹ درآمد دعوت", "‹ Earnings", "‹ Доход"), "rw:home")]])
        return
    await _say(user, L(user, f"✅ درخواست برداشت {toman(user, result.amount)} تومان ثبت شد. بعد از واریز خبرت می‌کنیم 🌟",
                       f"✅ Withdrawal of {toman(user, result.amount)} Toman submitted. We'll notify you once it's paid 🌟",
                       f"✅ Заявка на {toman(user, result.amount)} томанов принята. Мы сообщим о выплате 🌟"),
               [[btn(L(user, "‹ درآمد دعوت", "‹ Earnings", "‹ Доход"), "rw:home")]])


async def decide(req_id: int, status: str, actor: str, note: str = "", tracking: str = "",
                 by_user: bool = False, user_id: Optional[int] = None) -> Optional[db.WithdrawalRequest]:
    """pending → paid | rejected | cancelled. Rejected/cancelled releases the hold."""
    if status not in ("paid", "rejected", "cancelled"):
        raise ValueError("BAD_STATUS")
    async with db.session_scope() as s:
        req = (await s.execute(select(db.WithdrawalRequest).where(
            db.WithdrawalRequest.id == req_id).with_for_update())).scalar_one_or_none()
        if not req or req.status != "pending" or (user_id is not None and req.user_id != user_id):
            return None
        req.status = status
        req.admin_note = (note or "")[:300]
        req.tracking_code = (tracking or "")[:64]
        req.decided_by = actor[:64]
        req.decided_at = db.utcnow()
        if status in ("rejected", "cancelled"):
            await apply(s, req.user_id, req.amount, "withdraw_release", f"rwr:{req.id}",
                        withdrawal_id=req.id, note=status)
        target = await s.get(db.User, req.user_id)
    if target and not by_user:
        if status == "paid":
            text = L(target,
                     f"✅ برداشت {toman(target, req.amount)} تومان به {req.destination_mask} واریز شد."
                     + (f"\n🔖 کد پیگیری: {req.tracking_code}" if req.tracking_code else ""),
                     f"✅ Your withdrawal of {toman(target, req.amount)} Toman to {req.destination_mask} was paid."
                     + (f"\n🔖 Tracking: {req.tracking_code}" if req.tracking_code else ""),
                     f"✅ Вывод {toman(target, req.amount)} томанов на {req.destination_mask} выполнен."
                     + (f"\n🔖 Код: {req.tracking_code}" if req.tracking_code else ""))
        else:
            text = L(target,
                     f"❌ درخواست برداشت {toman(target, req.amount)} تومان رد شد و مبلغ به درآمد دعوتت برگشت."
                     + (f"\nدلیل: {req.admin_note}" if req.admin_note else ""),
                     f"❌ Your withdrawal of {toman(target, req.amount)} Toman was rejected; the amount is back in your balance."
                     + (f"\nReason: {req.admin_note}" if req.admin_note else ""),
                     f"❌ Вывод {toman(target, req.amount)} томанов отклонён; сумма возвращена."
                     + (f"\nПричина: {req.admin_note}" if req.admin_note else ""))
        await _say(target, text, [[btn(L(target, "💰 درآمد دعوت", "💰 Earnings", "💰 Доход"), "rw:home")]])
    return req


async def handle(user, data: str) -> None:
    parts = data.split(":")
    action = parts[1] if len(parts) > 1 else "home"
    if action != "wdok" and (user.state or {}).get("step") in STEPS + ("ref_wd_confirm",):
        async with db.session_scope() as s:
            u = await s.get(db.User, user.id)
            u.state = None
        # NB: never assign to the caller's (outer-session) user object here —
        # its later commit would overwrite the step set by withdraw_start().
    if action == "wd":
        await withdraw_start(user)
    elif action == "wdok":
        await withdraw_confirm(user)
    elif action == "wdcancel" and len(parts) == 3 and parts[2].isdigit():
        await decide(int(parts[2]), "cancelled", f"user:{user.public_id}", "لغو توسط کاربر",
                     by_user=True, user_id=user.id)
        await show_home(user)
    elif action == "conv":
        await convert_prompt(user)
    elif action == "convok" and len(parts) == 4 and parts[2].isdigit() and parts[3].isdigit():
        await convert(user, int(parts[2]), int(parts[3]))
    elif action == "hist":
        await show_history(user)
    else:
        await show_home(user)
