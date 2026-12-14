"""Read-only owner economic observability; virtual coins are never revenue."""

from datetime import datetime, timedelta
from sqlalchemy import select, func, case, or_
from . import db


def bounds(date_from, date_to):
    def parse(value):
        if not value:
            return None
        result = datetime.fromisoformat(value)
        if result.tzinfo:
            raise ValueError("Use a date or a timezone-free UTC timestamp")
        return result

    start, end = parse(date_from), parse(date_to)
    if end and len(date_to) == 10:
        end += timedelta(days=1)
    if start and end and start >= end:
        raise ValueError("Invalid date range")
    return start, end


def ledger_query(start=None, end=None, platform="", kind="", user_id=None):
    t, u = db.CoinTransaction, db.User
    q = select(t).join(u, u.id == t.user_id)
    if start:
        q = q.where(t.created_at >= start)
    if end:
        q = q.where(t.created_at < end)
    if platform:
        q = q.where(u.platform == platform)
    if kind:
        q = q.where(t.type == kind)
    if user_id:
        q = q.where(t.user_id == user_id)
    return q


async def report(s, start, end, platform, kind, user_id, page, page_size):
    t, u = db.CoinTransaction, db.User
    # Aggregate the complete filtered dataset, never a limited UI page.
    source = ledger_query(start, end, platform, kind, user_id).subquery()
    minted = func.coalesce(
        func.sum(case((source.c.amount > 0, source.c.amount), else_=0)), 0
    )
    spent = func.coalesce(
        func.sum(case((source.c.amount < 0, -source.c.amount), else_=0)), 0
    )
    totals = (
        await s.execute(
            select(
                func.count(), minted, spent, func.count(func.distinct(source.c.user_id))
            ).select_from(source)
        )
    ).one()
    groups = [
        dict(r)
        for r in (
            await s.execute(
                select(
                    source.c.type.label("type"),
                    func.count().label("count"),
                    minted.label("inflow"),
                    spent.label("outflow"),
                    func.sum(source.c.amount).label("net"),
                ).group_by(source.c.type)
            )
        ).mappings()
    ]
    daily = [
        dict(r)
        for r in (
            await s.execute(
                select(
                    func.date(source.c.created_at).label("day"),
                    minted.label("inflow"),
                    spent.label("outflow"),
                    func.count().label("count"),
                )
                .group_by(func.date(source.c.created_at))
                .order_by(func.date(source.c.created_at))
            )
        ).mappings()
    ]
    top = [
        dict(r)
        for r in (
            await s.execute(
                select(
                    source.c.user_id.label("userId"),
                    func.count().label("count"),
                    minted.label("inflow"),
                    spent.label("outflow"),
                )
                .group_by(source.c.user_id)
                .order_by(minted.desc(), source.c.user_id)
                .limit(20)
            )
        ).mappings()
    ]
    # All-time checks deliberately ignore date/type filters. Comparing only a
    # partial ledger to today's wallet would manufacture false leak alarms.
    ranked = select(
        t.id,
        t.user_id,
        t.balance_after,
        t.amount,
        func.row_number()
        .over(partition_by=t.user_id, order_by=t.id.desc())
        .label("rn"),
        func.lag(t.balance_after)
        .over(partition_by=t.user_id, order_by=t.id)
        .label("previous"),
    ).subquery()
    uq = select(u.id, u.display_name, u.coin_balance)
    if platform:
        uq = uq.where(u.platform == platform)
    if user_id:
        uq = uq.where(u.id == user_id)
    users = uq.subquery()
    wallets = (
        await s.execute(
            select(
                func.count(),
                func.coalesce(func.sum(users.c.coin_balance), 0),
                func.coalesce(
                    func.sum(case((users.c.coin_balance < 0, 1), else_=0)), 0
                ),
            )
        )
    ).one()
    mismatch = (
        select(
            users.c.id.label("userId"),
            users.c.display_name.label("name"),
            users.c.coin_balance.label("wallet"),
            ranked.c.balance_after.label("ledgerBalance"),
        )
        .join(ranked, (ranked.c.user_id == users.c.id) & (ranked.c.rn == 1))
        .where(users.c.coin_balance != ranked.c.balance_after)
    )
    mismatch_count = await s.scalar(
        select(func.count()).select_from(mismatch.subquery())
    )
    mismatches = [
        dict(r)
        for r in (await s.execute(mismatch.order_by(users.c.id).limit(100))).mappings()
    ]
    breaks = await s.scalar(
        select(func.count())
        .select_from(ranked)
        .join(users, users.c.id == ranked.c.user_id)
        .where(
            ranked.c.previous.is_not(None),
            ranked.c.previous + ranked.c.amount != ranked.c.balance_after,
        )
    )
    break_rows = [
        dict(r)
        for r in (
            await s.execute(
                select(
                    ranked.c.id.label("transactionId"),
                    ranked.c.user_id.label("userId"),
                    ranked.c.previous,
                    ranked.c.amount,
                    ranked.c.balance_after.label("balanceAfter"),
                )
                .join(users, users.c.id == ranked.c.user_id)
                .where(
                    ranked.c.previous.is_not(None),
                    ranked.c.previous + ranked.c.amount != ranked.c.balance_after,
                )
                .order_by(ranked.c.id.desc())
                .limit(100)
            )
        ).mappings()
    ]
    duplicate_q = (
        select(
            source.c.user_id.label("userId"),
            source.c.type,
            source.c.reference_id.label("reference"),
            func.count().label("count"),
        )
        .where(source.c.reference_id.is_not(None), source.c.reference_id != "")
        .group_by(source.c.user_id, source.c.type, source.c.reference_id)
        .having(func.count() > 1)
    )
    duplicates = [dict(r) for r in (await s.execute(duplicate_q.limit(100))).mappings()]
    missing = await s.scalar(
        select(func.count())
        .select_from(users)
        .where(
            ~select(t.id).where(t.user_id == users.c.id).exists(),
            users.c.coin_balance != 0,
        )
    )
    payment = select(
        db.Payment.currency,
        db.Payment.status,
        func.count().label("count"),
        func.sum(db.Payment.amount).label("amount"),
    ).join(u, db.Payment.user_id == u.id)
    if start:
        payment = payment.where(db.Payment.created_at >= start)
    if end:
        payment = payment.where(db.Payment.created_at < end)
    if platform:
        payment = payment.where(u.platform == platform)
    if user_id:
        payment = payment.where(u.id == user_id)
    payments = [
        dict(r)
        for r in (
            await s.execute(payment.group_by(db.Payment.currency, db.Payment.status))
        ).mappings()
    ]
    entries = list(
        await s.scalars(
            ledger_query(start, end, platform, kind, user_id)
            .order_by(t.id.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    )
    return {
        "totals": {
            "transactions": totals[0],
            "inflow": totals[1],
            "outflow": totals[2],
            "net": totals[1] - totals[2],
            "activeUsers": totals[3],
            "wallets": wallets[0],
            "walletCoins": wallets[1],
        },
        "groups": groups,
        "daily": daily,
        "topUsers": top,
        "payments": payments,
        "checks": {
            "scope": "all_time",
            "negativeWallets": wallets[2],
            "walletMismatches": mismatch_count,
            "ledgerChainBreaks": breaks,
            "unverifiedOpeningBalances": missing,
            "mismatches": mismatches,
            "chainBreakDetails": break_rows,
            "repeatedReferences": duplicates,
        },
        "transactions": [
            {
                "id": x.id,
                "userId": x.user_id,
                "type": x.type,
                "amount": x.amount,
                "balanceAfter": x.balance_after,
                "reference": x.reference_id,
                "description": x.description,
                "createdAt": x.created_at.isoformat(),
            }
            for x in entries
        ],
        "page": page,
        "pageSize": page_size,
        "total": totals[0],
        "notes": [
            "سکه درآمد نقدی نیست؛ ارزهای پرداخت هرگز با هم جمع نمی‌شوند.",
            "کنترل کیف پول و زنجیره تراکنش‌ها تمام‌زمان است؛ فیلتر نوع تراکنش روی پرداخت‌ها اعمال نمی‌شود.",
            "موجودی اولیه فاقد سند و شکست زنجیره نیازمند بررسی‌اند، نه اثبات نشتی یا تخلف.",
            "ورودی/خروجی شامل انتقال و بازپرداخت است؛ به معنی خلق/سوزاندن خالص سکه نیست.",
        ],
    }
