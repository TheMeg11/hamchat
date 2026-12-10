"""Historical refund reporting for retired products — DRY RUN ONLY.

Retired SKUs: the conversation-starter pack (``starters``) and topic links
(``links``).  Owner policy: historical retired-product purchases are
*classified and reported*, never refunded automatically.  No wallet balance,
entitlement or purchase status may be changed by this module, and no
refund transaction may be created.

Classification rules (conservative):

1. A purchase is ``refundable`` only with verifiable evidence — the immutable
   ``shop:<quote>`` coin debit that actually charged the wallet — and only
   when the charged amount equals the quoted price.
2. Pending/failed/unverified records, amount mismatches and purchases whose
   user is unavailable are reported as ``review`` (manual handling).
3. Purchases that already have a ``retired_refunds`` row are reported as
   ``already`` and left untouched.

``plan()`` is the only entry point; it is a pure read and creates no rows.
There is intentionally no execution function in this module.
"""
from __future__ import annotations

from sqlalchemy import select

from . import db

RETIRED_SKUS = ("starters", "links")


class RefundPlan:
    def __init__(self):
        self.refundable: list[dict] = []
        self.review: list[dict] = []
        self.already: int = 0
        self.total_coins: int = 0

    def as_dict(self) -> dict:
        return {
            "refundable_count": len(self.refundable),
            "refundable_coins": self.total_coins,
            "review_count": len(self.review),
            "already_refunded": self.already,
            "rows": self.refundable[:200],
            "review_rows": self.review[:200],
        }


async def _find_debit(session, quote) -> db.CoinTransaction | None:
    return (await session.execute(select(db.CoinTransaction).where(
        db.CoinTransaction.idempotency_key == f"shop:{quote.id}"))).scalar_one_or_none()


async def plan(session) -> RefundPlan:
    """Dry run: classify every historical purchase of a retired product."""
    out = RefundPlan()
    quotes = list((await session.execute(
        select(db.ShopQuote).where(db.ShopQuote.sku.in_(RETIRED_SKUS))
        .order_by(db.ShopQuote.created_at))).scalars())
    for q in quotes:
        done = (await session.execute(select(db.RetiredRefund).where(
            db.RetiredRefund.quote_id == q.id))).scalar_one_or_none()
        if done:
            out.already += 1
            continue
        if q.status not in ("paid", "delivered"):
            out.review.append({"quote": q.id, "sku": q.sku, "user": q.payer_id,
                               "reason": f"status:{q.status}"})
            continue
        debit = await _find_debit(session, q)
        if debit is None or debit.amount >= 0:
            out.review.append({"quote": q.id, "sku": q.sku, "user": q.payer_id,
                               "reason": "no_verified_charge"})
            continue
        charged = -debit.amount
        if charged != q.coins:
            out.review.append({"quote": q.id, "sku": q.sku, "user": q.payer_id,
                               "reason": "amount_mismatch",
                               "charged": charged, "quoted": q.coins})
            continue
        user = await session.get(db.User, q.payer_id)
        if user is None or user.status != "active":
            out.review.append({"quote": q.id, "sku": q.sku, "user": q.payer_id,
                               "reason": "user_unavailable"})
            continue
        out.refundable.append({"quote": q.id, "sku": q.sku, "user": q.payer_id,
                               "coins": charged})
        out.total_coins += charged
    return out
