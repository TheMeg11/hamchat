"""v2.10 admin API: referral earnings / cash-out requests + user message export."""
from __future__ import annotations

from urllib.parse import quote

from fastapi import APIRouter, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from . import db, ref_wallet, service
from .webadmin import ApiErr, _get_user, _ip, current_admin, iso, require

router = APIRouter(prefix="/api/admin/v1")


def _w(r: db.WithdrawalRequest, u: db.User | None) -> dict:
    return {"id": str(r.id), "userId": str(r.user_id),
            "userName": u.display_name if u else "?", "userPublicId": u.public_id if u else "",
            "platform": u.platform if u else "", "amount": r.amount, "method": r.method,
            "destinationMask": r.destination_mask, "holderName": r.holder_name,
            "status": r.status, "adminNote": r.admin_note or "", "trackingCode": r.tracking_code or "",
            "decidedBy": r.decided_by or "", "decidedAt": iso(r.decided_at), "createdAt": iso(r.created_at)}


@router.get("/referral-earnings")
async def referral_earnings(request: Request,
                            status: str = Query("pending", pattern="^(pending|paid|rejected|cancelled|all)$")):
    await require(request, "withdrawals.manage")
    async with db.session_scope() as s:
        q = select(db.WithdrawalRequest)
        if status != "all":
            q = q.where(db.WithdrawalRequest.status == status)
        rows = list((await s.execute(q.order_by(db.WithdrawalRequest.id.desc()).limit(300))).scalars())
        uids = {r.user_id for r in rows}
        top = list((await s.execute(select(db.User).where(db.User.ref_earned_total > 0)
                                    .order_by(db.User.ref_earned_total.desc()).limit(20))).scalars())
        people = {u.id: u for u in (await s.execute(select(db.User).where(
            db.User.id.in_(uids)))).scalars()} if uids else {}
        async def total(kind):
            return int((await s.execute(select(func.coalesce(func.sum(db.RefWalletTxn.amount), 0)).where(
                db.RefWalletTxn.kind == kind))).scalar_one())
        async def wsum(st):
            row = (await s.execute(select(func.count(), func.coalesce(func.sum(db.WithdrawalRequest.amount), 0))
                                   .where(db.WithdrawalRequest.status == st))).one()
            return {"count": int(row[0]), "amount": int(row[1])}
        eco = await service.get_setting(s, "economy")
        pct, min_wd = ref_wallet.config(eco)
        summary = {
            "commissionTotal": await total("commission"),
            "reversalTotal": -await total("reversal"),
            "convertedTotal": -await total("convert"),
            "outstanding": int((await s.execute(select(func.coalesce(func.sum(db.User.ref_balance), 0))
                                                .where(db.User.ref_balance > 0))).scalar_one()),
            "pending": await wsum("pending"), "paid": await wsum("paid"),
            "percent": pct, "minWithdraw": min_wd,
        }
        return {"summary": summary,
                "requests": [_w(r, people.get(r.user_id)) for r in rows],
                "topEarners": [{"id": str(u.id), "name": u.display_name, "publicId": u.public_id,
                                "earned": int(u.ref_earned_total or 0), "balance": int(u.ref_balance or 0),
                                "referrals": u.referral_count} for u in top]}


@router.get("/withdrawals/{wid}/destination")
async def withdrawal_destination(wid: int, request: Request):
    """Full card number / IBAN — revealed on demand and audited."""
    admin, _ = await require(request, "withdrawals.manage")
    async with db.session_scope() as s:
        r = await s.get(db.WithdrawalRequest, wid)
        if not r:
            raise ApiErr(404, "درخواست برداشت یافت نشد.", "NOT_FOUND")
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="withdrawal.destination_viewed",
                            module="economy", target_type="withdrawal", target_id=str(r.id),
                            ip=_ip(request))
        return {"destination": ref_wallet.unseal(r.destination_enc), "holderName": r.holder_name,
                "method": r.method}


class DecideBody(BaseModel):
    status: str = Field(pattern="^(paid|rejected)$")
    note: str = Field(default="", max_length=300)
    trackingCode: str = Field(default="", max_length=64)


@router.post("/withdrawals/{wid}/decide")
async def withdrawal_decide(wid: int, body: DecideBody, request: Request):
    admin, _ = await require(request, "withdrawals.manage")
    if body.status == "rejected" and not body.note.strip():
        raise ApiErr(422, "برای رد درخواست، دلیل را بنویسید.", "NOTE_REQUIRED")
    r = await ref_wallet.decide(wid, body.status, f"web:{admin.username}", body.note.strip(),
                                body.trackingCode.strip())
    if r is None:
        raise ApiErr(409, "این درخواست قبلاً بررسی شده یا وجود ندارد.", "NOT_PENDING")
    async with db.session_scope() as s:
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role,
                            action="withdrawal.paid" if body.status == "paid" else "withdrawal.rejected",
                            module="economy", target_type="withdrawal", target_id=str(wid),
                            ip=_ip(request),
                            details=f"{r.amount:,} تومان → {r.destination_mask}"
                                    + (f" | {body.note.strip()}" if body.note.strip() else "")
                                    + (f" | کد پیگیری {body.trackingCode.strip()}" if body.trackingCode.strip() else ""))
        u = await s.get(db.User, r.user_id)
        return _w(r, u)


@router.get("/users/{user_id}/messages-export")
async def export_user_messages(user_id: str, request: Request):
    """Full txt of every stored message of a user (both sides). Owner-level
    transcript access only, identical to the per-chat transcript rule; audited."""
    from . import message_export
    admin, _ = await current_admin(request)
    async with db.session_scope() as s:
        perms = await service.role_permissions(s, admin.role)
        if not (admin.role == "owner" and service.has_perm(admin.role, perms, "chats.view_all")):
            raise ApiErr(403, "دریافت پیام‌ها فقط با دسترسی «مشاهده همه چت‌ها» ممکن است.", "FORBIDDEN")
        u = await _get_user(s, user_id)
        filename, data, stats = await message_export.build(s, u, f"{admin.username} (web)")
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="users.messages_exported", module="users",
                            target_type="user", target_id=u.public_id, ip=_ip(request),
                            details=f"{stats['messages']} پیام در {stats['chats']} گفتگو — پنل وب")
    return Response(content=data, media_type="text/plain; charset=utf-8", headers={
        "Content-Disposition": f"attachment; filename=\"{filename}\"; filename*=UTF-8''{quote(filename)}",
        "Cache-Control": "no-store", "X-Export-Messages": str(stats["messages"]),
        "X-Export-Chats": str(stats["chats"])})
