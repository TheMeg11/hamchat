"""Server-side immutable invoice orders and idempotent settlement."""
import logging
import secrets
from datetime import timedelta
from sqlalchemy import select
from . import db, service


async def create(session, payer, coins, amount, recipient=None, package_id=None):
    if not 1 <= coins <= 100000 or not 1 <= amount <= 2**31 - 1:
        raise ValueError("INVALID_ORDER")
    order = db.InvoiceOrder(id=secrets.token_urlsafe(24), platform=payer.platform,
        payer_id=payer.id, recipient_id=(recipient or payer).id, package_id=package_id,
        coins=coins, amount=amount, currency="XTR" if payer.platform == "telegram" else "IRR",
        expires_at=db.utcnow() + timedelta(minutes=30))
    session.add(order)
    await session.flush()
    return "order:" + order.id


async def find(session, platform, event, check_expiry=True):
    payload = event.get("invoice_payload") or ""
    if not isinstance(payload, str) or not payload.startswith("order:"):
        return None
    order = (await session.execute(select(db.InvoiceOrder).where(
        db.InvoiceOrder.id == payload[6:]).with_for_update())).scalar_one_or_none()
    if not order or order.platform != platform:
        return None
    payer = await session.get(db.User, order.payer_id)
    if not payer or payer.status != "active" or payer.platform != platform:
        return None
    if str((event.get("from") or {}).get("id", "")) != payer.platform_user_id:
        return None
    currency = event.get("currency") or ("IRR" if platform == "bale" else "")
    if type(event.get("total_amount")) is not int or order.amount != event["total_amount"] or currency != order.currency:
        return None
    if check_expiry and order.package_id == "first_offer":
        # A first offer is not available after another completed purchase.
        previous = (await session.execute(select(db.Payment.id).where(db.Payment.user_id == order.payer_id).limit(1))).scalar_one_or_none()
        if previous:
            return None
    if check_expiry and (order.paid_at or order.expires_at < db.utcnow()):
        return None
    recipient = await session.get(db.User, order.recipient_id)
    if not recipient or recipient.status != "active":
        return None
    return order


async def settle(platform, msg):
    event = dict(msg.get("successful_payment") or {}, **{"from": msg.get("from") or {}})
    charge = event.get("telegram_payment_charge_id") or event.get("provider_payment_charge_id")
    if not isinstance(charge, str) or not 1 <= len(charge) <= 128:
        raise ValueError("INVALID_PAYMENT_CHARGE")
    async with db.session_scope() as s:
        # Settlement may arrive after order expiry; only PRE-checkout enforces expiry.
        order = await find(s, platform, event, check_expiry=False)
        if not order:
            raise ValueError("PAYMENT_REQUIRES_RECONCILIATION")
        existing = (await s.execute(select(db.Payment).where(
            db.Payment.telegram_payment_charge_id == charge))).scalar_one_or_none()
        if existing:
            if existing.invoice_payload != event["invoice_payload"]:
                raise ValueError("PAYMENT_CHARGE_CONFLICT")
            return None
        if order.paid_at:
            raise ValueError("ORDER_ALREADY_PAID")
        target = await s.get(db.User, order.recipient_id)
        order.paid_at = db.utcnow()
        # v2.13: a Rial payment made through Bale FOR a Telegram account is
        # that account's own purchase (not a gift): ledger, payment history
        # and referral commission belong to the buyer.
        own_purchase = order.recipient_id == (order.buyer_id or order.payer_id)
        payment = db.Payment(platform=platform, user_id=order.buyer_id or order.payer_id,
            package_id=order.package_id, coins=order.coins, amount=order.amount,
            currency=order.currency, status="succeeded", telegram_payment_charge_id=charge,
            provider_payment_charge_id=event.get("provider_payment_charge_id"),
            invoice_payload=event["invoice_payload"])
        s.add(payment)
        await s.flush()
        # v2.10: lifetime referral commission. Isolated in a SAVEPOINT — a
        # commission problem must never block crediting the buyer's coins.
        try:
            async with s.begin_nested():
                from . import ref_wallet
                await ref_wallet.on_payment(s, order, payment)
        except Exception:  # noqa: BLE001
            logging.getLogger("hamchat.orders").exception("referral commission failed for %s", charge)
        # Overhaul 2026-12-09: package-aware settlement.  Emoji-set orders
        # grant a permanent entitlement INSTEAD of crediting coins (their
        # coins field is a positive-amount placeholder required by the order
        # check constraint); every other order credits coins exactly once.
        emoji_granted = False
        try:
            async with s.begin_nested():
                from . import emoji_sets
                emoji_granted = await emoji_sets.grant_on_settle(s, order, charge)
        except Exception:  # noqa: BLE001
            logging.getLogger("hamchat.orders").exception(
                "emoji grant failed for %s", charge)
        if not emoji_granted:
            await service.credit(s, target, order.coins,
                "store_purchase" if own_purchase else "gift_received",
                ("خرید ریالی از بله" if order.buyer_id else "خرید سکه") if own_purchase else "هدیه ناشناس",
                reference_id=charge, idempotency_key=f"pay:{platform}:{charge}")
        # Overhaul 2026-12-09: a completed gifted-coin transaction belongs in
        # the gift history (spec §7.10).  Idempotent on the charge id.
        try:
            async with s.begin_nested():
                from . import gifts
                await gifts.on_order_settled(s, order, charge)
        except Exception:  # noqa: BLE001
            logging.getLogger("hamchat.orders").exception(
                "gift history record failed for %s", charge)
        return target, order.coins


