"""Super Admin web API — implements docs/API_CONTRACT.md exactly (FastAPI)."""
from __future__ import annotations

import os
import asyncio
import re
import secrets
import time
import uuid
from datetime import timedelta
import logging
from typing import Optional, Annotated

from fastapi import APIRouter, HTTPException, Query, Request, Response, UploadFile, File
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select, or_, update

from . import backup as backup_mod
from . import db, security, service
from .config import RUNTIME, settings

log = logging.getLogger("hamchat.webadmin")
from .db import (AdminNotification, AllowlistPhrase, Appeal, AuditLog, Ban, BroadcastCampaign, Chat, ChatMessage, CoinTransaction, DailyClaim,
                 DictionaryWord, LoginChallenge, MediaType, Payment, QueueEntry, Referral,
                 Report, RolePermission, SecurityEvent, StorePackage, SupportMessage,
                 SupportTicket, User, ViolationLog, WebAdmin, WebSession, utcnow)

router = APIRouter(prefix="/api/admin/v1")


class ApiErr(HTTPException):
    """HTTPException carrying the frontend contract: detail (fa msg) + code."""
    def __init__(self, status_code: int, msg: str, code: str):
        self.detail = {"detail": msg, "code": code}
        super().__init__(status_code=status_code, detail=self.detail)



SESSION_COOKIE = "kanar_admin_session"
CSRF_HEADER = "X-CSRF-Token"
from .limits import login_limiter
_login_attempts = login_limiter.entries


def now_iso(dt) -> str:
    return dt.isoformat() + "Z" if dt and dt.tzinfo is None else (dt.isoformat() if dt else "")


def iso(dt) -> str:
    return dt.isoformat() + "Z" if dt else ""


# ------------------------------------------------------------ serialize ----
def app_user(u: User) -> dict:
    return {
        "id": str(u.id), "publicId": u.public_id, "displayName": u.display_name,
        "username": u.username or "", "platform": u.platform,
        "platformUserId": u.platform_user_id, "gender": u.gender, "age": u.age,
        # v2.3.3: age 0 = registration never completed (row created on the very
        # first message) — its own category instead of the bogus "13-17".
        "ageGroup": "incomplete" if u.age == 0 else ("13-17" if u.age < 18 else "18-60"),
        "city": u.city,
        "language": u.language,
        "status": {"banned": "temp_banned"}.get(u.status, u.status if u.status != "banned" else "temp_banned"),
        "online": (utcnow() - u.last_seen_at).total_seconds() < 300,
        "searching": False, "coinBalance": u.coin_balance, "totalChats": u.total_chats,
        "totalMessages": u.total_messages, "reportsReceived": u.reports_received,
        "reportsSent": u.reports_sent, "referralCount": u.referral_count,
        "registeredAt": iso(u.registered_at), "lastSeenAt": iso(u.last_seen_at),
        "banCount": u.ban_count, "botBlocked": bool(u.bot_blocked)}


def chat_media_url(chat_id, message_id) -> str:
    """One-shot URL of the bytes behind a stored chat message (v2.21).

    Keyed by message id — never by file_id — so the endpoint can check the
    same transcript permission as the messages API before it downloads
    anything from the platform.
    """
    return f"/api/admin/v1/chats/{chat_id}/messages/{message_id}/media"


def anon_media_url(message_id) -> str:
    return f"/api/admin/v1/anonymous-messages/{message_id}/media"


def _ban_status(u: User) -> str:
    # refine status using active bans
    return app_user(u)["status"]


def coin_txn(t: CoinTransaction, u: Optional[User]) -> dict:
    return {"id": str(t.id), "userId": str(t.user_id),
            "userDisplayName": (u.display_name if u else "?"), "platform": u.platform if u else "?",
            "type": t.type, "amount": t.amount, "balanceAfter": t.balance_after,
            "description": t.description, "referenceId": t.reference_id or "",
            "createdAt": iso(t.created_at)}


def chat_session(c: Chat, uas: dict[int, User], msgs: list[ChatMessage], has_report: bool,
                 report_id: Optional[int]) -> dict:
    def part(uid):
        u = uas[uid]
        return {"userId": str(uid), "publicId": u.public_id, "displayName": u.display_name,
                "platform": u.platform, "ageGroup": "13-17" if u.age < 18 else "18-60",
                "gender": u.gender}
    return {"id": str(c.id), "participants": [part(c.user_a_id), part(c.user_b_id)],
            "platforms": sorted({uas[c.user_a_id].platform, uas[c.user_b_id].platform}),
            "crossPlatform": c.cross_platform, "ageGroup": c.age_group, "kind": c.kind or "anon",
            "status": {"ended": "ended", "terminated": "terminated_by_mod"}.get(c.status, c.status),
            "messageCount": c.message_count, "hasReport": has_report,
            "reportId": str(report_id) if report_id else None,
            "startedAt": iso(c.started_at), "endedAt": iso(c.ended_at),
            "expiresAt": iso((c.started_at or utcnow()) + timedelta(days=30)),
            "messages": [{"id": str(m.id), "senderId": str(m.sender_id), "type": m.msg_type,
                          "text": m.text or "",
                          # v2.21: the FULL file_id (it used to be cut at 24
                          # chars, which made it useless — a super admin
                          # copies it out of the panel to inspect the file in
                          # the bot), plus the platform it belongs to and a
                          # one-shot streaming URL for the actual bytes.
                          "mediaMeta": ({"fileId": m.media_file_id or "",
                                         "platform": (uas.get(m.sender_id).platform
                                                      if uas.get(m.sender_id) else ""),
                                         "fileSizeKb": (m.media_size or 0) // 1024,
                                         "mimeType": m.mime or "",
                                         "mediaUrl": chat_media_url(m.chat_id, m.id)
                                         } if m.media_file_id else None),
                          "flagged": m.flagged, "flagReason": m.flag_reason or "",
                          "sentAt": iso(m.created_at)} for m in msgs]}


# ---------------------------------------------------------------- auth ----
async def current_admin(request: Request) -> tuple[WebAdmin, WebSession]:
    if getattr(request.state, "admin_session", None) is not None:
        return request.state.admin, request.state.admin_session
    sid = request.cookies.get(SESSION_COOKIE)
    if not sid:
        raise ApiErr(401, "نشست فعالی یافت نشد.", "UNAUTHENTICATED")
    async with db.session_scope() as s:
        sess = await s.get(WebSession, sid)
        if not sess or sess.revoked or sess.created_at <= utcnow() - timedelta(days=settings.session_days):
            raise ApiErr(401, "نشست منقضی شده است.", "UNAUTHENTICATED")
        admin = await s.get(WebAdmin, sess.admin_id)
        if not admin or admin.status != "active":
            raise ApiErr(401, "حساب مدیر غیرفعال است.", "ADMIN_SUSPENDED")
        if sess.last_active_at < utcnow() - timedelta(minutes=5):
            sess.last_active_at = utcnow()
        request.state.admin_session = sess
        request.state.admin = admin
        return admin, sess


async def require(request: Request, perm: str) -> tuple[WebAdmin, WebSession]:
    admin, sess = await current_admin(request)
    from .db import session_scope
    async with session_scope() as s:
        perms = await service.role_permissions(s, admin.role)
    if not service.has_perm(admin.role, perms, perm):
        raise ApiErr(403, "دسترسی لازم برای این عملیات را ندارید.", "FORBIDDEN")
    return admin, sess


async def require_owner(request: Request) -> WebAdmin:
    admin, _ = await current_admin(request)
    if admin.role != "owner":
        raise ApiErr(403, "فقط مالک سیستم (Owner) مجاز است.", "OWNER_ONLY")
    return admin


def admin_out(a: WebAdmin, perms: list) -> dict:
    labels = {"owner": "مالک سیستم", "senior_admin": "مدیر ارشد",
              "moderator": "ناظر", "support": "پشتیبان"}
    return {"id": str(a.id), "username": a.username, "fullName": a.full_name,
            "email": a.email, "role": a.role, "roleLabel": labels.get(a.role, a.role),
            "permissions": ["*"] if a.role == "owner" else perms,
            "totpEnabled": False, "mustChangePassword": a.must_change_password,
            "status": a.status, "lastLoginAt": iso(a.last_login_at),
            "lastLoginIp": a.last_login_ip or "—", "createdAt": iso(a.created_at)}


def _ip(request: Request) -> str:
    from .limits import client_ip
    return client_ip(request)


def _rate_limited(key: str) -> bool:
    from .limits import login_limiter
    return not login_limiter.available(key, 6, 300)


def _record_fail(key: str):
    from .limits import login_limiter
    login_limiter.hit(key, 300)


async def _security_event(**kw):
    # Separate transaction: expected HTTP errors roll back the caller's session.
    async with db.session_scope() as s:
        s.add(SecurityEvent(**kw))


class LoginBody(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=512)


class ChangePwdBody(BaseModel):
    challengeId: str = Field(max_length=64)
    currentPassword: str = Field(max_length=512)
    newPassword: str = Field(min_length=10, max_length=512)


async def _new_session(admin_id: int, request: Request) -> str:
    sid = secrets.token_urlsafe(32)
    ua = request.headers.get("user-agent", "")[:250]
    device = "مرورگر ناشناس"
    m = re.search(r"\(([^)]+)\)", ua)
    if m:
        device = m.group(1)[:60]
    if "Mobile" in ua or "Android" in ua:
        device = "موبایل — " + device
    async with db.session_scope() as s:
        s.add(WebSession(id=sid, admin_id=admin_id, ip=_ip(request), user_agent=ua, device=device))
    return sid


def _set_session_cookie(response: Response, sid: str):
    # v2.4: 30-day trusted-device cookie — the admin's device/browser survives
    # deploys (sessions live in Postgres; the CSRF token is now stateless too).
    response.set_cookie(SESSION_COOKIE, sid, httponly=True, samesite="lax",
                        secure=settings.cookie_secure or settings.production or settings.public_url.startswith("https://"),
                        max_age=settings.session_days * 24 * 3600,
                        path="/")


async def _authed_response(admin: WebAdmin, request: Request,
                           extra: Optional[dict] = None) -> JSONResponse:
    sid = await _new_session(admin.id, request)
    perms = []
    async with db.session_scope() as s:
        perms = await service.role_permissions(s, admin.role)
        await s.execute(update(WebAdmin).where(WebAdmin.id == admin.id).values(
            last_login_at=utcnow(), last_login_ip=_ip(request)))
        s.add(SecurityEvent(type="login_success", severity="info", admin_username=admin.username,
                            ip_address=_ip(request),
                            user_agent=request.headers.get("user-agent", "")[:250],
                            message="ورود موفق مدیر به پنل وب"))
    # v2.4: stateless CSRF derived from the session id — valid across restarts
    csrf = security.csrf_token(sid, settings.webhook_secret)
    body = {"status": "authenticated", "admin": admin_out(admin, perms)}
    if extra:
        body.update(extra)
    resp = JSONResponse(body)
    _set_session_cookie(resp, sid)
    resp.headers[CSRF_HEADER] = csrf
    return resp


def _check_csrf(request: Request, sess: WebSession):
    if request.method in ("GET", "HEAD", "OPTIONS"):
        return
    token = request.headers.get(CSRF_HEADER)
    expected = security.csrf_token(sess.id, settings.webhook_secret)
    if not token or not secrets.compare_digest(token.encode(), expected.encode()):
        raise ApiErr(403, "توکن CSRF نامعتبر است. صفحه را رفرش کنید.", "CSRF")


@router.post("/auth/login")
async def login(body: LoginBody, request: Request):
    ip = _ip(request)
    account_key = "account:" + body.username.strip().lower()
    if _rate_limited(ip) or _rate_limited(account_key):
        raise ApiErr(429, "تلاش‌های ناموفق زیاد؛ ۵ دقیقه صبر کنید.", "RATE_LIMITED")
    async with db.session_scope() as s:
        res = await s.execute(select(WebAdmin).where(
            WebAdmin.username == body.username.strip().lower()))
        admin = res.scalar_one_or_none()
        if not admin or not await security.password_work(security.verify_password, admin.password_hash, body.password):
            _record_fail(ip)
            _record_fail(account_key)
            await _security_event(type="login_failed", severity="warning",
                                admin_username=body.username[:40], ip_address=ip,
                                user_agent=request.headers.get("user-agent", "")[:250],
                                message="تلاش ورود ناموفق")
            raise ApiErr(401, "نام کاربری یا رمز عبور نامعتبر است.", "INVALID_CREDENTIALS")
        if admin.status != "active":
            raise ApiErr(403, "حساب کاربری این مدیر مسدود شده است.", "ADMIN_SUSPENDED")
        if admin.must_change_password:
            ch = str(uuid.uuid4())
            s.add(LoginChallenge(id=ch, admin_id=admin.id, stage="password",
                                 expires_at=utcnow() + timedelta(minutes=10)))
            return {"status": "password_change_required", "challengeId": ch}
        # v2.3: two-factor (TOTP) login removed by product decision —
        # username + password is the only credential pair.
        return await _authed_response(admin, request)


@router.post("/auth/change-initial-password")
async def change_initial_password(body: ChangePwdBody, request: Request):
    if len(body.newPassword) < 10:
        raise ApiErr(400, "رمز جدید باید حداقل ۱۰ کاراکتر باشد.", "WEAK_PASSWORD")
    key = "challenge:" + _ip(request)
    if _rate_limited(key):
        raise ApiErr(429, "تلاش‌های زیاد؛ چند دقیقه صبر کنید.", "RATE_LIMITED")
    _record_fail(key)
    async with db.session_scope() as s:
        ch = (await s.execute(select(LoginChallenge).where(
            LoginChallenge.id == body.challengeId).with_for_update())).scalar_one_or_none()
        if not ch or ch.expires_at < utcnow() or ch.stage != "password":
            raise ApiErr(400, "چالش نامعتبر یا منقضی است.", "INVALID_CHALLENGE")
        admin = await s.get(WebAdmin, ch.admin_id)
        if not admin or admin.status != "active" or not await security.password_work(security.verify_password, admin.password_hash, body.currentPassword):
            raise ApiErr(400, "رمز فعلی نادرست است.", "INVALID_CREDENTIALS")
        admin.password_hash = await security.password_work(security.hash_password, body.newPassword)
        admin.must_change_password = False
        await s.delete(ch)
        await s.execute(update(WebSession).where(WebSession.admin_id == admin.id).values(revoked=True))
        s.add(SecurityEvent(type="password_changed", severity="info",
                            admin_username=admin.username, ip_address=_ip(request),
                            user_agent="", message="تغییر رمز اولیه انجام شد"))
    return await _authed_response(admin, request)


class PasswordBody(BaseModel):
    currentPassword: str = Field(min_length=1, max_length=512)
    newPassword: str = Field(min_length=10, max_length=512)


@router.post("/auth/change-password")
async def change_password(body: PasswordBody, request: Request):
    admin, _ = await current_admin(request)
    key = f"password:{admin.id}"
    if _rate_limited(key):
        raise ApiErr(429,"تلاش‌های زیاد؛ چند دقیقه صبر کنید.","RATE_LIMITED")
    _record_fail(key)
    if not await security.password_work(security.verify_password,admin.password_hash,body.currentPassword):
        raise ApiErr(403,"رمز فعلی صحیح نیست.","INVALID_CREDENTIALS")
    password_hash = await security.password_work(security.hash_password,body.newPassword)
    async with db.session_scope() as s:
        # Serialize password rotations so a stale password can't win a race.
        current = (await s.execute(select(WebAdmin).where(WebAdmin.id==admin.id).with_for_update())).scalar_one()
        if current.password_hash != admin.password_hash:
            raise ApiErr(409,"رمز تغییر کرده است؛ دوباره تلاش کنید.","PASSWORD_CHANGED")
        current.password_hash = password_hash
        current.must_change_password = False
        await s.execute(update(WebSession).where(WebSession.admin_id==admin.id).values(revoked=True))
        s.add(SecurityEvent(type="password_changed",severity="info",admin_username=admin.username,
            ip_address=_ip(request),user_agent="",message="رمز تغییر کرد و نشست‌های قبلی باطل شدند"))
    return await _authed_response(current,request)


@router.get("/auth/me")
async def me(request: Request):
    admin, _ = await current_admin(request)
    async with db.session_scope() as s:
        perms = await service.role_permissions(s, admin.role)
    return admin_out(admin, perms)


# v2.3.1: explicit stubs for the retired TOTP endpoints — the prebuilt panel
# bundle still references them; returning a clean Persian error beats a 404.
_TOTP_REMOVED = ("احراز دومرحله‌ای (TOTP) از نسخه ۲.۳ حذف شده است؛ "
                 "ورود فقط با نام کاربری و رمز عبور انجام می‌شود.")


@router.post("/auth/verify-totp")
async def verify_totp_removed(request: Request):
    await current_admin(request)
    raise ApiErr(410, _TOTP_REMOVED, "TOTP_REMOVED")


@router.post("/auth/totp/enroll/confirm")
async def totp_enroll_removed(request: Request):
    await current_admin(request)
    raise ApiErr(410, _TOTP_REMOVED, "TOTP_REMOVED")


@router.post("/auth/logout")
async def logout(request: Request, response: Response):
    sid = request.cookies.get(SESSION_COOKIE)
    if sid:
        async with db.session_scope() as s:
            sess = await s.get(WebSession, sid)
            if sess:
                sess.revoked = True
    response = Response(status_code=204)
    response.delete_cookie(SESSION_COOKIE, path="/")
    return response


@router.get("/auth/sessions")
async def list_sessions(request: Request):
    admin, sess = await current_admin(request)
    async with db.session_scope() as s:
        rows = (await s.execute(select(WebSession).where(
            WebSession.admin_id == admin.id, WebSession.revoked == False))).scalars()  # noqa
        return [{"id": r.id, "device": r.device or "مرورگر", "ip": r.ip or "—",
                 "location": "نامشخص", "createdAt": iso(r.created_at),
                 "lastActiveAt": iso(r.last_active_at), "current": r.id == sess.id}
                for r in rows]


@router.delete("/auth/sessions/{session_id}")
async def revoke_session(session_id: str, request: Request):
    admin, _ = await current_admin(request)
    async with db.session_scope() as s:
        sess = await s.get(WebSession, session_id)
        if not sess or sess.admin_id != admin.id:
            raise ApiErr(404, "نشست یافت نشد.", "NOT_FOUND")
        sess.revoked = True
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="session.revoked", module="security",
                            target_type="session", target_id=session_id,
                            ip=_ip(request), details="لغو نشست از راه دور")
    return Response(status_code=204)


