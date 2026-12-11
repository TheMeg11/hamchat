"""Permanent purchasable name-emoji decoration sets (spec §26).

Ownership is stored as a permanent ``MemberGrant`` (``emoji_<set>`` with no
expiry) — separate from the *active* selection (``MemberProfile.name_emoji``),
so switching sets never destroys a purchased entitlement.  Purchases go
through the immutable invoice-order pipeline with REAL money: 1 Telegram Star
(XTR) or 1,000 Toman (Bale Rial) by default, configurable from the admin
panel.  Idempotent settlement is provided by the unique payment charge.
"""
from __future__ import annotations

from sqlalchemy import select

from . import db, service, fee_policy

# sku suffix -> (emoji pair, fa, en, ru)
SETS: dict[str, tuple] = {
    "leaves": ("🌿", "برگ‌ها", "Leaves", "Листья"),
    "candy": ("🍬", "شیرینی", "Candy", "Конфеты"),
    "teddy": ("🧸", "عروسک خرسی", "Teddy bear", "Мишка"),
}

OWNED_SKUS = {f"emoji_{key}": key for key in SETS}


class EmojiError(ValueError):
    pass


def set_name(user, key: str) -> str:
    emoji, fa, en, ru = SETS[key]
    return f"{emoji} " + {"fa": fa, "en": en, "ru": ru}.get(user.language, fa)


def wrap_name(profile, display_name: str) -> str:
    """Render a display name with the active set (empty set = untouched)."""
    key = (profile.name_emoji or "") if profile else ""
    if key in SETS:
        emoji = SETS[key][0]
        return f"{emoji} {display_name} {emoji}"
    return display_name


async def owned_sets(session, user_id: int) -> set[str]:
    # Ephemeral personal access, not a paid grant or a settlement. Removing the
    # configured owner ID immediately removes the free access.
    if await fee_policy.is_superadmin(session, user_id):
        return set(SETS)
    rows = (await session.execute(select(db.MemberGrant.sku).where(
        db.MemberGrant.user_id == user_id,
        db.MemberGrant.sku.in_(list(OWNED_SKUS))))).scalars()
    return {OWNED_SKUS[s] for s in rows}


async def price(session, user) -> dict:
    """Real-money price for one set: 1 Star or 1,000 Toman (configurable)."""
    cfg = await commerce_config(session)
    if user.platform == "telegram":
        return {"currency": "XTR", "amount": int(cfg["emojiStars"])}
    return {"currency": "IRR", "amount": int(cfg["emojiToman"]) * 10}


async def commerce_config(session) -> dict:
    from .commerce import config as _cfg, DEFAULTS
    full = await _cfg(session)
    return {"emojiStars": full.get("emojiStars", DEFAULTS["emojiStars"]),
            "emojiToman": full.get("emojiToman", DEFAULTS["emojiToman"])}


async def create_order(session, user, key: str) -> str:
    """Immutable invoice for one permanent emoji-set purchase."""
    from . import orders
    if key not in SETS:
        raise EmojiError("NOT_FOUND")
    if key in await owned_sets(session, user.id):
        raise EmojiError("OWNED")
    p = await price(session, user)
    return await orders.create(session, user, 1, p["amount"],
                               package_id=f"emoji:{key}")


async def grant_on_settle(session, order, charge: str) -> bool:
    """Settlement hook: grant permanent ownership exactly once."""
    if not (order.package_id or "").startswith("emoji:"):
        return False
    key = order.package_id.split(":", 1)[1]
    if key not in SETS:
        return False
    target_id = order.recipient_id
    existing = (await session.execute(select(db.MemberGrant).where(
        db.MemberGrant.user_id == target_id,
        db.MemberGrant.sku == f"emoji_{key}"))).scalar_one_or_none()
    if existing is None:
        session.add(db.MemberGrant(
            user_id=target_id, sku=f"emoji_{key}", purchase_id=f"emoji:{charge}"))
        await session.flush()
    profile = await session.get(db.MemberProfile, target_id)
    if profile is None:
        profile = db.MemberProfile(user_id=target_id)
        session.add(profile)
        await session.flush()
    if not profile.name_emoji:
        profile.name_emoji = key          # auto-activate the first purchase
    return True


async def select_set(session, user, key: str) -> None:
    """Activate an OWNED set, or clear the decoration with an empty key."""
    profile = await session.get(db.MemberProfile, user.id)
    if profile is None:
        profile = db.MemberProfile(user_id=user.id)
        session.add(profile)
        await session.flush()
    if not key:
        profile.name_emoji = ""
        return
    if key not in SETS:
        raise EmojiError("NOT_FOUND")
    if key not in await owned_sets(session, user.id):
        raise EmojiError("NOT_OWNED")
    profile.name_emoji = key
