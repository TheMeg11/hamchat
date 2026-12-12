"""Server-only fee exemptions. Never grants money, transferable coins or roles.

Only explicit platform-scoped bot OWNER IDs from server configuration qualify.
BotAdmin/WebAdmin roles, linked accounts, callback payloads and profile fields
are intentionally not consulted. Unknown operations fail closed (normal price).

v2.22: `message_cost` is deliberately NOT exempt. A chat message is charged to
everybody, the owner included, so the partner watching the wallet sees a real
deduction instead of an obviously-waived zero. The owner's supply of coins
comes from free coin top-ups instead — see `orders.grant_free`, which is a
separate, single-call-site money path and NOT a fee waiver (that is why it
does not live here).
"""
from sqlalchemy import and_, or_, select

from .config import settings
from .db import User

# Do not add monetary adjustments, transfers, refunds or payment settlement here.
# Do not re-add `message_cost`: a visible chat balance must actually move.
FREE_FEE_TYPES = frozenset({
    "gender_filter_cost", "name_change", "age_change",
    "game_entry", "reconnect_cost", "shop_purchase",
})
FREE_PRODUCTS = frozenset({"games", "theme_ocean", "theme_garden"})


def superadmin_clause():
    # Match canonical IDs on exactly their configured platform; never fall back
    # to backup/log destinations or web-panel identities. Empty config denies all.
    return and_(
        User.status == "active", User.bot_blocked.is_(False),
        or_(
            and_(User.platform == "telegram", User.platform_user_id.in_(
                [str(i) for i in settings.owner_telegram_ids if i > 0])),
            and_(User.platform == "bale", User.platform_user_id.in_(
                [str(i) for i in settings.owner_bale_ids if i > 0])),
        ),
    )


async def is_superadmin(session, user_id: int) -> bool:
    # Query persisted identity columns, not a detached/cached User or client flag.
    return (await session.scalar(select(User.id).where(
        User.id == user_id, superadmin_clause()))) is not None


async def fee_amount(session, user_id: int, amount: int, fee_type: str) -> int:
    if amount > 0 and fee_type in FREE_FEE_TYPES and await is_superadmin(session, user_id):
        return 0
    return amount