# ----------------------------------------------------------- dashboard ----
@router.get("/dashboard/metrics")
async def dashboard_metrics(request: Request, period: str = Query("24h", alias="range"),
                            platform: str = "all"):
    # v2.3.1: `range` param shadowed the builtin and crashed the endpoint (500)
    await require(request, "dashboard.view")
    day_from = {"24h": 1, "7d": 7, "30d": 30}.get(period, 1)
    async with db.session_scope() as s:
        base = select(func.count(User.id)).where(User.status != "deleted")
        if platform != "all":
            base = base.where(User.platform == platform)
        total = (await s.execute(base)).scalar()
        # v2.3.3: incomplete signups — age 0 means the birthdate step was never
        # reached (row is created on the user's very first message). These stay
        # inside totalUsers; this is only an extra breakdown, not a separate
        # exclusion.
        inc_base = select(func.count(User.id)).where(User.age == 0,
                                                     User.status != "deleted")
        if platform != "all":
            inc_base = inc_base.where(User.platform == platform)
        incomplete = (await s.execute(inc_base)).scalar()
        tg = (await s.execute(select(func.count(User.id)).where(User.platform == "telegram"))).scalar()
        bal = (await s.execute(select(func.count(User.id)).where(User.platform == "bale"))).scalar()
        online = (await s.execute(select(func.count(User.id)).where(
            User.status == "active", User.last_seen_at >= utcnow() - timedelta(minutes=5)))).scalar()
        searching = (await s.execute(select(func.count(QueueEntry.id)))).scalar()
        active_chats = (await s.execute(select(func.count(Chat.id)).where(Chat.status == "active"))).scalar()
        since = utcnow() - timedelta(days=day_from)
        new_reg = (await s.execute(select(func.count(User.id)).where(
            User.registered_at >= since))).scalar()
        dau = (await s.execute(select(func.count(func.distinct(ChatMessage.sender_id))).where(
            ChatMessage.created_at >= utcnow() - timedelta(days=1)))).scalar() or 0
        wau = (await s.execute(select(func.count(func.distinct(ChatMessage.sender_id))).where(
            ChatMessage.created_at >= utcnow() - timedelta(days=7)))).scalar() or 0
        mau = (await s.execute(select(func.count(func.distinct(ChatMessage.sender_id))).where(
            ChatMessage.created_at >= utcnow() - timedelta(days=30)))).scalar() or 0
        stars = (await s.execute(select(func.coalesce(func.sum(Payment.amount), 0)).where(
            Payment.status == "succeeded", Payment.currency == "XTR",
            Payment.created_at >= utcnow() - timedelta(days=30)))).scalar()
        toman = (await s.execute(select(func.coalesce(func.sum(Payment.amount), 0)).where(
            Payment.status == "succeeded", Payment.currency == "IRR",
            Payment.created_at >= utcnow() - timedelta(days=30)))).scalar()
        toman = int(toman or 0) // 10
        wallet_total = int((await s.scalar(select(func.coalesce(func.sum(User.coin_balance), 0)))) or 0)
        coins_issued = (await s.execute(select(func.coalesce(func.sum(CoinTransaction.amount), 0)).where(
            CoinTransaction.amount > 0, CoinTransaction.created_at >= utcnow() - timedelta(days=30)))).scalar()
        coins_spent = (await s.execute(select(func.coalesce(func.sum(-CoinTransaction.amount), 0)).where(
            CoinTransaction.amount < 0, CoinTransaction.created_at >= utcnow() - timedelta(days=30)))).scalar()
        pending = (await s.execute(select(func.count(Report.id)).where(
            Report.status.in_(["pending", "under_review"])))).scalar()
        autobans = (await s.execute(select(func.count(Ban.id)).where(
            Ban.source == "auto_3_reports", Ban.issued_at >= utcnow() - timedelta(days=1)))).scalar()
        manualbans = (await s.execute(select(func.count(Ban.id)).where(
            Ban.source == "manual_admin", Ban.issued_at >= utcnow() - timedelta(days=1)))).scalar()
        filtered = (await s.execute(select(func.count(ViolationLog.id)).where(
            ViolationLog.created_at >= utcnow() - timedelta(days=1)))).scalar()
        msgs_hr = (await s.execute(select(func.count(ChatMessage.id)).where(
            ChatMessage.created_at >= utcnow() - timedelta(hours=1)))).scalar()
        chats_hr = (await s.execute(select(func.count(Chat.id)).where(
            Chat.started_at >= utcnow() - timedelta(hours=1)))).scalar()
        # v2.5 PERF: the old loop issued 3 queries per hour (72) and 5 per day
        # (35) — >100 round-trips on every dashboard load. Both series are now
        # grouped in the database with 8 queries total.
        is_pg = s.bind is not None and s.bind.dialect.name == "postgresql"

        def _hour_expr(col):
            return func.to_char(col, "YYYY-MM-DD HH24") if is_pg else func.strftime("%Y-%m-%d %H", col)

        def _day_expr(col):
            return func.to_char(col, "YYYY-MM-DD") if is_pg else func.strftime("%Y-%m-%d", col)

        since24 = utcnow() - timedelta(hours=24)
        since7 = utcnow() - timedelta(days=7)
        h_chat = _hour_expr(Chat.started_at)
        h_msg = _hour_expr(ChatMessage.created_at)
        chats_by_h = {r[0]: r[1] for r in (await s.execute(select(
            h_chat, func.count(Chat.id)).where(Chat.started_at >= since24)
            .group_by(h_chat))).all()}
        msgs_by_h = {r[0]: r[1] for r in (await s.execute(select(
            h_msg, func.count(ChatMessage.id)).where(ChatMessage.created_at >= since24)
            .group_by(h_msg))).all()}
        tg_by_h = {r[0]: r[1] for r in (await s.execute(select(
            h_msg, func.count(ChatMessage.id)).join(Chat, Chat.id == ChatMessage.chat_id)
            .join(User, User.id == Chat.user_a_id)
            .where(ChatMessage.created_at >= since24, User.platform == "telegram")
            .group_by(h_msg))).all()}
        hourly = []
        for h in range(23, -1, -1):
            t0 = utcnow() - timedelta(hours=h)
            key = t0.strftime("%Y-%m-%d %H")
            ch = chats_by_h.get(key, 0)
            ms = msgs_by_h.get(key, 0)
            tg_m = tg_by_h.get(key, 0)
            hourly.append({"hour": t0.strftime("%H:00"), "chats": ch, "messages": ms,
                           "telegram": tg_m, "bale": max(ch - tg_m, 0)})

        d_user = _day_expr(User.registered_at)
        d_msg = _day_expr(ChatMessage.created_at)
        d_pay = _day_expr(Payment.created_at)
        d_txn = _day_expr(CoinTransaction.created_at)
        regs_by_d = {r[0]: r[1] for r in (await s.execute(select(
            d_user, func.count(User.id)).where(User.registered_at >= since7)
            .group_by(d_user))).all()}
        act_by_d = {r[0]: r[1] for r in (await s.execute(select(
            d_msg, func.count(func.distinct(ChatMessage.sender_id)))
            .where(ChatMessage.created_at >= since7).group_by(d_msg))).all()}
        rev_by_d = {r[0]: r[1] for r in (await s.execute(select(
            d_pay, func.coalesce(func.sum(Payment.amount), 0)).where(
            Payment.status == "succeeded", Payment.currency == "IRR",
            Payment.created_at >= since7).group_by(d_pay))).all()}
        ci_by_d = {r[0]: r[1] for r in (await s.execute(select(
            d_txn, func.coalesce(func.sum(CoinTransaction.amount), 0)).where(
            CoinTransaction.amount > 0, CoinTransaction.created_at >= since7)
            .group_by(d_txn))).all()}
        cs_by_d = {r[0]: r[1] for r in (await s.execute(select(
            d_txn, func.coalesce(func.sum(-CoinTransaction.amount), 0)).where(
            CoinTransaction.amount < 0, CoinTransaction.created_at >= since7)
            .group_by(d_txn))).all()}
        daily = []
        for d in range(6, -1, -1):
            t0 = utcnow() - timedelta(days=d)
            key = t0.strftime("%Y-%m-%d")
            daily.append({"date": key,
                          "registrations": regs_by_d.get(key, 0),
                          "dau": act_by_d.get(key, 0),
                          "revenueToman": int(rev_by_d.get(key, 0)) // 10,
                          "coinsIssued": ci_by_d.get(key, 0),
                          "coinsSpent": cs_by_d.get(key, 0)})
        mod_breakdown = [
            {"category": "فحاشی", "count": (await s.execute(select(func.count(ViolationLog.id)).where(
                ViolationLog.rule == "profanity"))).scalar()},
            {"category": "اطلاعات تماس", "count": (await s.execute(select(func.count(ViolationLog.id)).where(
                ViolationLog.rule == "contact"))).scalar()},
            {"category": "رسانه غیرمجاز", "count": 0},
            {"category": "گزارش کاربران", "count": (await s.execute(select(func.count(Report.id)))).scalar()}]
        # v2.4: signup funnel — where do the 66% abandoned signups leak?
        all_users = base
        started = (await s.execute(all_users)).scalar()
        rules_base = select(func.count(User.id)).where(User.accepted_rules_at.isnot(None),
                                                       User.status != "deleted")
        birth_base = select(func.count(User.id)).where(User.birth_year.isnot(None),
                                                       User.status != "deleted")
        comp_base = select(func.count(User.id)).where(User.registration_rewarded == True,  # noqa
                                                      User.status != "deleted")
        if platform != "all":
            rules_base = rules_base.where(User.platform == platform)
            birth_base = birth_base.where(User.platform == platform)
            comp_base = comp_base.where(User.platform == platform)
        accepted_rules = (await s.execute(rules_base)).scalar()
        birthdate_set = (await s.execute(birth_base)).scalar()
        completed = (await s.execute(comp_base)).scalar()
        funnel = {"started": started, "acceptedRules": accepted_rules,
                  "birthdateSet": birthdate_set, "completed": completed,
                  "completedPct": round(completed * 100 / started, 1) if started else 0.0}
    return {"totalUsers": total, "dau": dau, "wau": wau, "mau": mau, "onlineUsers": online,
            "incompleteSignups": incomplete,
            "signupFunnel": funnel,
            "searchingUsers": searching, "activeChats": active_chats, "chatsPerHour": chats_hr,
            "messagesPerHour": msgs_hr, "newRegistrations24h": new_reg, "telegramUsers": tg,
            "baleUsers": bal, "revenueToman30d": toman, "revenueStars30d": stars,
            "coinsIssued30d": coins_issued, "coinsSpent30d": coins_spent,
            "walletCoinsTotal": wallet_total,
            "pendingReports": pending, "autoBans24h": autobans, "manualBans24h": manualbans,
            "filteredMessages24h": filtered, "hourlyActivity": hourly, "dailyGrowth": daily,
            "moderationBreakdown": mod_breakdown}


async def _anon_count(s, user_id=None):
    q = select(func.count(db.AnonMessage.id))
    if user_id is not None:
        q = q.where(or_(db.AnonMessage.sender_id == user_id, db.AnonMessage.recipient_id == user_id))
    return int(await s.scalar(q) or 0)


async def _anon_rows(s, user_id=None, limit=50, offset=0):
    q = select(db.AnonMessage).order_by(db.AnonMessage.id.desc())
    if user_id is not None:
        q = q.where(or_(db.AnonMessage.sender_id == user_id, db.AnonMessage.recipient_id == user_id))
    rows = list(await s.scalars(q.offset(offset).limit(limit)))
    ids = {m.sender_id for m in rows} | {m.recipient_id for m in rows}
    users = {u.id: u for u in await s.scalars(select(User).where(User.id.in_(ids)))} if ids else {}
    def identity(uid):
        u = users.get(uid)
        return {"id": str(uid), "name": u.display_name if u else "حساب حذف‌شده",
                "publicId": u.public_id if u else "", "platform": u.platform if u else ""}
    def anon_row(m):
        # v2.21: an anonymous PHOTO used to render as an empty card — the row
        # carries msg_type + media_file_id but neither was serialized. Same
        # shape as the chat transcript's mediaMeta.
        sender = users.get(m.sender_id)
        return {"id": str(m.id), "threadId": str(m.thread_id),
                "sender": identity(m.sender_id), "recipient": identity(m.recipient_id),
                "text": m.text, "msgType": m.msg_type,
                "mediaMeta": ({"fileId": m.media_file_id or "",
                               "platform": sender.platform if sender else "",
                               "mediaUrl": anon_media_url(m.id)
                               } if m.media_file_id else None),
                "status": m.status, "isReply": m.is_reply,
                "legacySnapshot": m.legacy_snapshot,
                "createdAt": iso(m.created_at)}
    return [anon_row(m) for m in rows]


@router.get("/anonymous-messages")
async def anonymous_messages(request: Request, userId: int | None = None,
                             page: int = Query(default=1, ge=1),
                             pageSize: int = Query(default=25, ge=1, le=100)):
    admin = await require_owner(request)
    await require(request, "chats.view_all")
    async with db.session_scope() as s:
        total = await _anon_count(s, userId)
        rows = await _anon_rows(s, user_id=userId, limit=pageSize, offset=(page - 1) * pageSize)
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="anonymous.viewed", module="chats",
                            target_type="user" if userId else "anonymous", target_id=str(userId or "all"),
                            ip=_ip(request), details=f"page={page};count={len(rows)}")
        return {"items": rows, "total": total, "page": page, "pageSize": pageSize}


@router.get("/anonymous-messages/{message_id}/media")
async def anonymous_message_media(message_id: int, request: Request):
    """One-shot bytes of one anonymous media message (v2.21).

    Anonymous media is owner-only (``require_owner`` + ``chats.view_all``),
    exactly like the list it comes from.
    """
    admin = await require_owner(request)
    await require(request, "chats.view_all")
    if _media_limited(admin):
        raise ApiErr(429, "تعداد درخواست‌های نمایش رسانه زیاد است؛ کمی بعد دوباره تلاش کن.",
                     "RATE_LIMITED")
    async with db.session_scope() as s:
        m = await s.get(db.AnonMessage, message_id)
        if m is None or not m.media_file_id:
            raise ApiErr(404, "رسانه‌ای برای این پیام ثبت نشده است.", "MEDIA_NOT_FOUND")
        sender = await s.get(User, m.sender_id)
        sender_platform = sender.platform if sender else ""
        file_id, kind = m.media_file_id, m.msg_type or ""
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="anonymous.media_viewed", module="chats",
                            target_type="message", target_id=str(message_id), ip=_ip(request),
                            details=f"thread={m.thread_id};type={m.msg_type}")
    return await _one_shot_media(sender_platform, file_id, kind)


@router.get("/notifications")
async def notifications(request: Request):
    await require(request, "dashboard.view")
    async with db.session_scope() as s:
        rows = (await s.execute(select(AdminNotification).order_by(
            AdminNotification.id.desc()).limit(50))).scalars()
        return [{"id": str(n.id), "title": n.title, "body": n.body, "severity": n.severity,
                 "read": n.read, "route": n.route, "createdAt": iso(n.created_at)} for n in rows]


@router.post("/notifications/read-all")
async def read_all_notifications(request: Request):
    await require(request, "dashboard.view")
    async with db.session_scope() as s:
        await s.execute(
            update_stmt(AdminNotification, {"read": True}))
    return Response(status_code=204)


def update_stmt(model, values: dict):
    from sqlalchemy import update
    return update(model).values(**values)


# --------------------------------------------------------------- users ----
USER_SORTS = {
    "id": User.id, "registered": User.registered_at, "lastSeen": User.last_seen_at,
    "coins": User.coin_balance, "chats": User.total_chats, "messages": User.total_messages,
    "reports": User.reports_received, "name": User.display_name, "age": User.age,
    # overhaul §35: explicit sort names of the spec
    "oldest": User.registered_at, "newest": User.registered_at,
    "mostActive": User.total_messages,
}


def _active_chat_user_ids():
    """Subquery-able select of every user currently in an active chat."""
    from sqlalchemy import union
    return union(select(Chat.user_a_id).where(Chat.status == "active"),
                 select(Chat.user_b_id).where(Chat.status == "active"))


def _apply_status_filter(query, status: str):
    from .db import MemberGrant
    now = utcnow()
    if status == "incomplete":
        return query.where(User.age == 0)
    if status == "blocked_bot":
        return query.where(User.bot_blocked == True)  # noqa
    if status in ("temp_banned", "perm_banned"):
        return query.where(User.status == "banned", User.id.in_(select(Ban.user_id).where(
            Ban.status == "active", Ban.type == ("permanent" if status == "perm_banned" else "temporary"))))
    if status == "banned_any":
        return query.where(User.status == "banned")
    if status == "online":
        return query.where(User.last_seen_at >= now - timedelta(seconds=300), User.status != "deleted")
    if status == "in_chat":
        return query.where(User.id.in_(_active_chat_user_ids()))
    if status == "searching":
        return query.where(User.id.in_(select(QueueEntry.user_id)))
    if status == "reported":
        return query.where(User.reports_received > 0)
    if status == "violations":
        return query.where((User.profanity_count + User.contact_violation_count) > 0)
    if status == "new24h":
        return query.where(User.registered_at >= now - timedelta(hours=24))
    # v2.13: dashboard cards link here (range-aware «new» + DAU/WAU/MAU)
    if status in ("new7d", "new30d"):
        return query.where(User.registered_at >= now - timedelta(days=7 if status == "new7d" else 30))
    if status in ("active24h", "active7d", "active30d"):
        days = {"active24h": 1, "active7d": 7, "active30d": 30}[status]
        return query.where(User.id.in_(select(ChatMessage.sender_id).where(
            ChatMessage.created_at >= now - timedelta(days=days)).distinct()))
    if status and status != "all":
        return query.where(User.status == status)
    return query


async def _enrich_users(s, rows: list[User]) -> list[dict]:
    """Bulk-fetch live state (queue, chat, bans, entitlements) for a page of users."""
    from .db import MemberGrant
    ids = [u.id for u in rows]
    searching_ids: set[int] = set()
    ban_map: dict[int, str] = {}
    chat_map: dict[int, int] = {}
    now = utcnow()
    if ids:
        searching_ids = {r[0] for r in (await s.execute(select(QueueEntry.user_id).where(
            QueueEntry.user_id.in_(ids)))).all()}
        for b in (await s.execute(select(Ban).where(
                Ban.user_id.in_(ids), Ban.status == "active"))).scalars():
            if b.type == "permanent":
                ban_map[b.user_id] = "perm_banned"
            elif b.expires_at and b.expires_at > now:
                ban_map[b.user_id] = "temp_banned"
        for c in (await s.execute(select(Chat).where(Chat.status == "active", or_(
                Chat.user_a_id.in_(ids), Chat.user_b_id.in_(ids))))).scalars():
            chat_map[c.user_a_id] = c.id
            chat_map[c.user_b_id] = c.id
    out = []
    for u in rows:
        au = app_user(u)
        if u.status == "banned":
            au["status"] = ban_map.get(u.id, "temp_banned")
        au["searching"] = u.id in searching_ids
        au["inChat"] = u.id in chat_map
        au["activeChatId"] = str(chat_map[u.id]) if u.id in chat_map else None
        au["bio"] = u.bio or ""
        au["hasPhoto"] = bool(u.photo_file_id)
        au["botStep"] = str((u.state or {}).get("step") or "") if isinstance(u.state, dict) else ""
        au["profanityCount"] = u.profanity_count or 0
        au["contactViolationCount"] = u.contact_violation_count or 0
        out.append(au)
    return out


@router.get("/users")
async def list_users(request: Request, response: Response, platform: str = "", status: str = "",
                     q: str = Query("", max_length=128), page: int = Query(1, ge=1),
                     pageSize: int = Query(50, ge=1, le=100), ageGroup: str = "", gender: str = "",
                     sortBy: str = "id", sortDir: str = "desc"):
    from .search import normalize_query, contains_literal, normalized_column
    from sqlalchemy import exists as _exists
    q = normalize_query(q)
    await require(request, "users.view")
    async with db.session_scope() as s:
        from .db import UserPin as _UP
        if sortBy == "pinned":
            # §35: pinned users first, then newest within each group.
            pinned_first = _exists().where(_UP.user_id == User.id).desc()
            order = User.id.desc()
            query = select(User).order_by(pinned_first, order)
        else:
            col = USER_SORTS.get(sortBy, User.id)
            if sortBy == "oldest":
                sortDir = "asc"
            elif sortBy == "newest":
                sortDir = "desc"
            order = col.asc() if sortDir == "asc" else col.desc()
            query = select(User).order_by(order, User.id.desc())
        if platform and platform != "all":
            query = query.where(User.platform == platform)
        # v2.3.3 incomplete / v2.4 blocked_bot / v2.6 live segments
        query = _apply_status_filter(query, status)
        if ageGroup == "incomplete":
            query = query.where(User.age == 0)
        elif ageGroup == "13-17":
            query = query.where(User.age.between(13, 17))
        elif ageGroup == "18-60":
            query = query.where(User.age >= 18)
        if gender in ("male", "female"):
            query = query.where(User.gender == gender)
        if q:
            exact = or_(func.lower(User.public_id) == q, User.platform_user_id == q,
                        normalized_column(User.username) == q)
            if q.isascii() and q.isdigit() and len(q) < 19:
                exact = or_(exact, User.id == int(q))
            query = query.where(or_(exact, *[contains_literal(col_, q) for col_ in
                (User.display_name, User.username, User.city, User.bio)]))
            query = query.order_by(None).order_by(exact.desc(), order, User.id.desc())
        # v2.5 FIX: limit() is applied last so filtered pages are never empty.
        total = (await s.execute(select(func.count()).select_from(query.order_by(None).subquery()))).scalar_one()
        response.headers["X-Total-Count"] = str(total)
        response.headers["X-Has-More"] = str(page * pageSize < total).lower()
        rows = list((await s.execute(query.offset((page - 1) * pageSize).limit(pageSize))).scalars())
        # v2.4 PERF: live state is fetched in a handful of bulk queries.
        return await _enrich_users(s, rows)


@router.get("/users/summary")
async def users_summary(request: Request):
    """v2.6: segment counters for the clickable summary cards / quick chips."""
    from .db import MemberGrant
    await require(request, "users.view")
    now = utcnow()
    async with db.session_scope() as s:
        async def count(*where):
            return (await s.execute(select(func.count(User.id)).where(*where))).scalar_one()
        active_chats = (await s.execute(select(func.count(Chat.id)).where(
            Chat.status == "active"))).scalar_one()
        return {
            "total": await count(User.status != "deleted"),
            "online": await count(User.last_seen_at >= now - timedelta(seconds=300),
                                  User.status != "deleted"),
            "inChat": active_chats * 2,
            "activeChats": active_chats,
            "searching": (await s.execute(select(func.count(QueueEntry.id)))).scalar_one(),
            "reported": await count(User.reports_received > 0, User.status != "deleted"),
            "banned": await count(User.status == "banned"),
            "incomplete": await count(User.age == 0, User.status != "deleted"),
            "blockedBot": await count(User.bot_blocked == True),  # noqa
            "new24h": await count(User.registered_at >= now - timedelta(hours=24)),
            "violations": await count((User.profanity_count + User.contact_violation_count) > 0,
                                      User.status != "deleted"),
        }


