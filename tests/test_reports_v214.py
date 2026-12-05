"""v2.14: evidence-backed reports — fake reports are hard to file, never
auto-ban on their own, and cost the reporter their reporting right."""
from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import select, update

from test_all import FakeAdapter, adapters, clean_db  # noqa: F401
from test_chat_personas import Persona, active_chat_id, datas, pair
from test_hardening import client
from app import db, service
from app.db import Ban, Chat, ChatMessage, Report, User, utcnow
from app.i18n import tr

pytestmark = pytest.mark.asyncio


async def _age_chat(minutes: int = 2) -> None:
    async with db.session_scope() as s:
        await s.execute(update(Chat).where(Chat.status == "active").values(
            started_at=utcnow() - timedelta(minutes=minutes)))


def _edited_kb(p: Persona):
    return p.adp.edits[-1][2]


def _edited_text(p: Persona) -> str:
    return p.adp.edits[-1][3]


async def _file_report(p: Persona, code: str = "a", picks=(0,)) -> str:
    """Drive the full three-step flow; returns the final text."""
    await p.press_chat("chat_report")
    await p.press(f"rp:r:{code}")
    for i in picks:
        toggle = next(d for d in datas(_edited_kb(p)) if d.startswith("rp:t:") and d.endswith(f":{i}"))
        await p.press(toggle)
    nxt = next(d for d in datas(_edited_kb(p)) if d.startswith("rp:n:"))
    await p.press(nxt)
    ok = next(d for d in datas(_edited_kb(p)) if d.startswith("rp:ok:"))
    await p.press(ok)
    return _edited_text(p)


async def _reports() -> list[Report]:
    async with db.session_scope() as s:
        return list((await s.execute(select(Report).order_by(Report.id))).scalars())


async def test_report_needs_time_and_partner_messages(adapters):
    a, b = Persona("telegram", 9401, "Ava"), Persona("bale", 9402, "Bob")
    await pair(adapters, a, b)
    # straight after the match: refused
    a.mark()
    await a.press_chat("chat_report")
    assert any("ثانیه" in t for t in a.texts())
    await _age_chat()
    # the partner has not written anything: nothing to report
    a.mark()
    await a.press("rp:r:a")
    assert any(t.startswith(tr("fa", "report_no_evidence").split("(")[0]) for t in a.texts())
    assert await _reports() == []


async def test_evidence_is_required_and_stored(adapters):
    a, b = Persona("telegram", 9411, "Ava"), Persona("telegram", 9412, "Bob")
    await pair(adapters, a, b)
    await _age_chat()
    await b.say("سلام")
    await b.say("پیام توهین‌آمیز")
    await a.say("پیام خود گزارش‌دهنده")
    await a.press_chat("chat_report")
    await a.press("rp:r:a")
    picker = datas(_edited_kb(a))
    # only the PARTNER's messages are offered (2 of them), newest first
    assert len([d for d in picker if d.startswith("rp:t:")]) == 2
    nxt = next(d for d in picker if d.startswith("rp:n:"))
    # «continue» with nothing ticked stays on the picker
    await a.press(nxt)
    assert tr("fa", "report_pick_required") in _edited_text(a)
    # submitting an empty selection directly files nothing either
    await a.press(nxt.replace("rp:n:", "rp:ok:"))
    assert await _reports() == []
    text = await _file_report(a, "a", picks=(0,))
    assert text == tr("fa", "report_done")
    (rep,) = await _reports()
    assert rep.reason == "abuse" and [e["text"] for e in rep.evidence] == ["پیام توهین‌آمیز"]
    assert "پیام توهین‌آمیز" in rep.details
    assert rep.trusted is False          # brand-new reporter → manual review only
    # the chat goes on normally
    b.mark()
    await a.say("ادامه")
    assert "ادامه" in b.texts()


async def test_tampered_anchor_is_rejected(adapters):
    a, b = Persona("telegram", 9421, "Ava"), Persona("telegram", 9422, "Bob")
    await pair(adapters, a, b)
    await _age_chat()
    await b.say("اولی")
    await a.say("پیام خودم")
    async with db.session_scope() as s:
        own = (await s.execute(select(ChatMessage.id).where(
            ChatMessage.text == "پیام خودم"))).scalar_one()
    # pointing the anchor at the reporter's own message (or any foreign id)
    a.mark()
    for anchor in (own, 999999):
        await a.press(f"rp:ok:a:{anchor}:1")
    assert await _reports() == []
    assert a.got("report_expired")


async def test_bad_name_uses_display_name_as_evidence(adapters):
    a, b = Persona("telegram", 9431, "Ava"), Persona("telegram", 9432, "Bob")
    await pair(adapters, a, b)
    await _age_chat()
    await a.press_chat("chat_report")
    await a.press("rp:r:n")
    assert "Bob" in _edited_text(a)
    await a.press("rp:ok:n:0:0")
    (rep,) = await _reports()
    assert rep.reason == "bad_name" and rep.evidence[0] == {**rep.evidence[0], "type": "name", "text": "Bob"}


