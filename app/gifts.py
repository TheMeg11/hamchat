"""Visual gift catalog, gift history and gifted-coin purchases (overhaul v3).

Accounting rules (spec §6/§7):

* A visual gift becomes part of the recipient's *received* history only after
  successful delivery (``GiftEvent.status == "delivered"``).
* Failed deliveries refund exactly once (``shop-refund:<quote>`` idempotency).
* Gifted coins are bought with REAL money (Telegram Stars / Bale Rial) through
  the immutable invoice-order pipeline — never with the sender's wallet.
* The received-coin summary line is privacy-gated per recipient; the visual
  gift list/count is always visible.
"""
from __future__ import annotations

from datetime import timedelta

from sqlalchemy import func, select

from . import db, service

# sku -> (emoji, fa noun, en noun, ru noun) used in the lifetime popup summary.
VISUAL_GIFTS: dict[str, tuple] = {
    "rose":     ("🌹", "گل", "rose", "роза"),
    "heart":    ("❤️", "قلب", "heart", "сердечко"),
    "candy":    ("🍬", "شیرینی", "candy", "конфета"),
    "coffee":   ("☕", "قهوه", "coffee", "кофе"),
    "book":     ("📚", "کتاب", "book", "книга"),
    "cake":     ("🍰", "کیک", "cake", "торт"),
    "balloon":  ("🎈", "بادکنک", "balloon", "воздушный шар"),
    "bouquet":  ("💐", "دسته‌گل", "bouquet", "букет"),
    "teddy":    ("🧸", "عروسک خرسی", "teddy bear", "мишка"),
}

# Default coin prices.  Rose is exactly 5 and the teddy bear exactly 50 by
# product decision; the teddy bear must remain the most expensive gift and the
# admin panel enforces that rule on every price change.
DEFAULT_PRICES: dict[str, int] = {
    "rose": 5, "candy": 6, "heart": 7, "coffee": 8, "book": 10,
    "balloon": 12, "cake": 15, "bouquet": 25, "teddy": 50,
}

CATALOG_ORDER = ("rose", "heart", "candy", "coffee", "book", "cake",
                 "balloon", "bouquet", "teddy")

# Gifted-coin packages (real money -> coins for the partner).  These are the
# established packages; amounts stay configurable through the store rates.
GIFT_COIN_PACKAGES = (100, 300, 700, 1500)

TELEGRAM_LIMIT = 4096
BALE_LIMIT = 4000
POPUP_SAFE_LIMIT = 3600


class GiftError(ValueError):
    pass


def prices(config: dict) -> dict[str, int]:
    """Effective per-sku prices, validated.

    Price source is the admin "monetization" setting (flat sku keys), with an
    optional nested "visualGifts" override layer.  Every path runs through
    :func:`check_prices` so the catalog invariants hold everywhere.
    """
    overrides = dict(config.get("visualGifts") or {})
    out = dict(DEFAULT_PRICES)
    for sku in list(out):
        if sku in (config or {}) and config[sku] is not None:
            out[sku] = int(config[sku])
        if sku in overrides and overrides[sku] is not None:
            out[sku] = int(overrides[sku])
    check_prices(out)
    return out


def check_prices(cfg: dict[str, int]) -> None:
    """Catalog invariants (spec §8, admin-enforced):

    * the rose is exactly 5 coins;
    * the teddy bear is exactly 50 coins and the STRICT maximum — no gift may
      cost as much or more.
    """
    if int(cfg.get("rose", 0)) != 5:
        raise GiftError("ROSE_MUST_BE_5")
    teddy = int(cfg.get("teddy", 0))
    if teddy != 50:
        raise GiftError("TEDDY_MUST_BE_50")
    for sku, price in cfg.items():
        if sku == "teddy":
            continue
        if int(price) >= teddy:
            raise GiftError("TEDDY_MUST_BE_MAX")


def gift_name(user, sku: str) -> str:
    emoji, fa, en, ru = VISUAL_GIFTS[sku]
    return f"{emoji} " + {"fa": fa, "en": en, "ru": ru}.get(user.language, fa)