@router.get("/users/{user_id}/records")
async def user_records(user_id: str, request: Request, kind: str = "payments",
                       page: int = Query(default=1, ge=1),
                       pageSize: int = Query(default=25, ge=1, le=100)):
    admin, _ = await require(request, "economy.view")
    await require(request, "users.view")
    async with db.session_scope() as s:
        u = await _get_user(s, user_id)
        if kind == "payments":
            model, condition = Payment, Payment.user_id == u.id
        elif kind == "gifts":
            model = db.GiftEvent
            condition = or_(model.sender_id == u.id, model.recipient_id == u.id)
        elif kind == "transactions":
            model, condition = CoinTransaction, CoinTransaction.user_id == u.id
        else:
            raise ApiErr(400, "نوع سابقه نامعتبر است.", "INVALID_KIND")
        total = int(await s.scalar(select(func.count()).select_from(model).where(condition)) or 0)
        rows = list(await s.scalars(select(model).where(condition).order_by(model.id.desc())
                                   .offset((page - 1) * pageSize).limit(pageSize)))
        if kind == "payments":
            items = [{"id": str(p.id), "amount": p.amount, "currency": p.currency,
                      "coins": p.coins, "status": p.status, "createdAt": iso(p.created_at),
                      "packageId": p.package_id, "failureReason": p.failure_reason} for p in rows]
        elif kind == "gifts":
            ids = {g.sender_id for g in rows} | {g.recipient_id for g in rows}
            names = {x.id: x.display_name for x in await s.scalars(select(User).where(User.id.in_(ids)))} if ids else {}
            items = [{"id": str(g.id), "senderId": str(g.sender_id), "recipientId": str(g.recipient_id),
                      "senderName": names.get(g.sender_id, "—"), "recipientName": names.get(g.recipient_id, "—"),
                      "sku": g.sku, "coins": g.coins, "status": g.status,
                      "createdAt": iso(g.created_at)} for g in rows]
        else:
            items = [coin_txn(t, u) for t in rows]
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="user.records_viewed", module="users",
                            target_type="user", target_id=u.public_id, ip=_ip(request),
                            details=f"{kind};page={page}")
        return {"items": items, "total": total, "page": page, "pageSize": pageSize}


@router.get("/users/{user_id}/dossier")
async def user_dossier(user_id: str, request: Request):
    """v2.6: everything about one user in a single permission-scoped request."""
    from .db import Friend, Block, MemberGrant
    admin, _ = await require(request, "users.view")
    async with db.session_scope() as s:
        perms = await service.role_permissions(s, admin.role)
        can = lambda p: service.has_perm(admin.role, perms, p)  # noqa: E731
        u = await _get_user(s, user_id)
        me = (await _enrich_users(s, [u]))[0]
        me.update({"birthYear": u.birth_year, "birthMonth": u.birth_month, "birthDay": u.birth_day,
                   "birthCalendar": u.birth_calendar or "", "acceptedRulesAt": iso(u.accepted_rules_at),
                   "firstChatAt": iso(u.first_chat_completed_at), "referralCode": u.referral_code,
                   "referredById": str(u.referred_by_id) if u.referred_by_id else None,
                   "linkedUserId": str(u.linked_user_id) if u.linked_user_id else None})
        active = (await s.execute(select(Chat).where(Chat.status == "active", or_(
            Chat.user_a_id == u.id, Chat.user_b_id == u.id)).order_by(Chat.id.desc()))).scalars().first()
        active_out = None
        if active:
            pid = active.user_b_id if active.user_a_id == u.id else active.user_a_id
            partner = await s.get(User, pid)
            active_out = {"id": str(active.id), "startedAt": iso(active.started_at),
                          "lastActivityAt": iso(active.last_activity_at),
                          "messageCount": active.message_count, "crossPlatform": active.cross_platform,
                          "hasReport": active.has_report,
                          "partner": (await _enrich_users(s, [partner]))[0] if partner else None}
        queue = (await s.execute(select(QueueEntry).where(QueueEntry.user_id == u.id))).scalar_one_or_none()
        grants = [{"sku": g.sku, "expiresAt": iso(g.expires_at), "createdAt": iso(g.created_at),
                   "active": bool(g.expires_at is None or g.expires_at > utcnow())}
                  for g in (await s.execute(select(MemberGrant).where(MemberGrant.user_id == u.id)
                            .order_by(MemberGrant.id.desc()).limit(30))).scalars()]
        txns = []
        if can("economy.view") or can("users.coins"):
            txns = [coin_txn(t, u) for t in (await s.execute(select(CoinTransaction).where(
                CoinTransaction.user_id == u.id).order_by(CoinTransaction.id.desc()).limit(100))).scalars()]
        bans = [{"id": str(b.id), "type": b.type, "source": b.source, "reason": b.reason,
                 "status": b.status, "issuedBy": b.issued_by, "issuedAt": iso(b.issued_at),
                 "expiresAt": iso(b.expires_at)}
                for b in (await s.execute(select(Ban).where(Ban.user_id == u.id)
                          .order_by(Ban.id.desc()).limit(50))).scalars()]
        appeals = [{"id": str(a.id), "banId": str(a.ban_id), "message": a.message, "status": a.status,
                    "submittedAt": iso(a.submitted_at), "reviewNote": a.review_note or ""}
                   for a in (await s.execute(select(Appeal).where(Appeal.user_id == u.id)
                             .order_by(Appeal.id.desc()).limit(30))).scalars()]
        reports = []
        if can("reports.view"):
            rep_rows = list((await s.execute(select(Report).where(or_(
                Report.reported_id == u.id, Report.reporter_id == u.id)).order_by(
                Report.id.desc()).limit(50))).scalars())
            others = {r.reporter_id for r in rep_rows} | {r.reported_id for r in rep_rows}
            names = {x.id: x.display_name for x in (await s.execute(
                select(User).where(User.id.in_(others)))).scalars()} if others else {}
            reports = [{"id": str(r.id), "direction": "received" if r.reported_id == u.id else "sent",
                        "otherUserId": str(r.reporter_id if r.reported_id == u.id else r.reported_id),
                        "otherName": names.get(r.reporter_id if r.reported_id == u.id else r.reported_id, "?"),
                        "chatId": str(r.chat_id) if r.chat_id else None, "reason": r.reason,
                        "details": r.details, "status": r.status, "createdAt": iso(r.created_at)}
                       for r in rep_rows]
        violations = [{"id": str(v.id), "rule": v.rule, "snippet": (v.snippet or "")[:160],
                       "action": v.action_taken, "createdAt": iso(v.created_at)}
                      for v in (await s.execute(select(ViolationLog).where(ViolationLog.user_id == u.id)
                                .order_by(ViolationLog.id.desc()).limit(50))).scalars()]
        # chats: metadata always (users.view), transcript only when allowed
        can_all = admin.role == "owner" and can("chats.view_all")
        can_rep = can("chats.view_reported")
        anon_count = await _anon_count(s, u.id) if can_all else 0
        anonymous = await _anon_rows(s, user_id=u.id, limit=50) if can_all else []
        payments = []
        gift_events = []
        if can("economy.view"):
            payments = [{"id": str(p.id), "amount": p.amount, "currency": p.currency,
                         "coins": p.coins, "status": p.status, "createdAt": iso(p.created_at)}
                        for p in (await s.scalars(select(Payment).where(Payment.user_id == u.id)
                                  .order_by(Payment.id.desc()).limit(100)))]
            gift_events = [{"id": str(g.id), "senderId": str(g.sender_id),
                            "recipientId": str(g.recipient_id), "sku": g.sku,
                            "coins": g.coins, "status": g.status, "createdAt": iso(g.created_at)}
                           for g in (await s.scalars(select(db.GiftEvent).where(or_(
                               db.GiftEvent.sender_id == u.id, db.GiftEvent.recipient_id == u.id))
                               .order_by(db.GiftEvent.id.desc()).limit(100)))]
        chats = []
        chat_rows = list((await s.execute(select(Chat).where(or_(
            Chat.user_a_id == u.id, Chat.user_b_id == u.id)).order_by(Chat.id.desc()).limit(30))).scalars())
        pids = {c.user_b_id if c.user_a_id == u.id else c.user_a_id for c in chat_rows}
        pnames = {x.id: x for x in (await s.execute(select(User).where(User.id.in_(pids)))).scalars()} if pids else {}
        for c in chat_rows:
            pid = c.user_b_id if c.user_a_id == u.id else c.user_a_id
            p = pnames.get(pid)
            chats.append({"id": str(c.id), "status": c.status, "endReason": c.end_reason or "",
                          "startedAt": iso(c.started_at), "endedAt": iso(c.ended_at),
                          "messageCount": c.message_count, "hasReport": c.has_report,
                          "partnerId": str(pid), "partnerName": p.display_name if p else "?",
                          "partnerPublicId": p.public_id if p else "",
                          "canViewMessages": bool(can_all or (c.has_report and can_rep))})
        friends = (await s.execute(select(func.count(Friend.id)).where(Friend.user_id == u.id))).scalar_one()
        from . import ref_wallet
        ref_info = dict(await ref_wallet.link_stats(s, u.id), balance=int(u.ref_balance or 0),
                        earned=int(u.ref_earned_total or 0))
        blocks_made = (await s.execute(select(func.count(Block.id)).where(Block.blocker_id == u.id))).scalar_one()
        blocked_by = (await s.execute(select(func.count(Block.id)).where(Block.blocked_id == u.id))).scalar_one()
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="user.dossier_viewed", module="users",
                            target_type="user", target_id=u.public_id, ip=_ip(request),
                            details="مشاهده پرونده کامل کاربر")
        return {"user": me, "activeChat": active_out,
                "queue": ({"since": iso(getattr(queue, "created_at", None)),
                           "ageGroup": queue.age_group} if queue else None),
                "grants": grants, "transactions": txns, "bans": bans, "appeals": appeals,
                "reports": reports, "violations": violations, "chats": chats,
                "anonymousMessages": anonymous, "anonymousTotal": anon_count,
                "payments": payments, "giftEvents": gift_events,
                "social": {"friends": friends, "blocksMade": blocks_made, "blockedBy": blocked_by},
                "permissions": {"edit": can("users.edit"), "coins": can("users.coins"),
                                "ban": can("users.ban"), "delete": can("users.delete"),
                                "moderate": can("moderation.manage"),
                                "message": can("users.edit") or can("support.reply"),
                                "viewTransactions": can("economy.view") or can("users.coins"),
                                "viewRecords": can("economy.view"),
                                "viewReports": can("reports.view"),
                                "chatsScope": "all" if can_all else ("reported_only" if can_rep else "none"),
                                # v2.10: full txt export of all messages (audited)
                                "exportMessages": bool(can_all), "viewAnonymous": bool(can_all)},
                "refWallet": ref_info}


class DirectMessageBody(BaseModel):
    text: str = Field(min_length=1, max_length=2000)


async def _deliver_direct(u: User, text: str) -> bool:
    from . import bot as bot_mod, growth
    from .i18n import tr
    from .platform import PlatformError
    adp = bot_mod.adapter(u.platform)
    if not adp or u.status == "deleted":
        return False
    try:
        await adp.send_message(u.platform_user_id, tr(u.language, "admin_direct_notice", body=text))
        return True
    except PlatformError as exc:
        await growth.mark_bot_blocked(u.id, u.platform, str(exc))
        return False


def _can_message(admin, perms) -> bool:
    return service.has_perm(admin.role, perms, "users.edit") or service.has_perm(admin.role, perms, "support.reply")


@router.post("/users/{user_id}/message")
async def message_user(user_id: str, body: DirectMessageBody, request: Request):
    admin, _ = await current_admin(request)
    async with db.session_scope() as s:
        perms = await service.role_permissions(s, admin.role)
        if not _can_message(admin, perms):
            raise ApiErr(403, "مجوز ارسال پیام به کاربر را ندارید.", "FORBIDDEN")
        u = await _get_user(s, user_id)
        text = body.text.strip()
        if not text:
            raise ApiErr(400, "متن پیام خالی است.", "EMPTY_MESSAGE")
    delivered = await _deliver_direct(u, text)
    async with db.session_scope() as s:
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="user.messaged", module="users",
                            target_type="user", target_id=u.public_id, ip=_ip(request),
                            details=("ارسال شد: " if delivered else "ارسال نشد: ") + text[:200])
    return {"delivered": delivered}


class SessionResetBody(BaseModel):
    actions: list[str] = Field(default_factory=lambda: ["reset_state"])
    reason: str = ""


async def _end_user_chat(s, u: User) -> Optional[int]:
    from . import bot as bot_mod
    c = (await s.execute(select(Chat).where(Chat.status == "active", or_(
        Chat.user_a_id == u.id, Chat.user_b_id == u.id)))).scalars().first()
    if not c:
        return None
    await service.end_chat(s, c, "terminated")
    c.status = "terminated"
    people = [await s.get(User, uid) for uid in (c.user_a_id, c.user_b_id)]
    await s.commit()
    for p in people:
        if p:
            try:
                await bot_mod.retire_controls(p, c.id)
                await bot_mod.send(p, "chat_ended")   # v2.11: carries the home keyboard
            except Exception:  # noqa: BLE001 — delivery is best effort
                pass
    return c.id


@router.post("/users/{user_id}/session-reset")
async def reset_user_session(user_id: str, body: SessionResetBody, request: Request):
    admin, _ = await require(request, "users.edit")
    allowed = {"reset_state", "end_chat", "clear_bio", "clear_photo", "leave_queue"}
    acts = [a for a in body.actions if a in allowed]
    if not acts:
        raise ApiErr(400, "هیچ عملیات معتبری انتخاب نشده است.", "NO_ACTIONS")
    done: list[str] = []
    async with db.session_scope() as s:
        u = await _get_user(s, user_id)
        if "end_chat" in acts:
            perms = await service.role_permissions(s, admin.role)
            if not service.has_perm(admin.role, perms, "moderation.manage"):
                raise ApiErr(403, "پایان دادن به گفتگو نیازمند مجوز مدیریت محتوا است.", "FORBIDDEN")
        if "reset_state" in acts:
            u.state = None
            done.append("reset_state")
        if "leave_queue" in acts or "reset_state" in acts:
            await s.execute(delete(QueueEntry).where(QueueEntry.user_id == u.id))
            if "leave_queue" in acts:
                done.append("leave_queue")
        if "clear_bio" in acts:
            u.bio = None
            done.append("clear_bio")
        if "clear_photo" in acts:
            u.photo_file_id = None
            done.append("clear_photo")
        if "end_chat" in acts:
            ended = await _end_user_chat(s, u)
            if ended:
                done.append("end_chat")
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="user.session_reset", module="users",
                            target_type="user", target_id=u.public_id, ip=_ip(request),
                            details=", ".join(done) + (f" — {body.reason}" if body.reason else ""))
        out = (await _enrich_users(s, [u]))[0]
    return {"done": done, "user": out}


async def _deliver_raw(u: User, text: str) -> None:
    from . import bot as bot_mod, growth
    from .platform import PlatformError
    adp = bot_mod.adapter(u.platform)
    if not adp:
        return
    try:
        await adp.send_message(u.platform_user_id, text)
    except PlatformError as exc:
        await growth.mark_bot_blocked(u.id, u.platform, str(exc))


class BulkBody(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=200)
    action: str                       # coins | ban | unban | message | reset_state
    amount: int | None = None
    reason: str = ""
    text: str | None = Field(default=None, max_length=2000)
    type: str | None = None
    hours: int | None = None


@router.post("/users/bulk")
async def bulk_users(body: BulkBody, request: Request):
    """v2.6: one-click moderation for many selected users. Each user is
    processed independently so one failure never aborts the batch."""
    perm = {"coins": "users.coins", "ban": "users.ban", "unban": "users.ban",
            "reset_state": "users.edit", "message": None}.get(body.action, "__invalid__")
    if perm == "__invalid__":
        raise ApiErr(400, "عملیات گروهی نامعتبر است.", "INVALID_ACTION")
    if perm:
        admin, _ = await require(request, perm)
    else:
        admin, _ = await current_admin(request)
        async with db.session_scope() as s:
            if not _can_message(admin, await service.role_permissions(s, admin.role)):
                raise ApiErr(403, "مجوز ارسال پیام به کاربر را ندارید.", "FORBIDDEN")
    if body.action == "coins" and not body.amount:
        raise ApiErr(400, "مقدار سکه را وارد کنید.", "INVALID_AMOUNT")
    if body.action in ("coins", "ban") and not body.reason.strip():
        raise ApiErr(400, "دلیل الزامی است.", "REASON_REQUIRED")
    if body.action == "message" and not (body.text or "").strip():
        raise ApiErr(400, "متن پیام خالی است.", "EMPTY_MESSAGE")
    ok: list[str] = []
    failed: list[dict] = []
    for raw_id in dict.fromkeys(body.ids):
        try:
            async with db.session_scope() as s:
                u = await _get_user(s, raw_id)
                if body.action == "coins":
                    if body.amount > 0:
                        await service.credit(s, u, body.amount, "admin_grant", body.reason)
                    elif await service.debit(s, u, -body.amount, "admin_deduct", body.reason) is None:
                        raise ApiErr(400, "موجودی کافی نیست.", "INSUFFICIENT_BALANCE")
                elif body.action == "ban":
                    await service.ban_user(s, u, body.type or "temporary", "manual_admin", body.reason,
                                           f"web:{admin.username}", hours=body.hours or 24)
                elif body.action == "unban":
                    for b in (await s.execute(select(Ban).where(
                            Ban.user_id == u.id, Ban.status == "active"))).scalars():
                        b.status = "revoked"
                    if u.status == "banned":
                        u.status = "active"
                elif body.action == "reset_state":
                    u.state = None
                    await s.execute(delete(QueueEntry).where(QueueEntry.user_id == u.id))
                await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                                    admin_role=admin.role, action=f"user.bulk_{body.action}",
                                    module="users", target_type="user", target_id=u.public_id,
                                    ip=_ip(request),
                                    details=(f"{body.amount:+d} — " if body.action == "coins" else "")
                                    + (body.reason or (body.text or "")[:120]))
            if body.action == "message":
                if not await _deliver_direct(u, body.text.strip()):
                    raise ApiErr(502, "ارسال نشد.", "DELIVERY_FAILED")
            elif body.action == "coins":
                await _notify_user_action(u, "admin_coins_grant" if body.amount > 0 else "admin_coins_deduct",
                                          amount=abs(body.amount), reason=body.reason,
                                          balance=u.coin_balance)
            elif body.action == "ban":
                await _notify_user_action(u, "admin_ban_notice", reason=body.reason)
            elif body.action == "unban":
                await _notify_user_action(u, "admin_unban_notice")
            ok.append(str(u.id))
        except ApiErr as exc:
            failed.append({"id": raw_id, "detail": exc.detail.get("detail"), "code": exc.detail.get("code")})
        except Exception as exc:  # noqa: BLE001
            failed.append({"id": raw_id, "detail": "خطای داخلی", "code": type(exc).__name__})
    return {"ok": ok, "failed": failed, "action": body.action}


class UserPatch(BaseModel):
    displayName: str | None = None
    city: str | None = None
    bio: str | None = None
    age: int | None = None
    gender: str | None = None
    language: str | None = None


@router.patch("/users/{user_id}")
async def patch_user(user_id: str, body: UserPatch, request: Request):
    admin, _ = await require(request, "users.edit")
    async with db.session_scope() as s:
        u = await _get_user(s, user_id)
        if body.displayName is not None:
            u.display_name = body.displayName[:20]
        if body.age is not None:
            if not (13 <= body.age <= 60):
                raise ApiErr(400, "سن باید بین ۱۳ تا ۶۰ باشد.", "INVALID_AGE")
            u.age = body.age
        if body.gender:
            u.gender = body.gender
        if body.language:
            u.language = body.language
        if body.city is not None:
            u.city = body.city[:40]
        if body.bio is not None:
            u.bio = body.bio.strip()[:120] or None
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="user.profile_updated", module="users",
                            target_type="user", target_id=u.public_id, ip=_ip(request),
                            details="ویرایش پروفایل کاربر")
        return app_user(u)


class CoinsBody(BaseModel):
    amount: int
    reason: str


@router.post("/users/{user_id}/coins")
async def adjust_coins(user_id: str, body: CoinsBody, request: Request):
    admin, _ = await require(request, "users.coins")
    async with db.session_scope() as s:
        u = await _get_user(s, user_id)
        if body.amount >= 0:
            t = await service.credit(s, u, body.amount, "admin_grant", body.reason)
        else:
            t = await service.debit(s, u, -body.amount, "admin_deduct", body.reason)
            if t is None:
                raise ApiErr(400, "موجودی کاربر برای کسر این مقدار کافی نیست.", "INSUFFICIENT_BALANCE")
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="user.coins_granted" if body.amount >= 0
                            else "user.coins_deducted", module="economy",
                            target_type="user", target_id=u.public_id, ip=_ip(request),
                            details=f"{body.amount:+d} — {body.reason}")
        # v2.4: the result of the admin action also lands in the user's PV
        await _notify_user_action(u, "admin_coins_grant" if body.amount >= 0
                                  else "admin_coins_deduct",
                                  amount=abs(body.amount), reason=body.reason,
                                  balance=u.coin_balance)
        return {"user": app_user(u), "transaction": coin_txn(t, u)}


async def _notify_user_action(u: User, key: str, **kw) -> None:
    """v2.4: deliver an admin-action notice to the user's PV (best effort)."""
    from . import bot as bot_mod, growth
    from .i18n import tr
    from .platform import PlatformError
    adp = bot_mod.adapter(u.platform)
    if not adp:
        return
    try:
        await adp.send_message(u.platform_user_id, tr(u.language, key, **kw))
    except PlatformError as exc:
        await growth.mark_bot_blocked(u.id, u.platform, str(exc))


class BanBody(BaseModel):
    action: str
    type: str | None = None
    hours: int | None = None
    reason: str