async def test_daily_limit(adapters, monkeypatch):
    a, b = Persona("telegram", 9441, "Ava"), Persona("telegram", 9442, "Bob")
    await pair(adapters, a, b)
    await _age_chat()
    await b.say("x")
    me = await a.user()
    other = await b.user()
    async with db.session_scope() as s:
        cfg = await service.get_setting(s, "moderation")
        cfg["reportDailyLimit"] = 2
        await service.set_setting(s, "moderation", cfg)
        for _ in range(2):
            s.add(Report(chat_id=None, reporter_id=me.id, reported_id=other.id, reason="spam"))
    a.mark()
    await a.press_chat("chat_report")
    assert a.got("report_daily_limit") or any("سقف" in t for t in a.texts())
    assert len(await _reports()) == 2


async def test_false_reports_suspend_reporter_and_notify(adapters):
    tg, _ = adapters
    a, b = Persona("telegram", 9451, "Ava"), Persona("telegram", 9452, "Bob")
    await pair(adapters, a, b)
    await _age_chat()
    await b.say("سلام عادی")
    await _file_report(a, "a")
    (rep,) = await _reports()
    async with db.session_scope() as s:
        assert (await s.get(User, rep.reported_id)).reports_received == 1
    async with client() as c:
        me = await c.get("/api/admin/v1/auth/me")
        h = {"X-CSRF-Token": me.headers["x-csrf-token"]}
        listed = (await c.get("/api/admin/v1/reports")).json()[0]
        assert listed["evidence"][0]["text"] == "سلام عادی" and listed["trusted"] is False
        r = await c.post(f"/api/admin/v1/reports/{rep.id}/resolve",
                         json={"action": "false_report", "note": ""}, headers=h)
        assert r.status_code == 200 and r.json()["status"] == "false_report"
        assert r.json()["reporterNotified"] is True
    assert any(str(m[0]) == "9451" and str(m[1]) == tr("fa", "report_false_notice") for m in tg.sent)
    async with db.session_scope() as s:
        assert (await s.get(User, rep.reported_id)).reports_received == 0
        # a second false report (default reportFalseLimit = 2) → suspended
        s.add(Report(chat_id=None, reporter_id=rep.reporter_id, reported_id=rep.reported_id,
                     reason="spam", status="false_report", resolved_at=utcnow()))
    a.mark()
    await a.press_chat("chat_report")
    assert any(t.startswith(tr("fa", "report_suspended").split("{")[0]) for t in a.texts())
    async with db.session_scope() as s:
        u = await s.get(User, rep.reporter_id)
        assert await service.report_block_reason(s, u) == ("report_suspended", {"days": 7})
        # a reporter with false reports is never trusted for auto-bans
        u.registered_at = utcnow() - timedelta(days=30)
        u.total_chats = 50
        assert await service.reporter_is_trusted(s, u) is False


async def test_only_trusted_evidence_reports_auto_ban(adapters):
    target = Persona("telegram", 9460, "Target")
    await target.register(adapters)
    reporters = [Persona("telegram", 9461 + i, f"R{i}") for i in range(3)]
    for p in reporters:
        await p.register(adapters)
    async with db.session_scope() as s:
        t = (await s.execute(select(User).where(User.platform_user_id == "9460"))).scalar_one()
        reps = list((await s.execute(select(User).where(User.platform_user_id.in_(
            ["9461", "9462", "9463"])))).scalars())
        # established reporters, but WITHOUT evidence → no auto-ban
        for u in reps:
            u.registered_at = utcnow() - timedelta(days=5)
            u.total_chats = 10
            res = await service.create_report(s, None, u, t, "abuse", "no proof")
            assert res["created"] and not res["trusted"]
        assert t.status == "active"
    async with db.session_scope() as s:
        await s.execute(Report.__table__.delete())
    async with db.session_scope() as s:
        t = (await s.execute(select(User).where(User.platform_user_id == "9460"))).scalar_one()
        reps = list((await s.execute(select(User).where(User.platform_user_id.in_(
            ["9461", "9462", "9463"])))).scalars())
        results = [await service.create_report(s, None, u, t, "abuse", "proof",
                                               evidence=[{"type": "text", "text": "bad"}])
                   for u in reps]
        assert [r["auto_ban"] for r in results] == [False, False, True]
        assert t.status == "banned"
        assert (await s.execute(select(Ban).where(Ban.user_id == t.id))).scalar_one().source == "auto_3_reports"


async def test_bot_admin_can_mark_false_report(adapters):
    from app import bot_admin
    tg, _ = adapters
    a, b = Persona("telegram", 9471, "Ava"), Persona("telegram", 9472, "Bob")
    await a.register(adapters)
    await b.register(adapters)
    ua, ub = await a.user(), await b.user()
    async with db.session_scope() as s:
        rep = Report(chat_id=None, reporter_id=ua.id, reported_id=ub.id, reason="spam")
        s.add(rep)
        await s.flush()
        rid = rep.id
    await bot_admin._resolve_report(ub, "owner", rid, "false")
    async with db.session_scope() as s:
        assert (await s.get(Report, rid)).status == "false_report"
    assert any(str(m[0]) == "9471" and str(m[1]) == tr("fa", "report_false_notice") for m in tg.sent)
    # an already-resolved report cannot be resolved again
    await bot_admin._resolve_report(ub, "owner", rid, "pban")
    async with db.session_scope() as s:
        assert (await s.get(User, ub.id)).status == "active"
    assert await active_chat_id() is None