def catalog_rows(user, config: dict) -> list[dict]:
    cfg = prices(config)
    return [{"sku": sku, "name": gift_name(user, sku), "price": cfg[sku]}
            for sku in CATALOG_ORDER]


# --------------------------------------------------------- gift events ------
def _event_key_quote(quote_id: str) -> str:
    return f"gift:visual:{quote_id}"


async def record_purchase(session, quote) -> db.GiftEvent | None:
    """Create the pending GiftEvent for a paid visual gift (idempotent)."""
    if quote.sku not in VISUAL_GIFTS:
        return None
    existing = (await session.execute(select(db.GiftEvent).where(
        db.GiftEvent.idempotency_key == _event_key_quote(quote.id)))).scalar_one_or_none()
    if existing:
        return existing
    sender = await session.get(db.User, quote.payer_id)
    recipient = await session.get(db.User, quote.recipient_id)
    event = db.GiftEvent(
        kind="visual", sku=quote.sku, sender_id=quote.payer_id,
        recipient_id=quote.recipient_id,
        chat_id=(quote.detail or {}).get("chat"),
        coins=max(0, -(await session.scalar(select(db.CoinTransaction.amount).where(
            db.CoinTransaction.user_id == quote.payer_id,
            db.CoinTransaction.idempotency_key == f"shop:{quote.id}")) or 0)), status="pending",
        quote_id=quote.id,
        sender_platform=(sender.platform if sender else ""),
        recipient_platform=(recipient.platform if recipient else ""),
        idempotency_key=_event_key_quote(quote.id),
    )
    session.add(event)
    await session.flush()
    return event


async def mark_delivered(session, quote_id: str) -> None:
    ev = (await session.execute(select(db.GiftEvent).where(
        db.GiftEvent.idempotency_key == _event_key_quote(quote_id)))).scalar_one_or_none()
    if ev and ev.status != "delivered":
        ev.status = "delivered"
        ev.delivered_at = db.utcnow()


async def mark_refunded(session, quote_id: str) -> None:
    ev = (await session.execute(select(db.GiftEvent).where(
        db.GiftEvent.idempotency_key == _event_key_quote(quote_id)))).scalar_one_or_none()
    if ev and ev.status not in ("delivered", "refunded"):
        ev.status = "refunded"


async def record_coin_gift(session, *, sender_id: int, recipient_id: int,
                           coins: int, paid_amount: int, paid_currency: str,
                           charge: str) -> db.GiftEvent:
    """Gift-history row for a settled gifted-coin purchase (idempotent)."""
    key = f"gift:coins:{charge}"
    existing = (await session.execute(select(db.GiftEvent).where(
        db.GiftEvent.idempotency_key == key))).scalar_one_or_none()
    if existing:
        return existing
    sender = await session.get(db.User, sender_id)
    recipient = await session.get(db.User, recipient_id)
    ev = db.GiftEvent(
        kind="coins", sku="gift_coins", sender_id=sender_id,
        recipient_id=recipient_id, coins=coins,
        paid_amount=paid_amount, paid_currency=paid_currency,
        status="delivered", payment_charge=charge,
        sender_platform=(sender.platform if sender else ""),
        recipient_platform=(recipient.platform if recipient else ""),
        idempotency_key=key,
        delivered_at=db.utcnow(),
    )
    session.add(ev)
    await session.flush()
    return ev


# ------------------------------------------------------------- queries -------
async def received_visual_counts(session, user_id: int) -> dict[str, int]:
    rows = await session.execute(
        select(db.GiftEvent.sku, func.count()).where(
            db.GiftEvent.recipient_id == user_id,
            db.GiftEvent.kind == "visual",
            db.GiftEvent.status == "delivered",
        ).group_by(db.GiftEvent.sku))
    return {sku: int(n) for sku, n in rows}


async def received_visual_total(session, user_id: int) -> int:
    return int((await session.execute(
        select(func.count()).select_from(db.GiftEvent).where(
            db.GiftEvent.recipient_id == user_id,
            db.GiftEvent.kind == "visual",
            db.GiftEvent.status == "delivered"))).scalar_one())