@router.post("/users/{user_id}/ban")
async def toggle_ban(user_id: str, body: BanBody, request: Request):
    admin, _ = await require(request, "users.ban")
    async with db.session_scope() as s:
        u = await _get_user(s, user_id)
        if body.action == "unban":
            for b in (await s.execute(select(Ban).where(
                    Ban.user_id == u.id, Ban.status == "active"))).scalars():
                b.status = "revoked"
            u.status = "active"
            await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                                admin_role=admin.role, action="user.unbanned", module="bans",
                                target_type="user", target_id=u.public_id, ip=_ip(request),
                                details=body.reason)
            # v2.4: the user learns about it in their own PV
            await _notify_user_action(u, "admin_unban_notice")
        else:
            type_ = body.type or "temporary"
            await service.ban_user(s, u, type_, "manual_admin", body.reason,
                                   f"web:{admin.username}", hours=body.hours or 24)
            await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                                admin_role=admin.role,
                                action="user.perm_banned" if type_ == "permanent" else "user.temp_banned",
                                module="bans", target_type="user", target_id=u.public_id,
                                ip=_ip(request), details=body.reason)
            # v2.4: the user learns about it in their own PV
            await _notify_user_action(u, "admin_ban_notice", reason=body.reason)
        return app_user(u)


class DeleteBody(BaseModel):
    reason: str


@router.delete("/users/{user_id}")
async def delete_user(user_id: str, body: DeleteBody, request: Request):
    admin, _ = await require(request, "users.delete")
    async with db.session_scope() as s:
        u = await _get_user(s, user_id)
        await service.delete_account(s, u)
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="user.deleted", module="users",
                            target_type="user", target_id=u.public_id, ip=_ip(request),
                            details=body.reason)
    return Response(status_code=204)


async def _get_user(s, user_id: str) -> User:
    try:
        u = await s.get(User, int(user_id))
    except ValueError:
        u = None
    if not u:
        r = await s.execute(select(User).where(User.public_id == user_id.upper()))
        u = r.scalar_one_or_none()
    if not u:
        raise ApiErr(404, "کاربر یافت نشد.", "USER_NOT_FOUND")
    return u


# --------------------------------------------------------------- chats ----
@router.get("/chats")
async def list_chats(request: Request, userId: int | None = None, page: int = Query(1, ge=1),
                     pageSize: Annotated[int, Query(ge=1, le=100)] = 50, q: str = "", platform: str = "",
                     status: str = "", sort: str = "newest", dateFrom: str = "", dateTo: str = ""):
    from .economy_health import bounds
    try:
        start, end = bounds(dateFrom, dateTo)
    except ValueError:
        raise ApiErr(400, "بازه زمانی نامعتبر است.", "BAD_DATE")
    if sort not in ("newest", "oldest", "most_messages", "least_messages", "most_chats"):
        raise ApiErr(400, "مرتب‌سازی نامعتبر است.", "BAD_SORT")
    if platform not in ("", "all", "cross", "telegram", "bale"):
        raise ApiErr(400, "پلتفرم نامعتبر است.", "BAD_PLATFORM")
    admin, _ = await current_admin(request)
    async with db.session_scope() as s:
        perms = await service.role_permissions(s, admin.role)
        if not any(service.has_perm(admin.role, perms, p) for p in ("chats.view_all", "chats.view_reported")):
            raise ApiErr(403, "مجوز مشاهده گفتگو را ندارید.", "FORBIDDEN")
        can_all = admin.role == "owner" and service.has_perm(admin.role, perms, "chats.view_all")
        from sqlalchemy import exists as _exists
        from .db import ChatMessage as _CM
        # Overhaul §34: empty chats are excluded at the DATABASE level.
        query = select(Chat).where(_exists().where(_CM.chat_id == Chat.id))
        if userId is not None:
            query = query.where(or_(Chat.user_a_id == userId, Chat.user_b_id == userId))
        if not can_all:
            query = query.where(Chat.has_report == True)  # noqa
        if status and status != "all":
            query = query.where(Chat.status == {"terminated_by_mod": "terminated"}.get(status, status))
        if start:
            query = query.where(Chat.started_at >= start)
        if end:
            query = query.where(Chat.started_at < end)
        if platform == "cross":
            query = query.where(Chat.cross_platform.is_(True))
        elif platform in ("telegram", "bale"):
            ids = select(User.id).where(User.platform == platform)
            query = query.where(or_(Chat.user_a_id.in_(ids), Chat.user_b_id.in_(ids)))
        if q.strip():
            term = q.strip().translate(str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789"))
            pattern = "%" + term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
            user_ids = select(User.id).where(or_(User.display_name.ilike(pattern, escape="\\"),
                User.public_id.ilike(pattern, escape="\\"), User.username.ilike(pattern, escape="\\"),
                User.platform_user_id == term, User.id == (int(term) if term.isdigit() else -1)))
            query = query.where(or_(Chat.id == (int(term) if term.isdigit() else -1),
                Chat.user_a_id.in_(user_ids), Chat.user_b_id.in_(user_ids),
                _exists().where(_CM.chat_id == Chat.id, _CM.text.ilike(pattern, escape="\\"))))
        total = await s.scalar(select(func.count()).select_from(query.subquery()))
        if sort == "most_chats":
            # Participant activity is computed within the authorized filtered scope.
            base = query.subquery()
            participants = select(base.c.user_a_id.label("uid")).union_all(select(base.c.user_b_id.label("uid"))).subquery()
            counts = select(participants.c.uid, func.count().label("n")).group_by(participants.c.uid).subquery()
            score = select(func.max(counts.c.n)).where(or_(counts.c.uid == Chat.user_a_id,
                counts.c.uid == Chat.user_b_id)).correlate(Chat).scalar_subquery()
            ordering = (score.desc(), Chat.id.desc())
        else:
            ordering = {"newest": (Chat.started_at.desc(), Chat.id.desc()),
                "oldest": (Chat.started_at.asc(), Chat.id.asc()),
                "most_messages": (Chat.message_count.desc(), Chat.id.desc()),
                "least_messages": (Chat.message_count.asc(), Chat.id.desc())}[sort]
        query = query.order_by(*ordering).offset((page-1)*pageSize).limit(pageSize)
        chats = list((await s.execute(query)).scalars())
        # v2.5 PERF: this loop ran 4 queries PER chat (2 users + messages +
        # reports) and wrote one audit row per chat — up to ~1000 round-trips
        # for a 200-chat page. Everything is now fetched in 3 bulk queries and
        # the view is audited once.
        cids = [c.id for c in chats]
        uids = {c.user_a_id for c in chats} | {c.user_b_id for c in chats}
        users = {u.id: u for u in (await s.execute(
            select(User).where(User.id.in_(uids)))).scalars()}
        msgs_by_chat = {}
        rep_rows = (await s.execute(select(Report).where(
            Report.chat_id.in_(cids)).order_by(Report.id))).scalars()
        rep_by_chat: dict[int, int] = {}
        for r in rep_rows:
            rep_by_chat.setdefault(r.chat_id, r.id)
        out = []
        for c in chats:
            uas = {uid: users.get(uid) for uid in (c.user_a_id, c.user_b_id)}
            if any(u is None for u in uas.values()):
                continue
            # audit history access per viewed chat (session.add only — flushed
            # once at commit, so it costs no extra round-trips)
            await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                                admin_role=admin.role, action="chats.viewed", module="chats",
                                target_type="chat", target_id=c.id, ip=_ip(request),
                                details=("دسترسی مالک به همه گفتگوها" if can_all
                                         else "دسترسی به گفتگوی گزارش‌شده"))
            out.append(chat_session(c, uas, msgs_by_chat.get(c.id, [])[:300],
                                    c.has_report, rep_by_chat.get(c.id)))
        privacy = await service.get_setting(s, "privacy")
        return {"chats": out, "total": total, "page": page, "pageSize": pageSize,
                "hasMore": page * pageSize < total, "scope": "all" if can_all else "reported_only",
                "retentionDays": privacy.get("chatRetentionDays", 30)}


@router.get("/chats/{chat_id}/messages")
async def chat_messages(chat_id: int, request: Request, before: int | None = None,
                        limit: int = Query(100, ge=1, le=300)):
    admin, _ = await current_admin(request)
    async with db.session_scope() as s:
        perms = await service.role_permissions(s, admin.role)
        chat = await s.get(Chat, chat_id)
        if not chat:
            raise ApiErr(404, "گفتگو یافت نشد.", "NOT_FOUND")
        all_access = admin.role == "owner" and service.has_perm(admin.role,perms,"chats.view_all")
        if not all_access and not (chat.has_report and service.has_perm(admin.role,perms,"chats.view_reported")):
            raise ApiErr(403, "دسترسی به متن گفتگو ندارید.", "FORBIDDEN")
        query = select(ChatMessage).where(ChatMessage.chat_id == chat_id)
        if before is not None:
            query = query.where(ChatMessage.id < before)
        messages = list((await s.execute(query.order_by(ChatMessage.id.desc()).limit(limit+1))).scalars())
        has_more = len(messages) > limit
        messages = list(reversed(messages[:limit]))
        people = {u.id:u for u in (await s.execute(select(User).where(User.id.in_([chat.user_a_id,chat.user_b_id])))).scalars()}
        await service.audit(s, admin_id=admin.id, admin_name=admin.username, admin_role=admin.role,
            action="chats.messages_viewed",module="chats",target_type="chat",target_id=str(chat_id),ip=_ip(request))
        return {"messages":chat_session(chat,people,messages,chat.has_report,None)["messages"],
            "hasMore":has_more,"before":messages[0].id if messages else None}


# ---------------------------------------------------- v2.21 one-shot ----
# The panel shows a stored file_id in full so a super admin can copy it into
# the bot; these two endpoints show the ACTUAL bytes instead — but only on an
# explicit click, only for someone who may already read the transcript, and
# only once per request. Nothing is written: the download is bounded, the
# response is `Cache-Control: no-store`, and neither a file on disk nor a row
# in the database is created. The browser fetches it when «نمایش» is pressed
# and the server forgets it the moment the response is flushed.
_MEDIA_RATE = (30, 60)   # (hits, seconds) per admin


def _media_limited(admin) -> bool:
    from .limits import media_limiter
    return not media_limiter.allow(f"media:{admin.id}", *_MEDIA_RATE)


async def _one_shot_media(primary_platform: str, file_id: str,
                           kind_hint: str = "") -> Response:
    """Download a file_id once and stream it back with no caching.

    ``primary_platform`` is the platform the id was recorded on (the sender's);
    the other platform is tried as a fallback because a relayed message may
    carry an id minted on the other bot.
    """
    from . import bot as bot_mod
    from .media_inspect import kind_for, mime_for
    from .platform import PlatformError, UnsupportedMethod
    tried: set[str] = set()
    last: Exception | None = None
    for plat in (primary_platform, "telegram", "bale"):
        if not plat or plat in tried:
            continue
        tried.add(plat)
        adp = bot_mod.adapter(plat)
        if adp is None:
            continue
        try:
            data, info = await adp.fetch_file(file_id, settings.cross_media_max_bytes)
        except UnsupportedMethod as exc:
            raise ApiErr(413, "حجم رسانه از سقف مجاز نمایش بیشتر است.", "MEDIA_TOO_LARGE") from exc
        except PlatformError as exc:
            last = exc
            continue
        except Exception as exc:      # network / HTTP status — try the other bot
            last = exc
            log.warning("media preview failed on %s: %r", plat, exc)
            continue
        path = str(info.get("file_path") or "")
        kind = kind_hint or kind_for(path)
        return Response(content=data, media_type=mime_for(kind, path), headers={
            # «یک‌بارمصرف»: no cache, no revalidation, no stored copy.
            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
            "Pragma": "no-cache",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": "inline",
        })
    raise ApiErr(404, "رسانه در دسترس نیست (حذف/منقضی شده یا متعلق به ربات دیگری است).",
                 "MEDIA_UNAVAILABLE") from last


@router.get("/chats/{chat_id}/messages/{message_id}/media")
async def chat_message_media(chat_id: int, message_id: int, request: Request):
    """One-shot bytes of one stored chat message (v2.21).

    Same transcript permission as ``chat_messages`` — checked BEFORE any
    platform call — and every access is audited, exactly like reading the text.
    """
    admin, _ = await current_admin(request)
    if _media_limited(admin):
        raise ApiErr(429, "تعداد درخواست‌های نمایش رسانه زیاد است؛ کمی بعد دوباره تلاش کن.",
                     "RATE_LIMITED")
    async with db.session_scope() as s:
        perms = await service.role_permissions(s, admin.role)
        chat = await s.get(Chat, chat_id)
        if not chat:
            raise ApiErr(404, "گفتگو یافت نشد.", "NOT_FOUND")
        all_access = admin.role == "owner" and service.has_perm(admin.role, perms, "chats.view_all")
        if not all_access and not (chat.has_report
                                   and service.has_perm(admin.role, perms, "chats.view_reported")):
            raise ApiErr(403, "دسترسی به متن گفتگو ندارید.", "FORBIDDEN")
        msg = await s.get(ChatMessage, message_id)
        if msg is None or msg.chat_id != chat.id or not msg.media_file_id:
            raise ApiErr(404, "رسانه‌ای برای این پیام ثبت نشده است.", "MEDIA_NOT_FOUND")
        sender = await s.get(User, msg.sender_id)
        sender_platform = sender.platform if sender else ""
        file_id, kind = msg.media_file_id, msg.msg_type or ""
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="chats.media_viewed", module="chats",
                            target_type="message", target_id=str(message_id), ip=_ip(request),
                            details=f"chat={chat.id};type={msg.msg_type}")
    return await _one_shot_media(sender_platform, file_id, kind)


class TerminateBody(BaseModel):
    reason: str


@router.post("/chats/{chat_id}/terminate")
async def terminate_chat(chat_id: str, body: TerminateBody, request: Request):
    admin, _ = await require(request, "moderation.manage")
    async with db.session_scope() as s:
        c = await s.get(Chat, int(chat_id))
        if not c:
            raise ApiErr(404, "مکالمه یافت نشد.", "CHAT_NOT_FOUND")
        await service.end_chat(s, c, "terminated")
        c.status = "terminated"
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="chat.terminated", module="chats",
                            target_type="chat", target_id=c.id, ip=_ip(request),
                            details=body.reason)
        uas = {uid: await s.get(User, uid) for uid in (c.user_a_id, c.user_b_id)}
        # notify participants via their platform bots
        from . import bot as bot_mod
        for u in uas.values():
            if u:
                # v2.5: retire the stale chat-control panel too (v2.11: first,
                # so «chat_ended» brings back the home keyboard)
                await bot_mod.retire_controls(u, c.id)
                await bot_mod.send(u, "chat_ended")
        return chat_session(c, uas, [], c.has_report, None)


# ------------------------------------------------------- reports/mods ----
@router.get("/reports")
async def list_reports(request: Request):
    await require(request, "reports.view")
    async with db.session_scope() as s:
        rows = list((await s.execute(select(Report).order_by(
            Report.id.desc()).limit(200))).scalars())
        # v2.5 PERF: 3 queries per report -> 2 bulk queries.
        uids = {r.reporter_id for r in rows} | {r.reported_id for r in rows}
        people = {u.id: u for u in (await s.execute(
            select(User).where(User.id.in_(uids)))).scalars()} if uids else {}
        window = utcnow() - timedelta(hours=24)
        uniq_rows = (await s.execute(select(Report.reported_id, func.count(
            func.distinct(Report.reporter_id))).where(
            Report.created_at >= window).group_by(Report.reported_id))).all()
        uniq_map = {rid: cnt for rid, cnt in uniq_rows}
        # v2.14: reporter credibility (false reports in the last 30 days)
        false_rows = (await s.execute(select(Report.reporter_id, func.count(Report.id)).where(
            Report.status == "false_report",
            Report.resolved_at >= utcnow() - timedelta(days=service.FALSE_REPORT_WINDOW_DAYS))
            .group_by(Report.reporter_id))).all()
        false_map = {rid: cnt for rid, cnt in false_rows}
        out = []
        for r in rows:
            rep = people.get(r.reporter_id)
            target = people.get(r.reported_id)
            uniq = uniq_map.get(r.reported_id, 0)
            out.append({
                "id": str(r.id), "chatId": str(r.chat_id),
                "reporter": {"userId": str(r.reporter_id), "publicId": rep.public_id if rep else "?",
                             "displayName": rep.display_name if rep else "?",
                             "platform": rep.platform if rep else "?",
                             "reportsSent": rep.reports_sent if rep else 0,
                             "falseReports30d": false_map.get(r.reporter_id, 0)},
                "reported": {"userId": str(r.reported_id), "publicId": target.public_id if target else "?",
                             "displayName": target.display_name if target else "?",
                             "platform": target.platform if target else "?",
                             "uniqueReports24h": uniq,
                             "previousViolations": target.ban_count if target else 0},
                # v2.2: user-chosen reasons (bad_name/abuse/spam/other) + legacy values
                "reason": r.reason if r.reason in ("bad_name", "abuse", "spam", "other",
                                                   "harassment", "inappropriate_media",
                                                   "external_link", "underage_suspicion",
                                                   "fraud", "anon_message")
                          else "other",
                "details": r.details, "status": r.status,
                "evidence": r.evidence or [], "trusted": bool(r.trusted),
                "autoBanTriggered": r.auto_ban_triggered, "createdAt": iso(r.created_at),
                "resolvedBy": r.resolved_by or "", "resolvedAt": iso(r.resolved_at)})
        return out


@router.get("/reports/{report_id}/conversation")
async def report_conversation(report_id: int, request: Request,
                              limit: int = Query(200, ge=1, le=300)):
    """v2.13: the conversation behind a report, right inside «رسیدگی».
    Same rule as the chat monitor: a reported chat needs chats.view_reported
    (or the owner's view_all). Every view is audited."""
    admin, _ = await require(request, "reports.view")
    async with db.session_scope() as s:
        perms = await service.role_permissions(s, admin.role)
        r = await s.get(Report, report_id)
        if not r:
            raise ApiErr(404, "گزارش یافت نشد.", "REPORT_NOT_FOUND")
        if not (service.has_perm(admin.role, perms, "chats.view_reported")
                or (admin.role == "owner" and service.has_perm(admin.role, perms, "chats.view_all"))):
            raise ApiErr(403, "دسترسی به متن گفتگو ندارید.", "FORBIDDEN")
        base = {"reportId": str(r.id), "chatId": str(r.chat_id) if r.chat_id else None,
                "reportedAt": iso(r.created_at), "reporterId": str(r.reporter_id),
                "reportedId": str(r.reported_id)}
        chat = await s.get(Chat, r.chat_id) if r.chat_id else None
        if chat is None:
            return {**base, "available": False, "messages": [], "hasMore": False,
                    "note": "این گزارش مربوط به پیام ناشناس است و گفتگوی ثبت‌شده‌ای ندارد."}
        # the messages up to (and shortly after) the report — what the reporter saw
        cutoff = r.created_at + timedelta(minutes=5)
        rows = list((await s.execute(select(ChatMessage).where(
            ChatMessage.chat_id == chat.id, ChatMessage.created_at <= cutoff)
            .order_by(ChatMessage.id.desc()).limit(limit + 1))).scalars())
        has_more = len(rows) > limit
        rows = list(reversed(rows[:limit]))
        people = {u.id: u for u in (await s.execute(select(User).where(
            User.id.in_([chat.user_a_id, chat.user_b_id])))).scalars()}
        if len(people) < 2:
            return {**base, "available": False, "messages": [], "hasMore": False,
                    "note": "حساب یکی از طرفین حذف شده و متن گفتگو در دسترس نیست."}
        await service.audit(s, admin_id=admin.id, admin_name=admin.username, admin_role=admin.role,
                            action="reports.conversation_viewed", module="reports",
                            target_type="report", target_id=str(r.id), ip=_ip(request))
        sess = chat_session(chat, people, rows, True, r.id)
        return {**base, "available": True, "participants": sess["participants"],
                "messages": sess["messages"], "hasMore": has_more,
                "chatStatus": sess["status"], "startedAt": sess["startedAt"]}


REPORT_ACTIONS = {"dismiss", "warn", "temp_ban_24h", "perm_ban", "false_report"}


class ResolveBody(BaseModel):
    action: str
    note: str = Field("", max_length=1000)


