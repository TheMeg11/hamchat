"""Safe, auditable, resumable refunds for retired products (spec §23).

Retired SKUs: the conversation-starter pack (``starters``) and topic links
(``links``).  Policy — conservative and idempotent:

1. Only purchases with verifiable evidence (the immutable ``shop:<quote>``
   coin debit that actually charged the wallet) are refunded.
2. The refund is exactly the amount originally charged, in HamChat coins.
3. Pending/failed/unverified records are NEVER refunded automatically.
4. At most once per purchase — durable ``retired_refunds`` rows with unique
   quote ids and idempotency keys survive restarts, retries and crashes.
5. The retired entitlement is revoked with the refund (no refund + access).
6. Anything unreliable is left untouched and exposed as ``status=review``.

``plan()`` is the dry-run/report; ``execute()`` processes only verified rows.
"""
from __future__ import annotations

from sqlalchemy import select

from . import commerce, db, service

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
        out.refundable.append({"quote": q.id, "sku": q.sku, "user": q.payer_id,
                               "coins": charged})
        out.total_coins += charged
    return out


async def execute(session, actor: str = "system") -> dict:
    """Refund every verified purchase exactly once; resumable at any point."""
    result = {"refunded": 0, "coins": 0, "review": 0, "skipped": 0}
    plan_rows = await plan(session)
    for row in plan_rows.review:
        exists = (await session.execute(select(db.RetiredRefund).where(
            db.RetiredRefund.quote_id == row["quote"]))).scalar_one_or_none()
        if not exists and row.get("user"):
            session.add(db.RetiredRefund(
                user_id=row["user"], sku=row["sku"], quote_id=row["quote"],
                coins=0, status="review", reason=row["reason"],
                idempotency_key=f"retired-refund:{row['quote']}"))
        result["review"] += 1
    for row in plan_rows.refundable:
        quote_id = row["quote"]
        exists = (await session.execute(select(db.RetiredRefund).where(
            db.RetiredRefund.quote_id == quote_id))).scalar_one_or_none()
        if exists:
            result["skipped"] += 1
            continue
        user = await session.get(db.User, row["user"])
        if user is None or user.status != "active":
            session.add(db.RetiredRefund(
                user_id=row["user"], sku=row["sku"], quote_id=quote_id,
                coins=row["coins"], status="review", reason="user_unavailable",
                idempotency_key=f"retired-refund:{quote_id}"))
            result["review"] += 1
            continue
        users = await commerce.lock_users(session, [user.id])
        txn = await service.credit(
            session, users[user.id], row["coins"], "retired_refund",
            f"بازپرداخت محصول بازنشسته {row['sku']}",
            reference_id=quote_id,
            idempotency_key=f"retired-refund:{quote_id}")
        if txn is None:                       # impossible for a credit, but safe
            result["skipped"] += 1
            continue
        # Revoke the retired entitlement with the refund (§23.7/§23.8).
        grants = list((await session.execute(select(db.MemberGrant).where(
            db.MemberGrant.purchase_id == quote_id,
            db.MemberGrant.sku.in_(RETIRED_SKUS)))).scalars())
        for grant in grants:
            await session.delete(grant)
        q = await session.get(db.ShopQuote, quote_id)
        if q and q.status in ("paid", "delivered"):
            q.status = "refunded"
        session.add(db.RetiredRefund(
            user_id=user.id, sku=row["sku"], quote_id=quote_id,
            coins=row["coins"], status="refunded", reason=actor,
            idempotency_key=f"retired-refund:{quote_id}"))
        result["refunded"] += 1
        result["coins"] += row["coins"]
    return result
