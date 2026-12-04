"""v2.13: Rial payment for Telegram users through the Bale bot.

Telegram has no Rial gateway, Bale's wallet does. A Telegram user picks a
coin package (or a custom amount) and gets a ONE-TIME link

    https://ble.ir/<bale bot>?start=xp<32 hex>          (valid 10 minutes)

Opening it in Bale shows ONLY the invoice. When it is paid the coins land on
the TELEGRAM account.

Security model (what an attacker controls: the token in the link, the Bale
account that opens it, the timing):
- 128-bit random token; only its SHA-256 is stored, so a database leak does
  not yield usable links.
- Coins, Rial amount and beneficiary are fixed SERVER-SIDE when the link is
  created; the deep link carries nothing but the token.
- Claiming is a single conditional UPDATE (unclaimed, not revoked, not
  expired) → exactly one Bale account can ever turn a link into an invoice,
  even when it is opened twice at the same moment.
- The invoice is an ordinary immutable InvoiceOrder: payer = that Bale
  account (pre_checkout and successful_payment must come from it), recipient
  = the Telegram account, amount + currency are checked on pre-checkout AND
  on settlement, and a charge id is credited at most once.
- Nobody can redirect the coins: the recipient comes from the link row,
  never from the Bale side. Someone else opening a leaked link can only pay
  FOR the Telegram user.
- One open link per Telegram user (a new link revokes the previous one) plus
  a creation rate limit, so links cannot be farmed.
"""
from __future__ import annotations

import hashlib
import logging
import re
import secrets
from datetime import timedelta
from typing import Optional

from sqlalchemy import select, update

from . import db, service
from .config import RUNTIME, settings
from .db import CrossPayLink, InvoiceOrder, StorePackage, User, session_scope, utcnow

log = logging.getLogger("hamchat.xpay")

TTL = timedelta(minutes=10)
PAYLOAD_RE = re.compile(r"xp([0-9a-f]{32})")


class XPayError(Exception):
    """code: unavailable | platform | rate | package | amount | account"""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def available(s) -> bool:
    """Rial-through-Bale is offered only when Bale payments really work."""
    app_cfg = await service.get_setting(s, "app")
    return bool(app_cfg.get("paymentsBaleEnabled", False) and settings.bale_provider_token
                and RUNTIME.get("adapter_bale") is not None
                and app_cfg.get("crossRialPayEnabled", True))


async def create_link(user: User, *, package_id: Optional[str] = None,
                      coins: Optional[int] = None) -> tuple[str, int, int]:
    """Create the one-time link for a TELEGRAM user. Returns (token, coins, toman)."""
    if user.platform != "telegram":
        raise XPayError("platform")
    from .limits import message_limiter
    if not message_limiter.allow(f"xpay:{user.id}", 6, 600):
        raise XPayError("rate")
    async with session_scope() as s:
        u = await s.get(User, user.id)
        if (not u or u.status != "active" or not u.accepted_rules_at
                or await service.active_ban(s, u)):
            raise XPayError("account")
        if not await available(s):
            raise XPayError("unavailable")
        store = await service.get_setting(s, "store")
        pkg_id = None
        if package_id is not None:
            pkg = await s.get(StorePackage, package_id)
            if (not pkg or not pkg.active or not pkg.bale_enabled
                    or package_id == "first_offer"):
                raise XPayError("package")
            coins, pkg_id = int(pkg.coins), pkg.id
        else:
            cmin = int(store.get("customMinCoins", 10))
            cmax = int(store.get("customMaxCoins", 5000))
            if type(coins) is not int or not cmin <= coins <= cmax:
                raise XPayError("amount")
        toman = int(service.coins_price_toman(store, coins))
        if not 1 <= coins <= 100000 or not 1 <= toman * 10 <= 2**31 - 1:
            raise XPayError("amount")
        # one open link per user — the previous one dies
        await s.execute(update(CrossPayLink).where(
            CrossPayLink.user_id == u.id, CrossPayLink.claimed_at.is_(None),
            CrossPayLink.revoked == False).values(revoked=True))  # noqa: E712
        token = secrets.token_hex(16)
        s.add(CrossPayLink(token_hash=token_hash(token), user_id=u.id, package_id=pkg_id,
                           coins=coins, amount=toman * 10, expires_at=utcnow() + TTL))
    return token, coins, toman


async def claim(payer: User, token: str) -> None:
    """Bale side of the link: turn it into an invoice — and show ONLY that."""
    from .bot import send
    from .i18n import tr
    from .platform import PlatformError, UnsupportedMethod
    if payer.platform != "bale" or not re.fullmatch(r"[0-9a-f]{32}", token or ""):
        await send(payer, "xpay_expired")
        return
    adp = RUNTIME.get("adapter_bale")
    now = utcnow()
    h = token_hash(token)
    async with session_scope() as s:
        res = await s.execute(update(CrossPayLink).where(
            CrossPayLink.token_hash == h, CrossPayLink.claimed_at.is_(None),
            CrossPayLink.revoked == False, CrossPayLink.expires_at > now)  # noqa: E712
            .values(claimed_at=now, claimed_by=payer.id))
        if res.rowcount != 1:
            await s.commit()
            await send(payer, "xpay_expired")
            return
        link = (await s.execute(select(CrossPayLink).where(CrossPayLink.token_hash == h))).scalar_one()
        buyer = await s.get(User, link.user_id)
        p = await s.get(User, payer.id)
        if p is not None and p.status == "deleted":   # left the bot earlier: back again
            p.status, p.deleted_at = "active", None
        if (adp is None or not buyer or buyer.status != "active" or buyer.platform != "telegram"
                or not p or p.status != "active" or not await available(s)):
            link.revoked = True
            await s.commit()
            await send(payer, "xpay_expired")
            return
        order = InvoiceOrder(id=secrets.token_urlsafe(24), platform="bale", payer_id=p.id,
                             recipient_id=buyer.id, buyer_id=buyer.id, package_id=link.package_id,
                             coins=link.coins, amount=link.amount, currency="IRR",
                             expires_at=now + TTL)
        s.add(order)
        link.order_id = order.id
        lang = p.language or "fa"
        coins, amount, buyer_pub = link.coins, link.amount, buyer.public_id
        order_id, link_id = order.id, link.id
    try:
        await adp.send_invoice(payer.platform_user_id,
                               tr(lang, "xpay_invoice_title", coins=coins),
                               tr(lang, "xpay_invoice_desc", account=buyer_pub),
                               "order:" + order_id,
                               [{"label": f"{coins} coins", "amount": amount}])
    except (PlatformError, UnsupportedMethod) as exc:
        # The invoice never reached the payer: give the link back (if still
        # inside its window) instead of burning it.
        log.warning("xpay invoice failed: %s", exc)
        async with session_scope() as s:
            await s.execute(update(CrossPayLink).where(CrossPayLink.id == link_id).values(
                claimed_at=None, claimed_by=None, order_id=None))
            o = await s.get(InvoiceOrder, order_id)
            if o is not None and o.paid_at is None:
                await s.delete(o)
        await send(payer, "pay_unavailable")


async def purge(s) -> None:
    """Housekeeping: drop links that can never be used again."""
    from sqlalchemy import delete
    await s.execute(delete(CrossPayLink).where(CrossPayLink.expires_at < utcnow() - timedelta(days=7),
                                               CrossPayLink.order_id.is_(None)))