@router.post("/reports/{report_id}/resolve")
async def resolve_report(report_id: str, body: ResolveBody, request: Request):
    admin, _ = await require(request, "reports.resolve")
    if body.action not in REPORT_ACTIONS:
        raise ApiErr(400, "اقدام نظارتی نامعتبر است.", "INVALID_ACTION")
    async with db.session_scope() as s:
        r = await s.get(Report, int(report_id))
        if not r:
            raise ApiErr(404, "گزارش یافت نشد.", "REPORT_NOT_FOUND")
        false_reporter = None
        if body.action == "false_report":
            # v2.14: strike for the reporter + deterrent notice
            false_reporter = await service.mark_false_report(s, r, admin.username)
        else:
            r.status = "dismissed" if body.action == "dismiss" else "action_taken"
            r.resolved_by = admin.username
            r.resolved_at = utcnow()
        if body.action in ("temp_ban_24h", "perm_ban"):
            target = await s.get(User, r.reported_id)
            if target:
                await service.ban_user(s, target,
                                       "permanent" if body.action == "perm_ban" else "temporary",
                                       "manual_admin", f"اقدام بر اساس گزارش #{r.id}: {body.note}",
                                       f"web:{admin.username}", hours=24)
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="report.resolved", module="reports",
                            target_type="report", target_id=r.id, ip=_ip(request),
                            details=f"{body.action} — {body.note}")
        out = {"ok": True, "id": str(r.id), "status": r.status,
               "resolvedBy": r.resolved_by, "resolvedAt": iso(r.resolved_at)}
        warn_target = await s.get(User, r.reported_id) if body.action == "warn" else None
    if false_reporter is not None and false_reporter.status != "deleted":
        from .bot_admin import notify_false_reporter
        out["reporterNotified"] = await notify_false_reporter(false_reporter)
    if warn_target is not None and warn_target.status != "deleted":
        # v2.13: «ارسال اخطار رسمی» really reaches the user now
        from . import bot as bot_mod, i18n as i18n_mod
        adp = bot_mod.adapter(warn_target.platform)
        try:
            if adp is None:
                raise RuntimeError("no adapter")
            await adp.send_message(warn_target.platform_user_id,
                                   i18n_mod.tr(warn_target.language or "fa", "report_warning"))
            out["warningDelivered"] = True
        except Exception:  # noqa: BLE001 — the decision is recorded either way
            log.warning("report warning could not be delivered to user %s", warn_target.id)
            out["warningDelivered"] = False
    return out


@router.get("/moderation")
async def moderation_all(request: Request):
    await require(request, "moderation.manage")
    async with db.session_scope() as s:
        dic = (await s.execute(select(DictionaryWord).order_by(DictionaryWord.id.desc()))).scalars()
        alw = (await s.execute(select(AllowlistPhrase).order_by(AllowlistPhrase.id.desc()))).scalars()
        cfg = await service.get_setting(s, "moderation")
        vio = (await s.execute(select(ViolationLog).order_by(ViolationLog.id.desc()).limit(200))).scalars()
        users_by_id = {}
        out_v = []
        for v in vio:
            if v.user_id not in users_by_id:
                users_by_id[v.user_id] = await s.get(User, v.user_id)
            u = users_by_id.get(v.user_id)
            out_v.append({"id": str(v.id), "userId": str(v.user_id),
                          "userDisplayName": u.display_name if u else "?",
                          "platform": u.platform if u else "?", "rule": v.rule,
                          "snippet": v.snippet, "actionTaken": v.action_taken,
                          "createdAt": iso(v.created_at)})
        return {"dictionary": [{"id": str(d.id), "word": d.word, "severity": d.severity,
                                "action": d.action, "matchCount30d": d.match_count,
                                "addedBy": d.added_by, "createdAt": iso(d.created_at)} for d in dic],
                "allowlist": [{"id": str(a.id), "phrase": a.phrase, "note": a.note,
                               "addedBy": a.added_by, "createdAt": iso(a.created_at)} for a in alw],
                "config": {"blockUrls": cfg.get("blockUrls", True),
                           "blockTelegramHandles": cfg.get("blockTelegramHandles", True),
                           "blockPhoneNumbers": cfg.get("blockPhoneNumbers", True),
                           "blockInstagramIds": cfg.get("blockInstagramIds", True),
                           "autoBanReportThreshold": cfg.get("autoBanReportThreshold", 3),
                           "autoBanWindowHours": cfg.get("autoBanWindowHours", 24),
                           "autoBanDurationHours": cfg.get("autoBanDurationHours", 24),
                           **{k: cfg.get(k) for k in REPORT_GUARD_KEYS}},
                "violations": out_v}


class WordBody(BaseModel):
    word: str
    severity: str = "high"
    action: str = "block_and_warn"


@router.post("/moderation/dictionary")
async def add_word(body: WordBody, request: Request):
    admin, _ = await require(request, "moderation.manage")
    async with db.session_scope() as s:
        w = DictionaryWord(word=body.word.strip()[:60], severity=body.severity,
                           action=body.action, added_by=admin.username)
        s.add(w)
        await s.flush()
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="moderation.word_added",
                            module="moderation", target_type="dictionary", target_id=w.word,
                            ip=_ip(request), details=f"افزودن عبارت ({body.severity})")
        return {"id": str(w.id), "word": w.word, "severity": w.severity, "action": w.action,
                "matchCount30d": 0, "addedBy": w.added_by, "createdAt": iso(w.created_at)}


@router.delete("/moderation/dictionary/{wid}")
async def del_word(wid: str, request: Request):
    await require(request, "moderation.manage")
    async with db.session_scope() as s:
        await s.execute(delete(DictionaryWord).where(DictionaryWord.id == int(wid)))
    return Response(status_code=204)


class AllowBody(BaseModel):
    phrase: str
    note: str = ""


@router.post("/moderation/allowlist")
async def add_allow(body: AllowBody, request: Request):
    admin, _ = await require(request, "moderation.manage")
    async with db.session_scope() as s:
        a = AllowlistPhrase(phrase=body.phrase.strip()[:60], note=body.note[:120],
                            added_by=admin.username)
        s.add(a)
        await s.flush()
        return {"id": str(a.id), "phrase": a.phrase, "note": a.note,
                "addedBy": a.added_by, "createdAt": iso(a.created_at)}


@router.delete("/moderation/allowlist/{aid}")
async def del_allow(aid: str, request: Request):
    await require(request, "moderation.manage")
    async with db.session_scope() as s:
        await s.execute(delete(AllowlistPhrase).where(AllowlistPhrase.id == int(aid)))
    return Response(status_code=204)


class ModConfigBody(BaseModel):
    blockUrls: bool | None = None
    blockTelegramHandles: bool | None = None
    blockPhoneNumbers: bool | None = None
    blockInstagramIds: bool | None = None
    autoBanReportThreshold: int | None = None
    autoBanWindowHours: int | None = None
    autoBanDurationHours: int | None = None
    # v2.14 anti-fake reporting
    reportMinChatSeconds: int | None = Field(None, ge=0, le=3600)
    reportMinPartnerMessages: int | None = Field(None, ge=1, le=6)
    reportDailyLimit: int | None = Field(None, ge=0, le=100)
    reportFalseLimit: int | None = Field(None, ge=0, le=50)
    reportSuspendDays: int | None = Field(None, ge=0, le=365)
    autoBanMinReporterAgeHours: int | None = Field(None, ge=0, le=24 * 365)
    autoBanMinReporterChats: int | None = Field(None, ge=0, le=1000)


REPORT_GUARD_KEYS = ("reportMinChatSeconds", "reportMinPartnerMessages", "reportDailyLimit",
                     "reportFalseLimit", "reportSuspendDays", "autoBanMinReporterAgeHours",
                     "autoBanMinReporterChats")


@router.patch("/moderation/config")
async def patch_mod_config(body: ModConfigBody, request: Request):
    admin, _ = await require(request, "moderation.manage")
    async with db.session_scope() as s:
        cfg = await service.get_setting(s, "moderation")
        for k, v in body.model_dump(exclude_none=True).items():
            if k == "autoBanReportThreshold" and v < 1:
                continue
            cfg[k] = v
        await service.set_setting(s, "moderation", cfg)
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="moderation.config_updated",
                            module="moderation", target_type="config", target_id="filters",
                            ip=_ip(request), details="بروزرسانی فیلترها")
        return {"blockUrls": cfg["blockUrls"], "blockTelegramHandles": cfg["blockTelegramHandles"],
                "blockPhoneNumbers": cfg["blockPhoneNumbers"],
                "blockInstagramIds": cfg["blockInstagramIds"],
                "autoBanReportThreshold": cfg["autoBanReportThreshold"],
                "autoBanWindowHours": cfg["autoBanWindowHours"],
                "autoBanDurationHours": cfg["autoBanDurationHours"],
                **{k: cfg.get(k) for k in REPORT_GUARD_KEYS}}


# ---------------------------------------------------------- bans/appeals ----
@router.get("/bans")
async def bans_all(request: Request):
    await require(request, "bans.manage")
    async with db.session_scope() as s:
        for b in (await s.execute(select(Ban).where(Ban.status == "active"))).scalars():
            if b.type == "temporary" and b.expires_at and b.expires_at < utcnow():
                b.status = "expired"
        bans = list((await s.execute(select(Ban).order_by(Ban.id.desc()).limit(300))).scalars())
        appeals = list((await s.execute(select(Appeal).order_by(
            Appeal.id.desc()).limit(300))).scalars())
        # v2.5 PERF: one bulk fetch instead of a cache-miss-prone s.get() loop.
        uids = {b.user_id for b in bans} | {a.user_id for a in appeals}
        people = {u.id: u for u in (await s.execute(
            select(User).where(User.id.in_(uids)))).scalars()} if uids else {}
        ban_by_id = {b.id: b for b in bans}

        async def uof(uid):
            return people.get(uid)
        ban_out = []
        for b in bans:
            u = await uof(b.user_id)
            ban_out.append({"id": str(b.id), "userId": str(b.user_id),
                            "publicId": u.public_id if u else "?",
                            "userDisplayName": u.display_name if u else "?",
                            "platform": u.platform if u else "?", "type": b.type,
                            "source": b.source, "reason": b.reason, "status": b.status,
                            "issuedBy": b.issued_by, "issuedAt": iso(b.issued_at),
                            "expiresAt": iso(b.expires_at), "appealEligible": b.type == "permanent"})
        app_out = []
        for a in appeals:
            u = await uof(a.user_id)
            ban = ban_by_id.get(a.ban_id)
            app_out.append({"id": str(a.id), "banId": str(a.ban_id), "userId": str(a.user_id),
                            "publicId": u.public_id if u else "?",
                            "userDisplayName": u.display_name if u else "?",
                            "platform": u.platform if u else "?",
                            "banReason": ban.reason if ban else "?",
                            "appealMessage": a.message, "status": a.status,
                            "submittedAt": iso(a.submitted_at),
                            "reviewedBy": a.reviewed_by or "",
                            "reviewNote": a.review_note or "",
                            "reviewedAt": iso(a.reviewed_at)})
        return {"bans": ban_out, "appeals": app_out}


class ReasonBody(BaseModel):
    reason: str


@router.post("/bans/{ban_id}/revoke")
async def revoke_ban(ban_id: str, body: ReasonBody, request: Request):
    admin, _ = await require(request, "bans.manage")
    async with db.session_scope() as s:
        b = await s.get(Ban, int(ban_id))
        if not b:
            raise ApiErr(404, "رکورد مسدودیت یافت نشد.", "BAN_NOT_FOUND")
        b.status = "revoked"
        u = await s.get(User, b.user_id)
        if u:
            u.status = "active"
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="ban.revoked", module="bans",
                            target_type="ban", target_id=b.id, ip=_ip(request), details=body.reason)
        return {"ok": True, "status": "revoked"}


class AppealBody(BaseModel):
    decision: str
    note: str


@router.post("/bans/appeals/{appeal_id}/review")
async def review_appeal(appeal_id: str, body: AppealBody, request: Request):
    admin, _ = await require(request, "appeals.review")
    async with db.session_scope() as s:
        a = await s.get(Appeal, int(appeal_id))
        if not a:
            raise ApiErr(404, "درخواست اعتراض یافت نشد.", "APPEAL_NOT_FOUND")
        a.status = body.decision
        a.review_note = body.note
        a.reviewed_by = admin.username
        a.reviewed_at = utcnow()
        if body.decision == "approved":
            b = await s.get(Ban, a.ban_id)
            if b:
                b.status = "revoked"
            u = await s.get(User, a.user_id)
            if u:
                u.status = "active"
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role,
                            action="appeal.approved" if body.decision == "approved" else "appeal.rejected",
                            module="bans", target_type="appeal", target_id=a.id,
                            ip=_ip(request), details=body.note)
        return {"ok": True, "status": a.status}


# ------------------------------------------------------------- economy ----
@router.get("/economy/ledger.csv")
async def economy_ledger_csv(request: Request, dateFrom: str = "", dateTo: str = "",
                             platform: str = "", kind: str = "", userId: int | None = None):
    await require_owner(request)
    from .economy_health import bounds, ledger_query
    from fastapi.responses import StreamingResponse
    import csv, io
    if platform not in ("", "telegram", "bale"):
        raise ApiErr(400, "پلتفرم نامعتبر است.", "BAD_PLATFORM")
    try:
        start,end = bounds(dateFrom,dateTo)
    except ValueError:
        raise ApiErr(400, "بازه زمانی نامعتبر است.", "BAD_DATE")
    async def chunks():
        buf=io.StringIO();writer=csv.writer(buf)
        yield "\ufeff"
        writer.writerow(["id","user_id","type","amount","balance_after","reference","created_at"])
        yield buf.getvalue();buf.seek(0);buf.truncate(0)
        async with db.session_scope() as s:
            result=await s.stream_scalars(ledger_query(start,end,platform,kind,userId)
                .order_by(CoinTransaction.id).execution_options(yield_per=250))
            try:
                async for row in result:
                    def safe(value):
                        # Spreadsheet formula injection protection; signed coin
                        # amounts remain numeric, untrusted labels are quoted.
                        return "'"+value if isinstance(value,str) and value.lstrip(" \t\r\n")[:1] in ("=","+","-","@") else value
                    writer.writerow([safe(v) for v in (row.id,row.user_id,row.type,row.amount,
                        row.balance_after,row.reference_id,row.created_at.isoformat())])
                    yield buf.getvalue();buf.seek(0);buf.truncate(0)
            finally:
                await result.close()
    return StreamingResponse(chunks(),media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="economy-ledger.csv"',"Cache-Control":"no-store"})


@router.get("/economy/health")
async def economy_health(request: Request, dateFrom: str = "", dateTo: str = "", platform: str = "",
                         kind: str = "", userId: int | None = None, page: int = Query(1, ge=1),
                         pageSize: int = Query(50, ge=1, le=200)):
    admin, _ = await require(request, "economy.view")
    if admin.role != "owner":
        raise ApiErr(403, "این گزارش مخصوص سوپرادمین است.", "FORBIDDEN")
    from . import economy_health as health
    if platform not in ("", "telegram", "bale"):
        raise ApiErr(400, "پلتفرم نامعتبر است.", "BAD_PLATFORM")
    try:
        start, end = health.bounds(dateFrom, dateTo)
    except ValueError:
        raise ApiErr(400, "بازه زمانی نامعتبر است.", "BAD_DATE")
    async with db.session_scope() as s:
        if s.bind.dialect.name == "postgresql":
            from sqlalchemy import text as sql_text
            await s.execute(sql_text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ"))
        result = await health.report(s, start, end, platform, kind, userId, page, pageSize)
        result["config"] = await service.get_setting(s, "economy")
        await service.audit(s, admin_id=admin.id, admin_name=admin.username, admin_role=admin.role,
            action="economy.health_viewed", module="economy", ip=_ip(request))
        return result


@router.get("/economy")
async def economy_all(request: Request):
    await require(request, "economy.view")
    async with db.session_scope() as s:
        eco = await service.get_setting(s, "economy")
        store = await service.get_setting(s, "store")
        txns = (await s.execute(select(CoinTransaction).order_by(
            CoinTransaction.id.desc()).limit(300))).scalars()
        users = (await s.execute(select(User).order_by(User.id.desc()).limit(300))).scalars()
        umap = {u.id: u for u in users}
        wallet_total = int(await s.scalar(select(func.coalesce(func.sum(User.coin_balance), 0))) or 0)
        wallet_holders = int(await s.scalar(select(func.count(User.id)).where(User.coin_balance > 0)) or 0)
        return {"walletCoinsTotal": wallet_total, "walletHolders": wallet_holders,
                "config": {"initialReward": eco["initialReward"], "messageCost": eco["messageCost"],
                           "dailyBonus": eco["dailyBonus"],
                           "genderFilterMatchCost": eco["genderFilterMatchCost"],
                           "referralRewardPerParty": eco["referralRewardPerParty"],
                           # v2.10: lifetime purchase commission for inviters
                           "referralCommissionPercent": eco.get("referralCommissionPercent", 20),
                           "referralMinWithdrawToman": eco.get("referralMinWithdrawToman", 100000),
                           # v2.2: coin-store conversion rates (changeable)
                           "tomanPerCoin": store.get("tomanPerCoin", 500),
                           "coinsPerStar": store.get("coinsPerStar", 20),
                           "customMinCoins": store.get("customMinCoins", 10),
                           "customMaxCoins": store.get("customMaxCoins", 5000),
                           "updatedAt": eco.get("updatedAt") or "",
                           "updatedBy": eco.get("updatedBy") or "system"},
                "transactions": [coin_txn(t, umap.get(t.user_id)) for t in txns],
                "users": [app_user(u) for u in users if u.status != "deleted"]}


class EconomyBody(BaseModel):
    initialReward: int
    messageCost: int
    dailyBonus: int
    genderFilterMatchCost: int
    referralRewardPerParty: int
    referralCommissionPercent: int | None = Field(default=None, ge=0, le=90)
    referralMinWithdrawToman: int | None = Field(default=None, ge=1000, le=100_000_000)
    tomanPerCoin: int | None = None
    coinsPerStar: int | None = None
    customMinCoins: int | None = None
    customMaxCoins: int | None = None


@router.put("/economy/config")
async def economy_update(body: EconomyBody, request: Request):
    admin, _ = await require(request, "economy.configure")
    async with db.session_scope() as s:
        eco = await service.get_setting(s, "economy")
        store = await service.get_setting(s, "store")
        eco.update(body.model_dump(exclude_none=True, include={
            "initialReward", "messageCost", "dailyBonus",
            "genderFilterMatchCost", "referralRewardPerParty",
            "referralCommissionPercent", "referralMinWithdrawToman"}))
        for k in ("tomanPerCoin", "coinsPerStar", "customMinCoins", "customMaxCoins"):
            v = getattr(body, k)
            if v is not None and int(v) > 0:
                store[k] = int(v)
        eco["updatedBy"] = admin.username
        eco["updatedAt"] = utcnow().isoformat()
        await service.set_setting(s, "economy", eco)
        await service.set_setting(s, "store", store)
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="economy.config_updated",
                            module="economy", target_type="economy_config", target_id="global",
                            ip=_ip(request),
                            details=f"ثبت‌نام:{body.initialReward} | پیام:{body.messageCost} | "
                                    f"روزانه:{body.dailyBonus} | فیلتر:{body.genderFilterMatchCost} | "
                                    f"دعوت:{body.referralRewardPerParty} | "
                                    f"سهم دعوت:{eco.get('referralCommissionPercent')}٪ | "
                                    f"حداقل برداشت:{eco.get('referralMinWithdrawToman')} | "
                                    f"تومان/سکه:{store.get('tomanPerCoin')} | "
                                    f"سکه/استارز:{store.get('coinsPerStar')}")
        return {"initialReward": eco["initialReward"], "messageCost": eco["messageCost"],
                "dailyBonus": eco["dailyBonus"], "genderFilterMatchCost": eco["genderFilterMatchCost"],
                "referralRewardPerParty": eco["referralRewardPerParty"],
                "referralCommissionPercent": eco.get("referralCommissionPercent", 20),
                "referralMinWithdrawToman": eco.get("referralMinWithdrawToman", 100000),
                "tomanPerCoin": store.get("tomanPerCoin", 500),
                "coinsPerStar": store.get("coinsPerStar", 20),
                "customMinCoins": store.get("customMinCoins", 10),
                "customMaxCoins": store.get("customMaxCoins", 5000),
                "updatedAt": eco["updatedAt"], "updatedBy": eco["updatedBy"]}


@router.get("/store/packages")
async def store_packages(request: Request):
    await require(request, "store.manage")
    async with db.session_scope() as s:
        pkgs = list((await s.execute(select(StorePackage).order_by(StorePackage.coins))).scalars())
        # v2.5 PERF: one grouped query instead of one COUNT per package.
        since30 = utcnow() - timedelta(days=30)
        sales_rows = (await s.execute(select(Payment.package_id, func.count(Payment.id)).where(
            Payment.status == "succeeded", Payment.created_at >= since30,
            Payment.package_id.isnot(None)).group_by(Payment.package_id))).all()
        sales_map = {pid: cnt for pid, cnt in sales_rows}
        out = []
        for p in pkgs:
            sales = sales_map.get(p.id, 0)
            out.append({"id": p.id, "coins": p.coins, "title": p.title, "badge": p.badge or "",
                        "telegramStarsPrice": p.telegram_stars_price,
                        "baleTomanPrice": p.bale_toman_price, "active": p.active,
                        "telegramEnabled": p.telegram_enabled, "baleEnabled": p.bale_enabled,
                        "sales30d": sales})
        return out


class PackagePatch(BaseModel):
    telegramStarsPrice: int | None = None
    baleTomanPrice: int | None = None
    active: bool | None = None
    telegramEnabled: bool | None = None
    baleEnabled: bool | None = None


@router.patch("/store/packages/{pid}")
async def patch_package(pid: str, body: PackagePatch, request: Request):
    admin, _ = await require(request, "store.manage")
    # v2.4.4 fix: the API uses camelCase field names but the StorePackage
    # columns are snake_case — setattr() with the raw key silently set a
    # plain Python attribute, SQLAlchemy ignored it and the PATCH returned
    # 200 WITHOUT persisting anything (package price edits never saved).
    col_map = {"telegramStarsPrice": "telegram_stars_price",
               "baleTomanPrice": "bale_toman_price",
               "active": "active",
               "telegramEnabled": "telegram_enabled",
               "baleEnabled": "bale_enabled"}
    async with db.session_scope() as s:
        p = await s.get(StorePackage, pid)
        if not p:
            raise ApiErr(404, "بسته سکه یافت نشد.", "PACKAGE_NOT_FOUND")
        for k, v in body.model_dump(exclude_none=True).items():
            setattr(p, col_map.get(k, k), v)
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="store.package_updated",
                            module="payments", target_type="coin_package", target_id=p.id,
                            ip=_ip(request), details=f"بروزرسانی بسته {p.coins} سکه‌ای")
        return {"id": p.id, "coins": p.coins, "title": p.title, "badge": p.badge or "",
                "telegramStarsPrice": p.telegram_stars_price, "baleTomanPrice": p.bale_toman_price,
                "active": p.active, "telegramEnabled": p.telegram_enabled,
                "baleEnabled": p.bale_enabled, "sales30d": 0}


