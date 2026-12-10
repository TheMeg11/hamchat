"""Friends menu, friendship invitation links and friend-link referrals (§15–§18).

Friendship links are REUSABLE and separate from the one-time game invites in
``game_hub``.  Opening a link never creates a friendship by itself — the
recipient must press explicit acceptance.  A first-time user entering through
an Add-Friend link keeps the referral context through signup (``users.pending
_friend_invite``); the inviter is only recorded when no inviter exists yet, and
the 50/50 coin reward fires through the existing referral pipeline after the
referred user's first qualifying anonymous conversation.
"""
from __future__ import annotations

import secrets

from sqlalchemy import delete, func, or_, select

from . import db, service

FRIENDS_PAGE = 10          # spec §15: max 10 friends per page, two-column rows
INVITE_TOKEN_BYTES = 12
MAX_ACCEPTS_PER_DAY = 20   # anti-spam on acceptance


class FriendError(ValueError):
    pass


# ------------------------------------------------------------ friend list ---
async def list_friends(session, user, page: int = 0, search: str = ""):
    """Paginated, server-side searched friend rows (only existing friends).

    ``search`` matches display name, public id or username — never users who
    are not already in the caller's friend list.
    """
    query = (
        select(db.User)
        .join(db.Friend, db.Friend.friend_id == db.User.id)
        .where(db.Friend.user_id == user.id, db.User.status == "active")
    )
    term = (search or "").strip()
    if term:
        like = f"%{term}%"
        query = query.where(or_(
            db.User.display_name.ilike(like),
            db.User.public_id.ilike(like),
            db.User.username.ilike(like),
        ))
    total = (await session.execute(
        select(func.count()).select_from(query.subquery()))).scalar_one()
    page = max(0, min(page, max(0, (int(total) - 1) // FRIENDS_PAGE)))
    rows = list((await session.execute(
        query.order_by(db.Friend.id.desc())
        .offset(page * FRIENDS_PAGE).limit(FRIENDS_PAGE))).scalars())
    return rows, int(total), page


async def is_friend(session, user_id: int, friend_id: int) -> bool:
    return (await session.execute(select(db.Friend.id).where(
        db.Friend.user_id == user_id,
        db.Friend.friend_id == friend_id))).scalar_one_or_none() is not None


async def add_friend(session, user_id: int, friend_id: int) -> bool:
    """One direction only; returns False if the row already exists."""
    if user_id == friend_id:
        raise FriendError("SELF")
    if await is_friend(session, user_id, friend_id):
        return False
    session.add(db.Friend(user_id=user_id, friend_id=friend_id))
    await session.flush()
    return True


async def remove_friend(session, user_id: int, friend_id: int) -> bool:
    """One-sided removal (spec §15): the other party keeps their entry."""
    res = await session.execute(delete(db.Friend).where(
        db.Friend.user_id == user_id, db.Friend.friend_id == friend_id))
    return bool(res.rowcount)


# ------------------------------------------------------ invitation links ----
async def get_or_create_invite(session, user) -> db.FriendshipInvite:
    """The user's stable friendship link.  Requesting it again NEVER rotates
    or invalidates an existing link (spec §16)."""
    row = (await session.execute(select(db.FriendshipInvite).where(
        db.FriendshipInvite.owner_id == user.id,
        db.FriendshipInvite.active.is_(True)))).scalars().first()
    if row:
        return row
    row = db.FriendshipInvite(
        token=secrets.token_hex(INVITE_TOKEN_BYTES), owner_id=user.id)
    session.add(row)
    await session.flush()
    return row


def invite_deep_link(user, token: str) -> str:
    from .bot import deep_link
    return deep_link(user, "fr" + token)


async def resolve_invite(session, token: str):
    """Validate an opened link; returns (invite, owner) or (None, None)."""
    if not token or not token.isascii() or not token.isalnum() or len(token) > 32:
        return None, None
    invite = (await session.execute(select(db.FriendshipInvite).where(
        db.FriendshipInvite.token == token,
        db.FriendshipInvite.active.is_(True)))).scalar_one_or_none()
    if not invite:
        return None, None
    owner = await session.get(db.User, invite.owner_id)
    if not owner or owner.status != "active":
        return None, None
    return invite, owner


async def accept_invite(session, viewer, token: str) -> str:
    """Explicit acceptance; both users are added to each other's lists.

    Returns: added | already | self | gone.  Idempotent for repeat presses.
    """
    from .limits import message_limiter
    invite, owner = await resolve_invite(session, token)
    if not invite or not owner:
        return "gone"
    if owner.id == viewer.id:
        return "self"
    if not message_limiter.allow(f"fraccept:{viewer.id}", MAX_ACCEPTS_PER_DAY, 86400):
        return "gone"
    already = await is_friend(session, viewer.id, owner.id)
    added_a = await add_friend(session, viewer.id, owner.id)
    added_b = await add_friend(session, owner.id, viewer.id)
    if added_a or added_b:
        invite.use_count += 1
    return "already" if already else "added"


# ------------------------------------------------------ referral linkage ----
async def attribute_referral(session, new_user, token: str) -> bool:
    """First-time entry through an Add-Friend link: record the inviter at most
    once, never overwriting an established inviter (spec §18)."""
    invite, owner = await resolve_invite(session, token)
    if not invite or not owner or owner.id == new_user.id:
        return False
    if new_user.referred_by_id:
        return False
    new_user.referred_by_id = owner.id
    new_user.pending_friend_invite = token
    return True


async def pending_at_signup(session, new_user, token: str) -> None:
    """Preserve the invitation context until registration completes."""
    if not token or new_user.referred_by_id:
        return
    new_user.pending_friend_invite = token


async def apply_pending_referral(session, user) -> bool:
    """Called once registration completes: resolve the preserved invite."""
    token = getattr(user, "pending_friend_invite", None)
    if not token or user.referred_by_id:
        return False
    invite, owner = await resolve_invite(session, token)
    if not invite or not owner or owner.id == user.id:
        return False
    user.referred_by_id = owner.id
    return True


async def record_reward(session, referred_id: int, inviter_id: int,
                        coins: int = 50, source: str = "friend_link") -> bool:
    """Idempotent reward-event row (unique per referred user)."""
    existing = (await session.execute(select(db.ReferralReward).where(
        db.ReferralReward.referred_id == referred_id))).scalar_one_or_none()
    if existing:
        return False
    session.add(db.ReferralReward(
        referred_id=referred_id, inviter_id=inviter_id,
        coins_per_party=coins, source=source))
    await session.flush()
    return True