async def received_coin_total(session, user_id: int) -> int:
    """Total coins received via gifts in this user's history (popup text)."""
    stmt = select(func.coalesce(func.sum(db.GiftEvent.coins), 0)).where(
        db.GiftEvent.recipient_id == user_id,
        db.GiftEvent.kind == "coins",
        db.GiftEvent.status == "delivered")
    return int((await session.execute(stmt)).scalar_one())


async def received_from_count(session, user_id: int, sender_id: int,
                              chat_id: int | None = None) -> int:
    """Gifts this user received from ``sender_id`` (spec §4: the
    per-conversation gift counter on the match card).  When ``chat_id`` is
    given, only gifts of that conversation are counted."""
    stmt = select(func.count()).select_from(db.GiftEvent).where(
        db.GiftEvent.recipient_id == user_id,
        db.GiftEvent.sender_id == sender_id,
        db.GiftEvent.status.in_(("pending", "delivered")))
    if chat_id:
        stmt = stmt.where(db.GiftEvent.chat_id == chat_id)
    return int((await session.execute(stmt)).scalar_one())


def _fa_num(n: int) -> str:
    return str(n).translate(str.maketrans("0123456789", "۰۱۲۳۴۵۶۷۸۹"))


async def popup_text(session, viewer, owner) -> str:
    """Lifetime received-gift popup; compact summaries respect length limits.

    The coin-summary line is omitted only when the owner disabled its display;
    the visual list and counter are always shown.
    """
    counts = await received_visual_counts(session, owner.id)
    lang = viewer.language
    if not counts:
        body = {"fa": "🎁 هنوز هدیه‌ای دریافت نکرده.",
                "en": "🎁 No gifts received yet.",
                "ru": "🎁 Подарков пока нет."}[lang]
    else:
        parts = []
        for sku in CATALOG_ORDER:
            n = counts.get(sku)
            if not n:
                continue
            emoji, fa, en, ru = VISUAL_GIFTS[sku]
            noun = {"fa": fa, "en": en, "ru": ru}[lang]
            num = _fa_num(n) if lang == "fa" else str(n)
            parts.append(f"{emoji} {num} {noun}")
        body = "، ".join(parts) if lang == "fa" else ", ".join(parts)
    coin_line = ""
    profile = await session.get(db.MemberProfile, owner.id)
    show_coins = profile is None or profile.show_coin_gifts
    if show_coins:
        total = await received_coin_total(session, owner.id)
        num = _fa_num(total) if lang == "fa" else str(total)
        coin_line = {
            "fa": f"🪙 این همچت {num} سکه کادو دریافت کرده است.",
            "en": f"🪙 This user has received {num} gifted coins.",
            "ru": f"🪙 Этот пользователь получил {num} подаренных монет.",
        }[lang]
    lines = [body]
    if coin_line:
        lines.append("")
        lines.append(coin_line)
    text = "\n".join(lines)
    # Never silently lose the required coin-summary line: if the full popup
    # exceeds the platform limit, shrink the visual part first.
    while len(text) > POPUP_SAFE_LIMIT:
        head = lines[0]
        cut = max(head.rfind("،"), head.rfind(","))
        if cut <= 0:
            break
        lines[0] = head[:cut]
        text = "\n".join(lines)
    if len(text) > POPUP_SAFE_LIMIT:
        keep = POPUP_SAFE_LIMIT - len(coin_line) - 2 if coin_line else POPUP_SAFE_LIMIT
        lines[0] = lines[0][:max(0, keep)]
        text = "\n".join(lines)
    return text