@router.get("/payments")
async def list_payments(request: Request):
    await require(request, "payments.view")
    async with db.session_scope() as s:
        rows = list((await s.execute(select(Payment).order_by(
            Payment.id.desc()).limit(300))).scalars())
        uids = {p.user_id for p in rows}
        people = {u.id: u for u in (await s.execute(
            select(User).where(User.id.in_(uids)))).scalars()} if uids else {}
        out = []
        for p in rows:
            u = people.get(p.user_id)
            # Overhaul §33: stored amounts are Rial for Bale; the panel shows
            # Toman (amount / 10) for display only — nothing is rewritten.
            if p.currency == "XTR":
                display = f"⭐ {p.amount:,} Stars".replace(",", "٬")
            else:
                display = f"{p.amount // 10:,} Toman".replace(",", "٬")
            out.append({"id": str(p.id), "referenceCode": (p.telegram_payment_charge_id or "?")[:24],
                        "gateway": "telegram_stars" if p.platform == "telegram" else "bale_pay",
                        "userId": str(p.user_id), "userDisplayName": u.display_name if u else "?",
                        "packageCoins": p.coins,
                        "amountDisplay": display,
                        "amountNumeric": p.amount, "currency": p.currency, "status": p.status,
                        "failureReason": p.failure_reason or "",
                        "createdAt": iso(p.created_at), "refundedAt": iso(p.refunded_at),
                        "refundedBy": p.refunded_by or ""})
        return out


@router.post("/payments/{payment_id}/refund")
async def refund_payment(payment_id: str, body: ReasonBody, request: Request):
    admin, _ = await require(request, "payments.refund")
    from . import orders
    try:
        await orders.refund(int(payment_id),admin.username)
    except (ValueError, orders.RefundError) as exc:
        raise ApiErr(409,str(exc),getattr(exc,"code","INVALID_ID"))
    async with db.session_scope() as s:
        await service.audit(s,admin_id=admin.id,admin_name=admin.username,admin_role=admin.role,
            action="payment.refunded",module="payments",target_type="payment",target_id=payment_id,
            ip=_ip(request),details=body.reason)
    return {"ok":True,"status":"refunded"}


@router.get("/referrals")
async def list_referrals(request: Request):
    await require(request, "referrals.view")
    async with db.session_scope() as s:
        rows = list((await s.execute(select(Referral).order_by(
            Referral.id.desc()).limit(300))).scalars())
        uids = {r.referrer_id for r in rows} | {r.referred_id for r in rows}
        people = {u.id: u for u in (await s.execute(
            select(User).where(User.id.in_(uids)))).scalars()} if uids else {}
        eco = await service.get_setting(s, "economy")
        out = []
        for r in rows:
            ref = people.get(r.referrer_id)
            new = people.get(r.referred_id)
            out.append({"id": str(r.id), "code": r.code,
                        "link": f"https://t.me/?start=ref_{r.code}",
                        "referrerId": str(r.referrer_id),
                        "referrerName": ref.display_name if ref else "?",
                        "referrerPlatform": ref.platform if ref else "?",
                        "referredId": str(r.referred_id),
                        "referredName": new.display_name if new else "?",
                        "referredPlatform": new.platform if new else "?",
                        "rewardCoinsPerParty": eco["referralRewardPerParty"],
                        "status": r.status, "fraudScore": r.fraud_score,
                        "fraudReasons": r.fraud_reasons or [], "createdAt": iso(r.created_at)})
        return out


class StatusBody(BaseModel):
    status: str


@router.patch("/referrals/{rid}")
async def patch_referral(rid: str, body: StatusBody, request: Request):
    admin, _ = await require(request, "referrals.view")
    async with db.session_scope() as s:
        r = await s.get(Referral, int(rid))
        if not r:
            raise ApiErr(404, "رکورد دعوت یافت نشد.", "REFERRAL_NOT_FOUND")
        r.status = body.status
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="referral.status_changed",
                            module="economy", target_type="referral", target_id=r.id,
                            ip=_ip(request), details=f"وضعیت: {body.status}")
        return {"ok": True, "status": r.status}


@router.get("/daily-rewards")
async def daily_rewards(request: Request):
    await require(request, "daily_rewards.manage")
    async with db.session_scope() as s:
        eco = await service.get_setting(s, "economy")
        app_cfg = await service.get_setting(s, "app")
        rows = (await s.execute(select(DailyClaim).order_by(DailyClaim.id.desc()).limit(200))).scalars()
        out = []
        for c in rows:
            u = await s.get(User, c.user_id)
            out.append({"id": str(c.id), "userId": str(c.user_id),
                        "userDisplayName": u.display_name if u else "?",
                        "platform": u.platform if u else "?", "streakDay": 1,
                        "coinsAwarded": c.coins, "claimedAt": iso(c.claimed_at)})
        return {"claims": out, "dailyBonusCoins": eco["dailyBonus"],
                "enabled": app_cfg.get("enableDailyRewards", True)}


class DailyBody(BaseModel):
    dailyBonusCoins: int
    enabled: bool


@router.patch("/daily-rewards/config")
async def daily_config(body: DailyBody, request: Request):
    admin, _ = await require(request, "daily_rewards.manage")
    async with db.session_scope() as s:
        eco = await service.get_setting(s, "economy")
        eco["dailyBonus"] = body.dailyBonusCoins
        await service.set_setting(s, "economy", eco)
        app_cfg = await service.get_setting(s, "app")
        app_cfg["enableDailyRewards"] = body.enabled
        await service.set_setting(s, "app", app_cfg)
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="daily_rewards.updated",
                            module="economy", target_type="daily_rewards", target_id="global",
                            ip=_ip(request), details=f"مقدار: {body.dailyBonusCoins} / فعال: {body.enabled}")
    return Response(status_code=204)


# ------------------------------------------------------ media/matching ----
MEDIA_META = {
    "text": ("متن", "پیام‌های متنی", "full", "full"),
    "photo": ("عکس", "تصاویر", "full", "full"),
    "voice": ("پیام صوتی", "ویس", "full", "full"),
    "video": ("ویدیو", "فایل ویدیویی", "full", "full"),
    "document": ("فایل", "اسناد و فایل‌های عمومی", "full", "full"),
    "audio": ("موزیک", "فایل صوتی", "full", "full"),
    "sticker": ("استیکر", "استیکر", "full", "unsupported"),
    "gif": ("گیف", "فایل متحرک (animation)", "full", "full"),
    "location": ("موقعیت", "اشتراک مکان", "full", "full"),
    "contact": ("مخاطب", "اشتراک شماره تماس", "full", "full"),
    "video_note": ("پیام ویدیویی دایره‌ای", "ویدیو نوت", "full", "unsupported"),
    "poll": ("نظرسنجی", "نظرسنجی", "full", "unsupported"),
}


@router.get("/settings/media")
async def media_list(request: Request):
    await require(request, "media.configure")
    async with db.session_scope() as s:
        rows = (await s.execute(select(MediaType).order_by(MediaType.key))).scalars()
        out = []
        for m in rows:
            label, desc, tg, bale = MEDIA_META.get(m.key, (m.key, "", "full", "full"))
            out.append({"id": m.key, "key": m.key, "label": label, "description": desc,
                        "enabled": m.enabled, "telegramSupport": tg, "baleSupport": bale,
                        "maxSizeMb": 20, "notes": None})
        return out


class EnabledBody(BaseModel):
    enabled: bool


@router.patch("/settings/media/{mid}")
async def media_toggle(mid: str, body: EnabledBody, request: Request):
    admin, _ = await require(request, "media.configure")
    async with db.session_scope() as s:
        m = await s.get(MediaType, mid)
        if not m:
            raise ApiErr(404, "تنظیم رسانه یافت نشد.", "NOT_FOUND")
        m.enabled = body.enabled
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="media.toggled", module="settings",
                            target_type="media_type", target_id=m.key, ip=_ip(request),
                            details=f"{m.key}: {'فعال' if body.enabled else 'غیرفعال'}")
        label, desc, tg, bale = MEDIA_META.get(m.key, (m.key, "", "full", "full"))
        return {"id": m.key, "key": m.key, "label": label, "description": desc,
                "enabled": m.enabled, "telegramSupport": tg, "baleSupport": bale,
                "maxSizeMb": 20, "notes": None}


@router.get("/settings/matching")
async def matching_get(request: Request):
    await require(request, "matching.configure")
    async with db.session_scope() as s:
        cfg = await service.get_setting(s, "matching")
        eco = await service.get_setting(s, "economy")
        return {"enabled": cfg["enabled"], "maxQueueSize": cfg["maxQueueSize"],
                "searchTimeoutSec": cfg["searchTimeoutSec"], "idleTimeoutSec": cfg["idleTimeoutSec"],
                "repeatMatchCooldownMin": cfg["repeatMatchCooldownMin"],
                "genderFilterEnabled": cfg["genderFilterEnabled"],
                "genderFilterCostCoins": eco["genderFilterMatchCost"],
                # v2.4: age-group separation removed by product decision —
                # matching is open to all ages (chats are fully moderated).
                "strictAgeGroupMinorLocked": False, "strictAgeGroupAdultLocked": False,
                "crossPlatformAlwaysEnabled": True}


class MatchingBody(BaseModel):
    enabled: bool | None = None
    maxQueueSize: int | None = None
    searchTimeoutSec: int | None = None
    idleTimeoutSec: int | None = None
    repeatMatchCooldownMin: int | None = None
    genderFilterEnabled: bool | None = None


@router.patch("/settings/matching")
async def matching_patch(body: MatchingBody, request: Request):
    admin, _ = await require(request, "matching.configure")
    async with db.session_scope() as s:
        cfg = await service.get_setting(s, "matching")
        # locked invariants are hard-ignored server-side (never writable)
        cfg.update({k: v for k, v in body.model_dump(exclude_none=True).items()})
        await service.set_setting(s, "matching", cfg)
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="matching.updated", module="settings",
                            target_type="matching", target_id="engine",
                            ip=_ip(request), details=str(body.model_dump(exclude_none=True)))
    return await matching_get(request)


# ---------------------------------------------------------- broadcasts ----
@router.get("/broadcasts")
async def list_broadcasts(request: Request):
    await require(request, "broadcast.send")
    async with db.session_scope() as s:
        rows = (await s.execute(select(BroadcastCampaign).order_by(
            BroadcastCampaign.id.desc()).limit(100))).scalars()
        return [{"id": str(b.id), "title": b.title, "message": b.message, "audience": b.audience,
                 "audienceLabel": b.audience_label, "targetCount": b.target_count,
                 "deliveredCount": b.delivered_count, "failedCount": b.failed_count,
                 "rateLimitPerSec": b.rate_limit_per_sec, "status": b.status,
                 "scheduledFor": iso(b.scheduled_for), "createdBy": b.created_by,
                 "createdAt": iso(b.created_at),
                 "failureSummary": b.failure_summary or []} for b in rows]


class BroadcastBody(BaseModel):
    title: str
    message: str
    audience: str = "all"
    rateLimitPerSec: int = 20
    scheduledFor: str | None = None


@router.post("/broadcasts")
async def create_broadcast(body: BroadcastBody, request: Request):
    admin, _ = await require(request, "broadcast.send")
    from datetime import datetime, timezone
    scheduled = None
    if body.scheduledFor:
        try:
            # v2.5 FIX: "Z" was stripped instead of parsed, so a UTC timestamp
            # was stored as a naive local time (off by the server's offset) and
            # the campaign fired hours late.
            scheduled = datetime.fromisoformat(body.scheduledFor.replace("Z", "+00:00"))
            if scheduled.tzinfo is not None:
                scheduled = scheduled.astimezone(timezone.utc).replace(tzinfo=None)
        except ValueError:
            raise ApiErr(400, "زمان‌بندی نامعتبر است.", "INVALID_SCHEDULE")
    async with db.session_scope() as s:
        target_count = await service.broadcast_target_count(s, body.audience)
        camp = BroadcastCampaign(
            title=body.title[:120], message=body.message[:4000], audience=body.audience,
            audience_label=service.AUDIENCE_LABELS.get(body.audience, body.audience),
            rate_limit_per_sec=max(1, min(body.rateLimitPerSec, 25)),
            status="scheduled" if scheduled else "sending",
            scheduled_for=scheduled, target_count=target_count,
            created_by=f"web:{admin.username}")
        s.add(camp)
        await s.flush()
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="broadcast.created", module="broadcast",
                            target_type="campaign", target_id=camp.id,
                            ip=_ip(request), details=body.title)
        cid = camp.id
    return {"id": str(cid), "status": "sending" if not scheduled else "scheduled",
            "targetCount": target_count}


@router.post("/broadcasts/{bid}/toggle-pause")
async def toggle_broadcast(bid: str, request: Request):
    await require(request, "broadcast.send")
    async with db.session_scope() as s:
        b = await s.get(BroadcastCampaign, int(bid))
        if not b:
            raise ApiErr(404, "کمپین یافت نشد.", "NOT_FOUND")
        if b.status == "paused":
            b.status = "sending"
        elif b.status == "sending":
            b.status = "paused"
        return {"ok": True, "status": b.status}


# ------------------------------------------------------------- support ----
@router.get("/support/tickets")
async def list_tickets(request: Request):
    await require(request, "support.view")
    async with db.session_scope() as s:
        rows = list((await s.execute(select(SupportTicket).order_by(
            SupportTicket.id.desc()).limit(200))).scalars())
        # v2.5 PERF: 2 queries per ticket -> 2 bulk queries.
        uids = {t.user_id for t in rows}
        people = {u.id: u for u in (await s.execute(
            select(User).where(User.id.in_(uids)))).scalars()} if uids else {}
        tids = [t.id for t in rows]
        msg_rows = (await s.execute(select(SupportMessage).where(
            SupportMessage.ticket_id.in_(tids)).order_by(SupportMessage.id))).scalars()
        msgs_by: dict[int, list] = {}
        for m in msg_rows:
            msgs_by.setdefault(m.ticket_id, []).append(m)
        out = []
        for t in rows:
            u = people.get(t.user_id)
            msgs = msgs_by.get(t.id, [])
            out.append({"id": str(t.id), "ticketNo": t.ticket_no, "userId": str(t.user_id),
                        "userDisplayName": u.display_name if u else "?",
                        "platform": u.platform if u else "?", "subject": t.subject,
                        "category": t.category, "priority": t.priority, "status": t.status,
                        "assignedTo": t.assigned_to or "", "createdAt": iso(t.created_at),
                        "updatedAt": iso(t.updated_at),
                        "messages": [{"id": str(m.id), "senderType": m.sender_type,
                                      "senderName": m.sender_name, "body": m.body,
                                      "sentAt": iso(m.sent_at)} for m in msgs]})
        return out


class ReplyBody(BaseModel):
    body: str


@router.post("/support/tickets/{tid}/reply")
async def reply_ticket(tid: str, body: ReplyBody, request: Request):
    admin, _ = await require(request, "support.reply")
    async with db.session_scope() as s:
        t = await s.get(SupportTicket, int(tid))
        if not t:
            raise ApiErr(404, "تیکت یافت نشد.", "NOT_FOUND")
        u = await s.get(User, t.user_id)
        s.add(SupportMessage(ticket_id=t.id, sender_type="admin", sender_name=admin.username,
                             body=body.body[:4000]))
        t.status = "waiting_user"
        t.updated_at = utcnow()
        if u:
            from . import bot as bot_mod
            adp = bot_mod.adapter(u.platform)
            if adp:
                try:
                    await adp.send_message(u.platform_user_id,
                                           f"💬 پاسخ پشتیبانی ({t.ticket_no}):\n{body.body[:3500]}")
                except Exception:
                    pass
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="support.replied", module="support",
                            target_type="ticket", target_id=t.ticket_no, ip=_ip(request),
                            details="پاسخ به تیکت")
        return {"ok": True, "status": t.status}


class TicketPatch(BaseModel):
    status: str | None = None
    priority: str | None = None
    assignedTo: str | None = None


@router.patch("/support/tickets/{tid}")
async def patch_ticket(tid: str, body: TicketPatch, request: Request):
    await require(request, "support.view")
    async with db.session_scope() as s:
        t = await s.get(SupportTicket, int(tid))
        if not t:
            raise ApiErr(404, "تیکت یافت نشد.", "NOT_FOUND")
        if body.status:
            t.status = body.status
        if body.priority:
            t.priority = body.priority
        if body.assignedTo is not None:
            t.assigned_to = body.assignedTo
        t.updated_at = utcnow()
        return {"ok": True, "status": t.status}


# ------------------------------------------------------- admins/roles ----
@router.get("/admins")
async def list_admins(request: Request):
    await require(request, "admins.manage")
    async with db.session_scope() as s:
        rows = (await s.execute(select(WebAdmin).order_by(WebAdmin.id))).scalars()
        out = []
        for a in rows:
            perms = await service.role_permissions(s, a.role)
            out.append(admin_out(a, perms))
        return out


class AdminCreateBody(BaseModel):
    username: str
    fullName: str
    email: str
    role: str


@router.post("/admins")
async def create_admin(body: AdminCreateBody, request: Request):
    admin, _ = await require(request, "admins.manage")
    if body.role == "owner":
        raise ApiErr(400, "نقش Owner فقط از طریق متغیرهای محیطی تعیین می‌شود.", "OWNER_LOCKED")
    username = body.username.strip().lower()
    if not re.match(r"^[a-z0-9_.-]{3,32}$", username):
        raise ApiErr(400, "نام کاربری نامعتبر است.", "INVALID_USERNAME")
    temp_password = security.random_password()
    async with db.session_scope() as s:
        dup = await s.execute(select(WebAdmin).where(WebAdmin.username == username))
        if dup.scalar_one_or_none():
            raise ApiErr(409, "این نام کاربری قبلاً ثبت شده است.", "DUPLICATE")
        new = WebAdmin(username=username, full_name=body.fullName[:60], email=body.email[:120],
                       password_hash=security.hash_password(temp_password), role=body.role,
                       must_change_password=True, status="active")
        s.add(new)
        await s.flush()
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="admin.created", module="roles",
                            target_type="admin", target_id=username,
                            details=f"نقش {body.role}")
        perms = await service.role_permissions(s, new.role)
        ao = admin_out(new, perms)
    # password returned ONCE to the creating admin; never stored in plaintext
    return {"admin": ao,
            "temporaryPasswordHint": f"رمز موقت (فقط همین یک‌بار نمایش داده می‌شود): {temp_password} — "
                                     "در اولین ورود باید رمز تغییر کند."}


class AdminPatch(BaseModel):
    role: str | None = None
    status: str | None = None
    fullName: str | None = None


@router.patch("/admins/{aid}")
async def patch_admin(aid: str, body: AdminPatch, request: Request):
    admin, _ = await require(request, "admins.manage")
    async with db.session_scope() as s:
        target = await s.get(WebAdmin, int(aid))
        if not target:
            raise ApiErr(404, "مدیر یافت نشد.", "NOT_FOUND")
        if target.role == "owner" and (body.role or body.status == "suspended"):
            raise ApiErr(400, "حساب مالک قابل تغییر یا تعلیق نیست.", "OWNER_LOCKED")
        if body.role:
            if body.role == "owner":
                raise ApiErr(400, "نقش Owner قابل انتصاب نیست.", "OWNER_LOCKED")
            target.role = body.role
        if body.status:
            target.status = body.status
            if body.status == "suspended":
                await s.execute(update_stmt(WebSession, {"revoked": True}).where(
                    WebSession.admin_id == target.id))
        if body.fullName:
            target.full_name = body.fullName[:60]
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="admin.updated", module="roles",
                            target_type="admin", target_id=target.username, ip=_ip(request),
                            details=str(body.model_dump(exclude_none=True)))
        perms = await service.role_permissions(s, target.role)
        return admin_out(target, perms)


ROLE_META = {
    "owner": ("مالک سیستم", "دسترسی کامل و غیرقابل کاهش", True, True),
    "senior_admin": ("مدیر ارشد", "مدیریت عملیاتی کامل بدون دسترسی‌های حساس مالک", True, False),
    "moderator": ("ناظر", "بررسی گزارش‌ها، مسدودی‌ها و محتوا", True, False),
    "support": ("پشتیبان", "پاسخ به تیکت‌ها و مشاهده اطلاعات پایه", True, False),
}