async def grant_free(session, payer, coins, *, package_id=None, recipient=None):
    """v2.22: hand a coin package to the configured super admin for 0 money.

    The super admin's OWN top-ups and the coins they GIFT both cost nothing —
    and only theirs. The gate is `fee_policy.is_superadmin`, re-derived inside
    this function from the platform owner-id configuration on every call, so
    no callback payload, role, linked account or caller-supplied flag can
    reach it: an unrecognised payer simply gets `None` back and the caller
    carries on with the normal paid invoice (fail closed).

    Money side: nothing was paid, so NO `InvoiceOrder` is written (its CHECK
    requires amount > 0) and NO `Payment` is written either — a zero-amount
    payment would corrupt revenue and open a refund path for money that never
    existed. The grant is audited exactly where coins are: a `CoinTransaction`
    carrying a unique `free:` reference, plus the gift-history row when the
    coins are gifted.

    Returns ``(target, coins)`` when granted, ``None`` otherwise.
    """
    from . import fee_policy, gifts
    # Emoji sets are permanent entitlements, never coins: never short-circuit
    # them through this helper.
    if (package_id or "").startswith("emoji:"):
        return None
    if not 1 <= coins <= 100000:
        raise ValueError("INVALID_ORDER")
    if not await fee_policy.is_superadmin(session, payer.id):
        return None
    target = recipient or payer
    charge = "free:" + secrets.token_urlsafe(18)
    own = target.id == payer.id
    await service.credit(
        session, target, coins,
        "store_purchase" if own else "gift_received",
        "خرید سکه (رایگان — سوپر ادمین)" if own else "هدیه سکه (رایگان — سوپر ادمین)",
        reference_id=charge,
        idempotency_key=f"pay:{payer.platform}:{charge}")
    if not own:
        await gifts.record_coin_gift(
            session, sender_id=payer.id, recipient_id=target.id, coins=coins,
            paid_amount=0,
            paid_currency="XTR" if payer.platform == "telegram" else "IRR",
            charge=charge)
    return target, coins


class RefundError(Exception):
    def __init__(self, code, message):
        self.code=code
        super().__init__(message)


async def refund(payment_id, actor):
    """Reserve coins atomically, release DB locks before network, reconcile safely.

    Ambiguous gateway failures stay refund_pending. Never grant the reserved
    coins back automatically after a timeout (the gateway may have refunded).
    Retrying the same charge is safe; already-refunded responses are reconciled.
    """
    from .config import RUNTIME
    from .platform import PlatformError
    adp=RUNTIME.get("adapter_telegram")
    if not adp:
        raise RefundError("REFUND_UNAVAILABLE","بازوی تلگرام در دسترس نیست.")
    async with db.session_scope() as s:
        payment=(await s.execute(select(db.Payment).where(db.Payment.id==payment_id).with_for_update())).scalar_one_or_none()
        if not payment:
            raise RefundError("NOT_FOUND","پرداخت یافت نشد.")
        if payment.status=="refunded":
            return
        if payment.platform!="telegram":
            raise RefundError("BALE_REFUND_MANUAL","استرداد بله باید از کیف‌پول بله انجام شود.")
        if payment.status not in ("succeeded","refund_pending"):
            raise RefundError("NOT_REFUNDABLE","این پرداخت قابل استرداد نیست.")
        payer=await s.get(db.User,payment.user_id)
        if not payer or not payer.platform_user_id.isascii() or not payer.platform_user_id.isdigit():
            raise RefundError("MANUAL_REVIEW","حساب حذف شده است؛ استرداد به بررسی دستی نیاز دارد.")
        if payment.status=="succeeded":
            order=await s.get(db.InvoiceOrder,(payment.invoice_payload or "")[6:]) if (payment.invoice_payload or "").startswith("order:") else None
            recipient=await s.get(db.User,order.recipient_id if order else payer.id)
            if payment.coins > 0:
                txn=await service.debit(s,recipient,payment.coins,"purchase_refund","رزرو سکه برای استرداد خرید",
                    idempotency_key=f"refund-payment:{payment.id}")
                if txn is None:
                    raise RefundError("MANUAL_REVIEW","سکه‌ها مصرف شده‌اند؛ استرداد نیازمند بررسی دستی است.")
            payment.status="refund_pending"
            # v2.10: the referrer's commission on this purchase is reversed.
            from . import ref_wallet
            await ref_wallet.on_refund(s,payment)
        payer_id,charge=payer.platform_user_id,payment.telegram_payment_charge_id
    try:
        await adp.refund_payment(int(payer_id),charge)
    except PlatformError as exc:
        if "CHARGE_ALREADY_REFUNDED" not in exc.description.upper():
            async with db.session_scope() as s:
                await service.notify(s,"استرداد نیازمند بررسی",f"پرداخت #{payment_id} در وضعیت refund_pending است؛ نتیجه درگاه را تطبیق دهید.","critical","/payments")
            raise RefundError("REFUND_PENDING","نتیجهٔ درگاه قطعی نیست؛ وضعیت پرداخت را بررسی و همین استرداد را دوباره پیگیری کنید.") from exc
    async with db.session_scope() as s:
        payment=await s.get(db.Payment,payment_id)
        payment.status,payment.refunded_at,payment.refunded_by="refunded",db.utcnow(),actor