async def gift_list_text(session, viewer, owner) -> str:
    """v2.16: the 🎁 counter's LIST view — one row per gift type
    («هر نوع کادو در یک سطر»), instead of the compact popup summary."""
    counts = await received_visual_counts(session, owner.id)
    lang = viewer.language
    if not counts:
        return {"fa": "🎁 هنوز هدیه‌ای دریافت نکرده.",
                "en": "🎁 No gifts received yet.",
                "ru": "🎁 Подарков пока нет."}[lang]
    header = {"fa": "🎁 کادوهای دریافتی:",
              "en": "🎁 Received gifts:",
              "ru": "🎁 Полученные подарки:"}[lang]
    lines = [header]
    for sku in CATALOG_ORDER:
        n = counts.get(sku)
        if not n:
            continue
        emoji, fa, en, ru = VISUAL_GIFTS[sku]
        noun = {"fa": fa, "en": en, "ru": ru}[lang]
        num = _fa_num(n) if lang == "fa" else str(n)
        lines.append(f"{emoji} ×{num} {noun}")
    profile = await session.get(db.MemberProfile, owner.id)
    if profile is None or profile.show_coin_gifts:
        total = await received_coin_total(session, owner.id)
        num = _fa_num(total) if lang == "fa" else str(total)
        lines.append({"fa": f"🪙 {num} سکه",
                      "en": f"🪙 {num} coins",
                      "ru": f"🪙 {num} монет"}[lang])
    return "\n".join(lines)


async def history(session, user, direction: str, page: int = 0,
                  per_page: int = 8) -> tuple[list[dict], int]:
    """Paginated gift history for one user; ``direction`` is sent|received."""
    col = db.GiftEvent.sender_id if direction == "sent" else db.GiftEvent.recipient_id
    total = int((await session.execute(
        select(func.count()).select_from(db.GiftEvent).where(col == user.id)))
        .scalar_one())
    rows = list((await session.execute(
        select(db.GiftEvent).where(col == user.id)
        .order_by(db.GiftEvent.created_at.desc(), db.GiftEvent.id.desc())
        .offset(page * per_page).limit(per_page))).scalars())
    # The "other" side of each row: recipient for sent, sender for received.
    other_ids = {(e.recipient_id if direction == "sent" else e.sender_id) for e in rows}
    names = {}
    if other_ids:
        for u in (await session.execute(select(db.User).where(
                db.User.id.in_(other_ids)))).scalars():
            names[u.id] = u.display_name
    out = []
    for e in rows:
        other_id = e.recipient_id if direction == "sent" else e.sender_id
        out.append({
            "kind": e.kind,
            "sku": e.sku,
            "label": (gift_name(user, e.sku) if e.sku in VISUAL_GIFTS
                      else {"fa": "🪙 سکه کادو", "en": "🪙 Gifted coins",
                            "ru": "🪙 Подаренные монеты"}[user.language]),
            "other": names.get(other_id, {"fa": "همچت حذف‌شده", "en": "Deleted user",
                                          "ru": "Удалённый пользователь"}[user.language]),
            "coins": e.coins,
            "paid_amount": e.paid_amount,
            "paid_currency": e.paid_currency,
            "status": e.status,
            "at": e.created_at,
            "platform": e.recipient_platform if direction == "sent" else e.sender_platform,
        })
    return out, total


# ------------------------------------------------------- gifted coins -------
async def gift_coin_invoice(session, payer, recipient, coins: int) -> str:
    """Immutable invoice for gifting ``coins`` real-money coins to a partner.

    The recipient is fixed server-side (the current partner); the payer can
    never supply it through a callback.  Funded by Stars/Rial only.
    """
    from . import orders
    if coins not in GIFT_COIN_PACKAGES:
        raise GiftError("NOT_FOUND")
    store_cfg = await service.get_setting(session, "store")
    if payer.platform == "telegram":
        amount = service.coins_price_stars(store_cfg, coins)
    else:
        amount = service.coins_price_toman(store_cfg, coins) * 10  # IRR
    return await orders.create(session, payer, coins, amount,
                               recipient=recipient,
                               package_id=f"gift_coins:{coins}")


async def on_order_settled(session, order, charge: str) -> None:
    """Record the gift-history row when a gifted-coin invoice settles."""
    if not (order.package_id or "").startswith("gift_coins:"):
        return
    coins = order.coins
    await record_coin_gift(
        session, sender_id=order.buyer_id or order.payer_id,
        recipient_id=order.recipient_id, coins=coins,
        paid_amount=order.amount, paid_currency=order.currency, charge=charge)