@router.get("/roles")
async def list_roles(request: Request):
    await require(request, "roles.manage")
    async with db.session_scope() as s:
        out = []
        for role, (name, desc, is_sys, locked) in ROLE_META.items():
            perms = await service.role_permissions(s, role)
            count = (await s.execute(select(func.count(WebAdmin.id)).where(
                WebAdmin.role == role))).scalar()
            out.append({"key": role, "name": name, "description": desc, "isSystem": is_sys,
                        "isOwnerLocked": locked, "adminCount": count,
                        "permissions": ["*"] if role == "owner" else perms})
        return out


class PermsBody(BaseModel):
    permissions: list[str]


@router.put("/roles/{role_key}/permissions")
async def put_permissions(role_key: str, body: PermsBody, request: Request):
    admin = await require_owner(request)
    if role_key == "owner":
        raise ApiErr(400, "دسترسی‌های نقش Owner غیرقابل کاهش هستند.", "OWNER_LOCKED")
    if role_key not in ROLE_META:
        raise ApiErr(404, "نقش یافت نشد.", "NOT_FOUND")
    for p in body.permissions:
        if p not in service.PERMISSION_KEYS and p != "*":
            raise ApiErr(400, f"کلید دسترسی نامعتبر: {p}", "INVALID_PERMISSION")
    async with db.session_scope() as s:
        await service.set_setting(s, f"role_{role_key}", body.permissions)
        row = await s.get(RolePermission, role_key)
        if row:
            row.permissions = body.permissions
        else:
            s.add(RolePermission(role=role_key, permissions=body.permissions))
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role="owner", action="roles.permissions_updated", module="roles",
                            target_type="role", target_id=role_key, ip=_ip(request),
                            details=f"{len(body.permissions)} دسترسی")
        name, desc, is_sys, locked = ROLE_META[role_key]
        return {"key": role_key, "name": name, "description": desc, "isSystem": is_sys,
                "isOwnerLocked": locked, "adminCount": 0, "permissions": body.permissions}


@router.get("/audit-logs")
async def audit_logs(request: Request):
    await require(request, "audit.view")
    async with db.session_scope() as s:
        rows = (await s.execute(select(AuditLog).order_by(AuditLog.id.desc()).limit(400))).scalars()
        return [{"id": str(a.id), "adminId": a.admin_id, "adminName": a.admin_name,
                 "adminRole": a.admin_role or "owner", "action": a.action, "module": a.module,
                 "targetType": a.target_type, "targetId": a.target_id, "result": a.result,
                 "ipAddress": a.ip_address or "—", "details": a.details,
                 "createdAt": iso(a.created_at)} for a in rows]


# ------------------------------------------------------------- backups ----
@router.get("/backups")
async def backups_all(request: Request):
    await require(request, "backups.view")
    async with db.session_scope() as s:
        rows = list((await s.execute(select(db.BackupRecord).order_by(
            db.BackupRecord.created_at.desc()).limit(100))).scalars())
        cfg = await service.get_setting(s, "backup")
        out = []
        for b in rows:
            out.append({"id": b.id, "filename": b.filename, "trigger": b.trigger,
                        "status": b.status, "sizeMb": round(b.size_bytes / 1e6, 2),
                        "sha256": b.sha256, "sha256Verified": False, "encrypted": b.encrypted,
                        "encryptionCipher": b.cipher, "deliveryTarget": b.delivery_target,
                        "deliveryStatus": b.delivery_status, "schemaVersion": b.schema_version,
                        "createdBy": b.created_by, "createdAt": iso(b.created_at),
                        "errorMessage": b.error_message or ""})
        last_delivered = ""
        for b in rows:
            if b.delivery_status == "delivered":
                last_delivered = iso(b.created_at)
                break
        return {"backups": out,
                "settings": {"scheduleTimeTehran": cfg.get("scheduleTimeTehran", "03:00"),
                             "autoBackupEnabled": cfg.get("autoBackupEnabled", True),
                             "retentionDays": cfg.get("retentionDays", 90),
                             "encryptionEnabled": cfg.get("encryptionEnabled", True),
                             "deliveryChannels": [{
                                 "id": "tg-owner", "name": "بازوی تلگرام هم‌چت → مالک",
                                 "type": "telegram_vault", "status": ("connected" if last_delivered else "warning") if RUNTIME.get("adapter_telegram") else "disconnected",
                                 "lastDeliveredAt": last_delivered}]}}


@router.get("/backups/history/status")
async def history_backup_status(request: Request):
    await require_owner(request)
    async with db.session_scope() as s:
        cfg = await service.get_setting(s, "history_backup")
        return {**cfg, "inProgress": bool(RUNTIME.get("history_backup_in_progress")),
                "fullIntervalDays": 10, "incrementalIntervalDays": 1, "encrypted": False}


@router.post("/backups/history/manual")
async def history_backup_manual(request: Request):
    admin = await require_owner(request)
    from . import history_archive
    if RUNTIME.get("history_backup_in_progress") or RUNTIME.get("backup_in_progress") or RUNTIME.get("restore_in_progress"):
        raise ApiErr(409, "فرآیند پشتیبان‌گیری یا بازیابی در حال اجراست.", "BACKUP_BUSY")
    bot = RUNTIME.get("adapter_telegram")
    if not bot:
        raise ApiErr(503, "بازوی تلگرام در دسترس نیست.", "BACKUP_BOT_UNAVAILABLE")
    # Run in the platform's tracked task registry, never hold the HTTP request
    # open for a multi-part export or acknowledge an untracked fire-and-forget.
    from .main import spawn
    spawn(history_archive.run_job(bot, full=True, trigger="manual", force=True))
    async with db.session_scope() as s:
        await service.audit(s, admin_id=admin.id, admin_name=admin.username, admin_role=admin.role,
            action="backup.history_requested", module="backups", ip=_ip(request))
    return {"status": "queued", "message": "ارسال آرشیو کامل در پس‌زمینه آغاز شد؛ نتیجه در وضعیت آرشیو و تلگرام ثبت می‌شود."}


@router.post("/backups/manual")
async def backup_manual(request: Request):
    admin, _ = await require(request, "backups.create")
    bot = RUNTIME.get("adapter_telegram")
    if not bot:
        raise ApiErr(503, "بازوی تلگرام (برای ارسال پشتیبان) در دسترس نیست.", "BACKUP_BOT_UNAVAILABLE")
    rec = await backup_mod.run_backup_job(bot, "manual", created_by=f"web:{admin.username}")
    if rec is None:
        raise ApiErr(409, "یک فرآیند پشتیبان‌گیری دیگر در حال اجراست.", "BACKUP_IN_PROGRESS")
    return {"id": rec.id, "filename": rec.filename, "trigger": rec.trigger, "status": rec.status,
            "sizeMb": round(rec.size_bytes / 1e6, 2), "sha256": rec.sha256,
            "sha256Verified": False, "encrypted": rec.encrypted, "encryptionCipher": rec.cipher,
            "deliveryTarget": rec.delivery_target, "deliveryStatus": rec.delivery_status,
            "schemaVersion": rec.schema_version, "createdBy": rec.created_by,
            "createdAt": iso(rec.created_at), "errorMessage": rec.error_message or ""}


class BackupSettingsBody(BaseModel):
    autoBackupEnabled: bool | None = None
    retentionDays: int | None = None
    scheduleTimeTehran: str | None = None


@router.patch("/backups/settings")
async def backup_settings(body: BackupSettingsBody, request: Request):
    admin = await require_owner(request)
    async with db.session_scope() as s:
        cfg = await service.get_setting(s, "backup")
        if body.autoBackupEnabled is not None:
            cfg["autoBackupEnabled"] = body.autoBackupEnabled
        if body.retentionDays is not None:
            cfg["retentionDays"] = max(1, min(body.retentionDays, 3650))
        if body.scheduleTimeTehran:
            if not re.match(r"^([01]\d|2[0-3]):[0-5]\d$", body.scheduleTimeTehran):
                raise ApiErr(400, "قالب زمان نامعتبر است (HH:MM).", "INVALID_TIME")
            cfg["scheduleTimeTehran"] = body.scheduleTimeTehran
        await service.set_setting(s, "backup", cfg)
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="backup.settings_updated",
                            module="backups", target_type="backup_settings",
                            target_id="schedule", ip=_ip(request), details=str(
                                body.model_dump(exclude_none=True)))
        return {"scheduleTimeTehran": cfg["scheduleTimeTehran"],
                "autoBackupEnabled": cfg["autoBackupEnabled"],
                "retentionDays": cfg["retentionDays"],
                "encryptionEnabled": cfg.get("encryptionEnabled", True),
                "deliveryChannels": [{"id": "tg-owner", "name": "بازوی تلگرام هم‌چت → مالک",
                                      "type": "telegram_vault", "status": "warning" if RUNTIME.get("adapter_telegram") else "disconnected",
                                      "lastDeliveredAt": ""}]}


class ValidateBody(BaseModel):
    backupId: str | None = None
    uploadedFileName: str | None = None
    uploadedSizeMb: float | None = None


@router.post("/backups/restore/validate")
async def restore_validate(request: Request, body: ValidateBody | None = None):
    """v2.13: «restore from server history» really works now — the server
    downloads the delivered archive back from Telegram by its stored
    file_ids, verifies the recorded SHA-256 and hands back an uploadId,
    exactly like an uploaded file. (It used to answer valid=False always.)"""
    await require_owner(request)
    if not (body and body.backupId):
        raise ApiErr(400, "شناسه پشتیبان یا فایل آپلودشده مشخص نیست.", "NO_SOURCE")
    async with db.session_scope() as s:
        rec = await s.get(db.BackupRecord, body.backupId)
        if not rec:
            raise ApiErr(404, "رکورد پشتیبان یافت نشد.", "NOT_FOUND")
        s.expunge(rec)
    base = {"valid": False, "checksumMatch": None, "sha256": rec.sha256, "verified": False,
            "compatible": rec.schema_version == "1.0.0", "schemaVersion": rec.schema_version,
            "currentSchemaVersion": "1.0.0", "sizeMb": round(rec.size_bytes / 1e6, 2),
            "encrypted": rec.encrypted, "warnings": []}
    import asyncio
    try:
        blob = await backup_mod.fetch_record_blob(RUNTIME.get("adapter_telegram"), rec)
    except ValueError as exc:
        code = str(exc)
        base["warnings"].append({
            "NO_REMOTE_FILE": "نسخهٔ تلگرامی این پشتیبان ثبت نشده (یا هنوز به تلگرام تحویل نشده، یا پیش از نسخهٔ 2.13 ساخته شده)؛ "
                              "فایل .enc را از چت تلگرام دانلود و در بخش «آپلود فایل» بارگذاری کنید.",
            "BOT_UNAVAILABLE": "بازوی تلگرام در دسترس نیست؛ فایل را دستی آپلود کنید.",
            "CHECKSUM_MISMATCH": "فایل دریافت‌شده از تلگرام با هش ثبت‌شده یکی نیست؛ از این نسخه بازیابی نکنید.",
            "ARCHIVE_SIZE_LIMIT": "حجم آرشیو از سقف بازیابی بیشتر است.",
        }.get(code, "دریافت فایل از تلگرام ممکن نشد."))
        if code == "CHECKSUM_MISMATCH":
            base["checksumMatch"] = False
        return base
    except Exception:  # noqa: BLE001 — network/Telegram errors
        log.exception("restore: fetching %s from Telegram failed", rec.id)
        base["warnings"].append("دریافت فایل از تلگرام ناموفق بود؛ چند لحظه بعد دوباره امتحان کنید "
                                "یا فایل را دستی آپلود کنید.")
        return base
    from .uploads import store_bytes
    try:
        token = store_bytes(blob, request.cookies.get(SESSION_COOKIE))
    except ValueError as exc:
        raise ApiErr(429, "چند بازیابی دیگر در صف است؛ کمی بعد دوباره امتحان کنید.", str(exc))
    result = await asyncio.to_thread(backup_mod.validate_blob, blob,
        "" if rec.schema_version == "history-html-v1" else rec.sha256, settings.backup_password)
    if rec.schema_version == "history-html-v1":
        result["checksumMatch"] = True
    result["uploadId"] = token
    result["verified"] = result["valid"]
    return result


@router.post("/backups/restore/validate-file")
async def restore_validate_file(request: Request, file: list[UploadFile] = File(...)):
    """One archive file — or every part of a split archive (.part01of03 …),
    in any order; parts are joined by their part number."""
    await require_owner(request)
    from .uploads import store
    import asyncio
    if not 1 <= len(file) <= 8:
        raise ApiErr(400, "حداکثر ۸ بخش آرشیو را با هم انتخاب کنید.", "TOO_MANY_PARTS")
    parts = sorted(file, key=lambda f: backup_mod.part_order(f.filename or ""))
    try:
        token, blob = await store(parts, request.cookies.get(SESSION_COOKIE))
    except ValueError as exc:
        raise ApiErr(413, "حجم یا تعداد فایل‌های بازیابی بیش از حد مجاز است.", str(exc))
    result = await asyncio.to_thread(backup_mod.validate_blob, blob, "", settings.backup_password)
    if len(parts) > 1:
        result["warnings"].insert(0, f"{len(parts)} بخش به ترتیب شمارهٔ بخش به هم وصل شدند.")
    result["uploadId"] = token
    result["verified"] = result["valid"]
    return result


class ExecuteBody(BaseModel):
    uploadId: str = Field(max_length=64)
    confirmationPhrase: str = Field(max_length=64)
    password: str = Field(max_length=512)


@router.post("/backups/restore/execute")
async def restore_execute(body: ExecuteBody, request: Request):
    admin = await require_owner(request)
    if body.confirmationPhrase.strip() != "RESTORE HAMCHAT DB":
        raise ApiErr(400, "عبارت تأیید صحیح وارد نشده است.", "INVALID_CONFIRMATION")
    key = "restore:" + str(admin.id)
    if _rate_limited(key):
        raise ApiErr(429, "تلاش‌های زیاد؛ چند دقیقه صبر کنید.", "RATE_LIMITED")
    _record_fail(key)
    import asyncio
    if not await security.password_work(security.verify_password, admin.password_hash, body.password):
        await _security_event(type="restore_attempt", severity="critical", admin_username=admin.username,
            ip_address=_ip(request), user_agent="", message="رمز مالک برای بازیابی نامعتبر است")
        raise ApiErr(403, "رمز فعلی مالک صحیح نیست.", "INVALID_CREDENTIALS")
    from .uploads import discard, peek
    try:
        blob = peek(body.uploadId, request.cookies.get(SESSION_COOKIE))
    except ValueError:
        raise ApiErr(400, "فایل منقضی شده است؛ دوباره آپلود کنید.", "UPLOAD_EXPIRED")
    await _security_event(type="restore_attempt", severity="critical", admin_username=admin.username,
        ip_address=_ip(request), user_agent="", message="بازیابی توسط مالک تأیید شد")
    try:
        result = await backup_mod.execute_restore(blob, settings.backup_password)
    except ValueError as exc:
        # v2.13: the upload is KEPT, so «busy»/«snapshot failed» can be retried
        # without uploading again; the reason is spelled out.
        code = str(exc).split(":")[0]
        raise ApiErr(409, {
            "RESTORE_BUSY": "یک پشتیبان‌گیری یا بازیابی دیگر در حال اجراست؛ چند دقیقه بعد دوباره «شروع بازیابی» را بزنید.",
            "RESTORE_DRAIN_TIMEOUT": "ربات هنوز در حال پردازش پیام‌هاست؛ چند ثانیه بعد دوباره امتحان کنید.",
            "ROLLBACK_SNAPSHOT_DELIVERY_FAILED": "نسخهٔ اضطراری پیش از بازیابی به تلگرام مالک ارسال نشد، "
                "بنابراین برای امنیت بازیابی شروع نشد. ربات تلگرام و BACKUP_OWNER_TELEGRAM_ID را بررسی کنید.",
            "ROLLBACK_SNAPSHOT_DELIVERY_UNAVAILABLE": "بازوی تلگرام برای ارسال نسخهٔ اضطراری در دسترس نیست.",
            "INCOMPATIBLE_SCHEMA": "نسخهٔ اسکیمای این آرشیو با سرور سازگار نیست.",
            "AUTH_FAILED": "رمزگشایی ناموفق بود؛ این فایل با BACKUP_PASSWORD دیگری ساخته شده است.",
            "ENCRYPTED_NO_PASSWORD": "BACKUP_PASSWORD روی سرور تنظیم نشده است.",
        }.get(code, "بازیابی شروع نشد؛ فایل و نبود عملیات هم‌زمان را بررسی کنید."), code)
    discard(body.uploadId)
    return result


# ------------------------------------------------- platforms/settings ----
@router.get("/platforms")
async def platforms_list(request: Request):
    await require(request, "platforms.manage")
    out = []
    for plat, token, title in (("telegram", settings.telegram_bot_token, "تلگرام"),
                               ("bale", settings.bale_bot_token, "بله")):
        adp = RUNTIME.get(f"adapter_{plat}")
        connected = bool(token) and adp is not None
        info = {"platform": plat, "title": title, "connected": connected,
                "botUsername": "—", "botDisplayName": "—", "botId": "—",
                "maskedToken": security.mask_token(token), "apiVersion":
                    "Bot API 10.4" if plat == "telegram" else "Bale Bot API (docs.bale.ai)",
                "capabilities": (["متن", "عکس", "ویس", "ویدیو", "فایل", "استیکر", "لوکیشن",
                                  "پرداخت Stars (XTR)", "وب‌هوک با secret_token"]
                                 if plat == "telegram" else
                                 ["متن", "عکس", "ویس", "ویدیو", "فایل", "لوکیشن",
                                  "پرداخت کیف‌پول بله (ریال)", "وب‌هوک (بدون secret_token)"]),
                "webhookUrl": "—", "webhookStatus": "error" if not connected else "warning",
                "webhookPendingUpdates": 0, "lastWebhookEventAt": "",
                "paymentGatewayName": "Telegram Stars" if plat == "telegram" else "کیف‌پول بله",
                "paymentStatus": ("active" if plat == "telegram" and
                                  (await _app_cached()).get("paymentsTelegramEnabled")
                                  else ("active" if plat == "bale" and settings.bale_provider_token
                                        and (await _app_cached()).get("paymentsBaleEnabled")
                                        else "disabled")),
                "deliveryErrors24h": 0, "rateLimitUsagePct": 0,
                "rateLimitCapPerSec": 30 if plat == "telegram" else 20,
                "config": (await _platform_cfg(plat))}
        if adp:
            try:
                me = await adp.call("getMe")
                info["botUsername"] = "@" + str(me.get("username", "—"))
                info["botDisplayName"] = str(me.get("first_name", "—"))
                info["botId"] = str(me.get("id", "—"))
                if me.get("username"):
                    RUNTIME["tg_username" if plat == "telegram" else "bale_username"] = me["username"]
            except Exception:
                pass
            try:
                wh = await adp.get_webhook_info()
                info["webhookUrl"] = wh.get("url", "") or "—"
                info["webhookPendingUpdates"] = wh.get("pending_update_count", 0)
                info["webhookStatus"] = "healthy" if wh.get("url") else "warning"
                if wh.get("last_error_message"):
                    info["webhookStatus"] = "error"
            except Exception:
                pass
        out.append(info)
    return out


async def _app_cached() -> dict:
    async with db.session_scope() as s:
        return await service.get_setting(s, "app")


async def _platform_cfg(plat: str) -> dict:
    async with db.session_scope() as s:
        cfg = await service.get_setting(s, "platforms")
        return cfg.get(plat, {})


class PlatformCfgBody(BaseModel):
    pollingFallback: bool | None = None
    dropPendingOnRestart: bool | None = None
    webhookMaxConnections: int | None = None
    retryAttempts: int | None = None


@router.patch("/platforms/{platform}/config")
async def patch_platform(platform: str, body: PlatformCfgBody, request: Request):
    admin, _ = await require(request, "platforms.manage")
    if platform not in ("telegram", "bale"):
        raise ApiErr(404, "پلتفرم یافت نشد.", "NOT_FOUND")
    async with db.session_scope() as s:
        cfg = await service.get_setting(s, "platforms")
        cfg[platform].update({k: v for k, v in body.model_dump(exclude_none=True).items()})
        await service.set_setting(s, "platforms", cfg)
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="platform.config_updated",
                            module="platforms", target_type="platform", target_id=platform,
                            ip=_ip(request), details=str(body.model_dump(exclude_none=True)))
        return {"ok": True}


@router.post("/platforms/{platform}/test-webhook")
async def test_webhook(platform: str, request: Request):
    await require(request, "platforms.manage")
    adp = RUNTIME.get(f"adapter_{platform}")
    if not adp:
        return {"ok": False, "latencyMs": 0, "message": "پلتفرم پیکربندی نشده است."}
    t0 = time.time()
    try:
        wh = await adp.get_webhook_info()
        ms = round((time.time() - t0) * 1000)
        url = wh.get("url", "")
        if url:
            return {"ok": True, "latencyMs": ms,
                    "message": f"وب‌هوک {platform} سالم است: {url}"}
        return {"ok": False, "latencyMs": ms,
                "message": "وب‌هوک تنظیم نشده؛ سیستم در حالت polling بازگشت است."}
    except Exception as exc:
        return {"ok": False, "latencyMs": round((time.time() - t0) * 1000),
                "message": f"خطا در بررسی وب‌هوک: {exc}"}


@router.get("/settings/app")
async def app_settings_get(request: Request):
    await require(request, "settings.manage")
    cfg = await _app_cached()
    return {"maintenanceMode": cfg["maintenanceMode"],
            "maintenanceMessage": cfg["maintenanceMessage"],
            "allowNewRegistrations": cfg["allowNewRegistrations"],
            "enableVoiceNotesTranscode": False,
            "enableReferralSystem": cfg["enableReferralSystem"],
            "enableDailyRewards": cfg["enableDailyRewards"],
            "enableGenderFilter": cfg["enableGenderFilter"],
            "enableSupportTickets": cfg["enableSupportTickets"],
            "defaultLanguage": "fa", "maxMessageLength": cfg["maxMessageLength"],
            "supportBotHandle": cfg["supportBotHandle"],
            "paymentsTelegramEnabled": cfg.get("paymentsTelegramEnabled", True),
            "paymentsBaleEnabled": cfg.get("paymentsBaleEnabled", False)}


class AppSettingsBody(BaseModel):
    maintenanceMode: bool | None = None
    maintenanceMessage: str | None = None
    allowNewRegistrations: bool | None = None
    enableReferralSystem: bool | None = None
    enableDailyRewards: bool | None = None
    enableGenderFilter: bool | None = None
    enableSupportTickets: bool | None = None
    maxMessageLength: int | None = None
    paymentsTelegramEnabled: bool | None = None
    paymentsBaleEnabled: bool | None = None


@router.patch("/settings/app")
async def app_settings_patch(body: AppSettingsBody, request: Request):
    admin, _ = await require(request, "settings.manage")
    async with db.session_scope() as s:
        cfg = await service.get_setting(s, "app")
        cfg.update({k: v for k, v in body.model_dump(exclude_none=True).items()})
        await service.set_setting(s, "app", cfg)
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="settings.app_updated",
                            module="settings", target_type="app_settings", target_id="global",
                            ip=_ip(request), details=str(body.model_dump(exclude_none=True)))
    return await app_settings_get(request)


DEFAULT_PRIVACY_POLICY_FA = (
    "🔒 سیاست حفظ حریم خصوصی هم‌چت\n\n"
    "۱) ناشناس بودن: هویت شما هرگز به هم‌چت شما نمایش داده نمی‌شود؛ فقط نام نمایشی، "
    "سن، جنسیت و بیوگرافی‌ای که خودتان وارد می‌کنید دیده می‌شود.\n"
    "۲) نگهداری گفتگوها: متن گفتگوها فقط برای کنترل کیفیت، رسیدگی به گزارش‌ها و "
    "مسدودسازی متخلفین ذخیره می‌شود و پس از پایان دوره نگهداری (پیش‌فرض ۳۰ روز) "
    "خودکار حذف می‌گردد.\n"
    "۳) پشتیبان‌ها: نسخه‌های پشتیبان رمزنگاری‌شده ممکن است متن گفتگوهای قدیمی‌تر را "
    "در تاریخچه خود حفظ کنند و طبق سیاست نگهداری حذف می‌شوند.\n"
    "۴) داده حساب: با حذف حساب، اطلاعات پروفایل و گفتگوهای شما پس از پایان دوره "
    "مهلت تعیین‌شده حذف می‌شود.\n"
    "۵) اشتراک‌گذاری با اشخاص ثالث: داده‌ها به هیچ شخص ثالثی فروخته یا واگذار "
    "نمی‌شود؛ تنها پردازش‌های فنی (ارسال پیام، پرداخت) انجام می‌شود.\n"
    "۶) گزارش و مسدودی: گزارش‌های تخلف و سوابق مربوطه برای ایمنی جامعه نگهداری "
    "می‌شود.\n\n"
    "با ادامه استفاده از هم‌چت، این سیاست را می‌پذیرید.")

DEFAULT_RULES_FA = (
    "📜✨ قوانین هم‌چت\n\n"
    "۱️⃣ احترام متقابل الزامی است؛ توهین، تهدید و آزار ممنوع است 🚫\n"
    "۲️⃣ اشتراک‌گذاری اطلاعات تماس (شماره تلفن، لینک، آیدی شبکه‌های اجتماعی) ممنوع است 📵\n"
    "۳️⃣ محتوای غیراخلاقی، خشونت‌آمیز یا غیرقانونی ممنوع است ⛔\n"
    "۴️⃣ ارسال اسپم و تبلیغات ناخواسته و افشای اطلاعات شخصی دیگران بدون رضایت ممنوع است 🚷\n"
    "۵️⃣ گزارش تخلف: از دکمه «گزارش» یا دستور /report استفاده کنید 🚩\n"
    "۶️⃣ نقض قوانین به اخطار، محدودیت موقت و سپس مسدودی تدریجی منجر می‌شود ⚠️\n\n"
    "✅ با ادامه استفاده از ربات، این قوانین را می‌پذیرید.")


@router.get("/settings/privacy")
async def privacy_get(request: Request):
    await require(request, "privacy.manage")
    async with db.session_scope() as s:
        cfg = await service.get_setting(s, "privacy")
        # v2.3.1: S["privacy_body"] was removed from i18n and crashed this
        # endpoint (500) — use HamChat-branded defaults instead.
        return {"privacyPolicyFa": cfg.get("privacyPolicyFa") or DEFAULT_PRIVACY_POLICY_FA,
                "rulesFa": cfg.get("rulesFa") or DEFAULT_RULES_FA,
                "chatRetentionDays": cfg.get("chatRetentionDays", 30),
                "autoPurgeSchedule": "ساعتی (خودکار)",
                "accountDeletionGraceHours": cfg.get("accountDeletionGraceHours", 0),
                "deleteChatsOnAccountDeletion": cfg.get("deleteChatsOnAccountDeletion", True),
                "backupRetentionDisclosureFa": cfg.get("backupRetentionDisclosureFa", ""),
                "lastPublishedAt": cfg.get("lastPublishedAt", "")}


class PrivacyBody(BaseModel):
    privacyPolicyFa: str | None = None
    rulesFa: str | None = None
    chatRetentionDays: int | None = None
    accountDeletionGraceHours: int | None = None
    deleteChatsOnAccountDeletion: bool | None = None
    backupRetentionDisclosureFa: str | None = None


@router.put("/settings/privacy")
async def privacy_put(body: PrivacyBody, request: Request):
    admin, _ = await require(request, "privacy.manage")
    async with db.session_scope() as s:
        cfg = await service.get_setting(s, "privacy")
        if body.chatRetentionDays is not None and body.chatRetentionDays != 30:
            raise ApiErr(400, "دوره نگهداری گفتگوها مطابق سیاست محصول روی ۳۰ روز قفل است.", "RETENTION_LOCKED")
        cfg.update({k: v for k, v in body.model_dump(exclude_none=True).items()})
        cfg["lastPublishedAt"] = utcnow().isoformat()
        await service.set_setting(s, "privacy", cfg)
        await service.audit(s, actor_type="web", admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="privacy.updated", module="settings",
                            target_type="privacy", target_id="policy", ip=_ip(request),
                            details="انتشار نسخه جدید سیاست حریم خصوصی")
    return await privacy_get(request)


@router.get("/security/overview")
async def security_overview(request: Request):
    admin, sess = await require(request, "security.manage")
    async with db.session_scope() as s:
        sessions = (await s.execute(select(WebSession).where(
            WebSession.admin_id == admin.id, WebSession.revoked == False))).scalars()  # noqa
        events = (await s.execute(select(SecurityEvent).order_by(
            SecurityEvent.id.desc()).limit(100))).scalars()
        # v2.3: TOTP removed — the flag stays for API compatibility only.
        return {"sessions": [{"id": r.id, "device": r.device or "مرورگر", "ip": r.ip or "—",
                              "location": "نامشخص", "createdAt": iso(r.created_at),
                              "lastActiveAt": iso(r.last_active_at), "current": r.id == sess.id}
                             for r in sessions],
                "events": [{"id": str(e.id), "type": e.type, "severity": e.severity,
                            "adminUsername": e.admin_username, "ipAddress": e.ip_address,
                            "userAgent": e.user_agent, "message": e.message,
                            "createdAt": iso(e.created_at)} for e in events],
                "totpEnforcedForAll": False}


@router.get("/monitoring/railway")
async def monitoring(request: Request):
    await require(request, "monitoring.view")
    from .telemetry import sample
    result = sample()
    active = db_size = None
    health = "unavailable"
    async with db.session_scope() as s:
        try:
            from sqlalchemy import text
            await s.execute(text("SELECT 1"))
            health = "healthy"
            if db.get_engine().dialect.name == "postgresql":
                active = (await s.execute(text("select count(*) from pg_stat_activity where datname=current_database() AND state='active'"))).scalar_one()
                db_size = (await s.execute(text("select pg_database_size(current_database())"))).scalar_one() / 1e9
        except Exception:
            health = "unavailable"
    return {**result, "dataSource":"process_cgroup", "lastSyncedAt":iso(utcnow()),
        "environment":os.getenv("RAILWAY_ENVIRONMENT", "local"), "region":os.getenv("RAILWAY_REGION", "unknown"),
        "serviceStatus":"online", "uptimePct30d":None, "dbHealth":health,
        "dbConnectionsActive":active, "dbConnectionsMax":None, "dbSizeGb":db_size,
        "dbStorageLimitGb":None, "storageUsageGb":None, "storageLimitGb":None,
        "networkInMbps":None, "networkOutMbps":None, "apiErrors24h":None,
        "apiErrorRatePct":None, "estimatedMonthlyCostUsd":None, "costBreakdown":[],
        "restartHistory":[], "limitations":["No Railway billing API integration", "Samples since process start only"]}


# ==================== overhaul 2026-12-09 (spec §33–§36) ======================

def _toman_display(rials: int) -> str:
    """§33: display-only Rial→Toman conversion (stored amounts untouched)."""
    return f"{int(rials) // 10:,} Toman".replace(",", "٬")


@router.get("/users/{user_id}/notes")
async def list_user_notes(user_id: str, request: Request):
    """Internal admin notes on a user (§35) — RBAC + never shown to users."""
    from .db import AdminNote
    await require(request, "users.view")
    async with db.session_scope() as s:
        rows = list((await s.execute(select(AdminNote).where(
            AdminNote.user_id == int(user_id)).order_by(AdminNote.id.desc()))).scalars())
        return [{"id": n.id, "author": n.admin_name, "text": n.body,
                 "createdAt": iso(n.created_at)} for n in rows]


@router.post("/users/{user_id}/notes")
async def add_user_note(user_id: str, body: ReasonBody, request: Request):
    from .db import AdminNote
    admin, _ = await require(request, "users.edit")
    async with db.session_scope() as s:
        s.add(AdminNote(user_id=int(user_id), admin_id=str(admin.id),
                        admin_name=admin.username, body=body.reason[:2000]))
        await service.audit(s, admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action="user.note_added",
                            module="users", target_type="user", target_id=int(user_id),
                            ip=_ip(request), details=body.reason[:200])
    return {"ok": True}


@router.delete("/users/{user_id}/notes/{note_id}")
async def delete_user_note(user_id: str, note_id: int, request: Request):
    from .db import AdminNote
    admin, _ = await require(request, "users.edit")
    async with db.session_scope() as s:
        note = await s.get(AdminNote, note_id)
        if note and note.user_id == int(user_id):
            await s.delete(note)
            await service.audit(s, admin_id=admin.id, admin_name=admin.username,
                                admin_role=admin.role, action="user.note_deleted",
                                module="users", target_type="user", target_id=int(user_id),
                                ip=_ip(request), details=str(note_id))
    return {"ok": True}


@router.get("/users/{user_id}/tags")
async def list_user_tags(user_id: str, request: Request):
    from .db import AdminTag
    await require(request, "users.view")
    async with db.session_scope() as s:
        rows = list((await s.execute(select(AdminTag).where(
            AdminTag.user_id == int(user_id)))).scalars())
        return [{"id": t.id, "tag": t.tag, "createdAt": iso(t.created_at)} for t in rows]


@router.post("/users/{user_id}/tags")
async def add_user_tag(user_id: str, body: ReasonBody, request: Request):
    from .db import AdminTag
    admin, _ = await require(request, "users.edit")
    tag = (body.reason or "").strip()[:48]
    if not tag:
        raise ApiErr(400, "برچسب خالی است.", "EMPTY_TAG")
    async with db.session_scope() as s:
        exists = (await s.execute(select(AdminTag).where(
            AdminTag.user_id == int(user_id), AdminTag.tag == tag))).scalar_one_or_none()
        if not exists:
            s.add(AdminTag(user_id=int(user_id), tag=tag))
            await service.audit(s, admin_id=admin.id, admin_name=admin.username,
                                admin_role=admin.role, action="user.tag_added",
                                module="users", target_type="user", target_id=int(user_id),
                                ip=_ip(request), details=tag)
    return {"ok": True}


@router.delete("/users/{user_id}/tags/{tag_id}")
async def delete_user_tag(user_id: str, tag_id: int, request: Request):
    from .db import AdminTag
    admin, _ = await require(request, "users.edit")
    async with db.session_scope() as s:
        tag = await s.get(AdminTag, tag_id)
        if tag and tag.user_id == int(user_id):
            await s.delete(tag)
            await service.audit(s, admin_id=admin.id, admin_name=admin.username,
                                admin_role=admin.role, action="user.tag_removed",
                                module="users", target_type="user", target_id=int(user_id),
                                ip=_ip(request), details=tag.tag)
    return {"ok": True}


@router.get("/pins")
async def list_pins(request: Request):
    from .db import UserPin
    await require(request, "users.view")
    async with db.session_scope() as s:
        rows = list((await s.execute(select(UserPin))).scalars())
        return [{"userId": str(p.user_id), "adminId": p.admin_id,
                 "note": p.note or "", "createdAt": iso(p.created_at)} for p in rows]


@router.post("/users/{user_id}/pin")
async def toggle_user_pin(user_id: str, body: ReasonBody, request: Request):
    """§35: pin a user (per admin) — auditable, persistent, sort-relevant."""
    from .db import UserPin
    admin, _ = await require(request, "users.edit")
    uid = int(user_id)
    async with db.session_scope() as s:
        row = await s.get(UserPin, uid)          # one pin row per user
        if row:
            await s.delete(row)
            action, state = "user.unpinned", False
        else:
            s.add(UserPin(user_id=uid, admin_id=admin.id,
                          admin_name=admin.username, note=(body.reason or "")[:200]))
            action, state = "user.pinned", True
        await service.audit(s, admin_id=admin.id, admin_name=admin.username,
                            admin_role=admin.role, action=action, module="users",
                            target_type="user", target_id=uid, ip=_ip(request),
                            details=(body.reason or "")[:200])
    return {"ok": True, "pinned": state}


@router.get("/finance/report")
async def finance_report(request: Request, dateFrom: str = "", dateTo: str = "",
                         category: str = ""):
    """§36: financial reporting — Stars vs Toman/IRR kept SEPARATE per
    category and date range.  Only settled (succeeded) payments count;
    pending/failed rows are excluded entirely; virtual coin rates are never
    treated as FX.  Stored amounts are Rial; Toman figures are display-only.
    """
    from datetime import datetime as _dt
    from .db import Payment
    await require(request, "payments.view")

    def parse_day(value: str, end: bool = False):
        if not value:
            return None
        try:
            d = _dt.fromisoformat(value)
            return d
        except ValueError:
            raise ApiErr(400, "تاریخ نامعتبر است.", "BAD_DATE")

    start = parse_day(dateFrom)
    end = parse_day(dateTo)
    async with db.session_scope() as s:
        query = select(Payment).where(Payment.status == "succeeded")
        if start:
            query = query.where(Payment.created_at >= start)
        if end:
            query = query.where(Payment.created_at <= end)
        rows = list((await s.execute(query.order_by(Payment.id))).scalars())
        groups: dict[tuple[str, str], dict] = {}
        for p in rows:
            pkg = p.package_id or "unknown"
            cat = category_of_package(pkg)
            if category and cat != category:
                continue
            key = (cat, p.currency)
            g = groups.setdefault(key, {"category": cat, "currency": p.currency,
                                        "paidAmount": 0, "refundedAmount": 0,
                                        "count": 0, "refundedCount": 0})
            g["paidAmount"] += int(p.amount)
            g["count"] += 1
            if p.refunded_at is not None:
                g["refundedAmount"] += int(p.amount)
                g["refundedCount"] += 1
        out = []
        for g in sorted(groups.values(), key=lambda x: (x["category"], x["currency"])):
            g["netAmount"] = g["paidAmount"] - g["refundedAmount"]
            if g["currency"] == "XTR":
                g["display"] = {"unit": "Stars", "paid": f"⭐ {g['paidAmount']}",
                                "net": f"⭐ {g['netAmount']}"}
            else:
                g["display"] = {"unit": "Toman", "paid": _toman_display(g["paidAmount"]),
                                "net": _toman_display(g["netAmount"]),
                                "storedUnit": "Rial"}
            out.append(g)
        return {"groups": out,
                "currencies": ["XTR", "IRR"],
                "excludedStatuses": ["pending", "failed"],
                "note": "Currencies are never combined; coin rates are not FX."}


def category_of_package(pkg: str) -> str:
    """Product category of a payment package id (prefix-based, stable)."""
    if pkg.startswith("gift_coins:"):
        return "gifted_coins"
    if pkg.startswith("emoji:"):
        return "emoji_sets"
    if pkg.startswith("coins"):
        return "coin_packs"
    if pkg in ("starters", "links"):
        return f"retired_{pkg}"
    return pkg.split(":", 1)[0] or "other"


@router.get("/health")
async def health_dashboard(request: Request):
    """§36: operational health — REAL values only; unknown fields are null
    (never zero-filled guesses).  Includes log-export metadata."""
    from .db import QueueEntry, BackupRecord, LogExport, ChatMessage
    from sqlalchemy import func as _f, exists as _exists
    admin, _ = await require(request, "monitoring.view")
    out: dict = {
        "checkedAt": iso(utcnow()),
        "dbReachable": None, "usersTotal": None, "activeChats": None,
        "queueDepth": None, "oldestQueueEntryAgeSec": None,
        "lastBackupAt": None, "lastBackupStatus": None,
        "logRetentionDays": None, "logExports": [], "activeLogSizeBytes": None,
        "unknown": [],
    }
    try:
        async with db.session_scope() as s:
            out["dbReachable"] = True
            out["usersTotal"] = int((await s.execute(
                select(_f.count(User.id)).where(User.status != "deleted"))).scalar_one())
            out["activeChats"] = int((await s.execute(
                select(_f.count(Chat.id)).where(Chat.status == "active"))).scalar_one())
            out["queueDepth"] = int((await s.execute(
                select(_f.count(QueueEntry.id)))).scalar_one())
            oldest = (await s.execute(select(QueueEntry.created_at).order_by(
                QueueEntry.created_at).limit(1))).scalar_one_or_none()
            if oldest:
                out["oldestQueueEntryAgeSec"] = int((utcnow() - oldest).total_seconds())
            backup = (await s.execute(select(BackupRecord).order_by(
                BackupRecord.id.desc()).limit(1))).scalar_one_or_none()
            if backup:
                out["lastBackupAt"] = iso(backup.created_at)
                out["lastBackupStatus"] = backup.delivery_status
            else:
                out["unknown"] += ["lastBackup"]
            exports = list((await s.execute(select(LogExport).order_by(
                LogExport.id.desc()).limit(20))).scalars())
            out["logExports"] = [{
                "id": e.id, "filename": e.filename, "status": e.status,
                "attempts": e.attempts, "sizeBytes": e.size_bytes,
                "sha256": (e.sha256 or "")[:16],
                "createdAt": iso(e.created_at), "deliveredAt": iso(e.delivered_at),
                "error": e.error,
            } for e in exports]
    except Exception as exc:  # noqa: BLE001
        out["dbReachable"] = False
        out["unknown"] += ["db metrics unavailable"]
        out["dbError"] = str(exc)[:200]
    from . import log_export as _le
    out["logRetentionDays"] = _le.RETENTION_DAYS
    try:
        ap = _le.active_path()
        out["activeLogSizeBytes"] = ap.stat().st_size if ap.exists() else 0
    except OSError:
        out["unknown"].append("activeLogSize")
    out["logSuperadminConfigured"] = _le.superadmin_id() is not None
    # Reported so operators can see the effective storage path (Fix #4:
    # persistence depends on LOG_DIR pointing at a mounted Railway Volume).
    out["logDir"] = str(_le.LOG_DIR)
    try:
        import os as _os
        st_log = _os.stat(_le.LOG_DIR)
        st_root = _os.stat(_le.LOG_DIR.parent)
        out["logDirOnSeparateMount"] = st_log.st_dev != st_root.st_dev
    except (OSError, AttributeError):
        out["logDirOnSeparateMount"] = None
    return out
