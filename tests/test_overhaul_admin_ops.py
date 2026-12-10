"""Overhaul 2026-12-09 — webadmin (§33–§36), refunds (§23), log export (§41),
wallet/privacy/notification preferences (§21/§28).  Route functions are
called directly with an authenticated stub request — the real RBAC, queries
and DB writes run unchanged.
"""
from __future__ import annotations

from datetime import timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy import select

from test_all import FakeAdapter, adapters, clean_db, mk_user  # noqa: F401
from app import db, log_export, refunds_v2, service, webadmin
from app.db import utcnow
from app.webadmin import ApiErr, ReasonBody


async def make_admin(role="owner"):
    async with db.session_scope() as s:
        a = db.WebAdmin(username=f"adm-{role}", password_hash="x", role=role,
                        status="active", must_change_password=False)
        s.add(a)
        await s.flush()
        sess = db.WebSession(id=f"sess-{role}-1", admin_id=a.id,
                             created_at=utcnow(), last_active_at=utcnow())
        s.add(sess)
        await s.flush()
        return a.id, sess.id


def req(admin_sid: str):
    return SimpleNamespace(state=SimpleNamespace(),
                           cookies={webadmin.SESSION_COOKIE: admin_sid},
                           headers={"x-csrf-token": "t"}, client=SimpleNamespace(host="127.0.0.1"),
                           method="POST", url=SimpleNamespace(path="/x"))


def resp():
    return SimpleNamespace(headers={})


# ================================================== finance report §36 =====
async def test_finance_report_separates_currencies_and_excludes_non_settled():
    _, sid = await make_admin("owner")
    payer = await mk_user(pid="8099")
    async with db.session_scope() as s:
        rows = [
            db.Payment(platform="telegram", user_id=payer.id, package_id="coins1",
                       coins=100, amount=290, currency="XTR", status="succeeded",
                       telegram_payment_charge_id="p1"),
            db.Payment(platform="bale", user_id=payer.id, package_id="coins1",
                       coins=100, amount=50000, currency="IRR", status="succeeded",
                       telegram_payment_charge_id="p2"),
            db.Payment(platform="bale", user_id=payer.id, package_id="coins1",
                       coins=100, amount=50000, currency="IRR", status="succeeded",
                       telegram_payment_charge_id="p3",
                       refunded_at=utcnow() - timedelta(minutes=5)),
            db.Payment(platform="telegram", user_id=payer.id, package_id="coins1",
                       coins=100, amount=290, currency="XTR", status="pending",
                       telegram_payment_charge_id="p4"),
            db.Payment(platform="telegram", user_id=payer.id, package_id="coins1",
                       coins=100, amount=290, currency="XTR", status="failed",
                       telegram_payment_charge_id="p5"),
        ]
        s.add_all(rows)
    out = await webadmin.finance_report(req(sid))
    assert out["excludedStatuses"] == ["pending", "failed"]
    groups = {(g["category"], g["currency"]): g for g in out["groups"]}
    xtr = groups[("coin_packs", "XTR")]
    irr = groups[("coin_packs", "IRR")]
    assert xtr["paidAmount"] == 290 and xtr["count"] == 1     # pending/failed excluded
    assert irr["paidAmount"] == 100000 and irr["count"] == 2
    assert irr["refundedAmount"] == 50000 and irr["netAmount"] == 50000
    # currencies never merge; Stars kept apart from Toman (display-only ÷10)
    assert xtr["display"]["unit"] == "Stars"
    assert irr["display"]["unit"] == "Toman" and irr["display"]["storedUnit"] == "Rial"
    assert "10,000 Toman".replace(",", "٬") in irr["display"]["paid"] or \
           "10000 Toman" in irr["display"]["paid"].replace("٬", "")


def test_toman_display_is_display_only_rial_division():
    assert webadmin._toman_display(50000) == "5,000 Toman".replace(",", "٬")
    assert webadmin._toman_display(50100) == "5,010 Toman".replace(",", "٬")


# ============================================================ health §36 ===
async def test_health_reports_real_values_or_null_never_guesses():
    _, sid = await make_admin("owner")
    await mk_user(pid="8101")                      # one real user
    out = await webadmin.health_dashboard(req(sid))
    assert out["dbReachable"] is True
    assert out["usersTotal"] == 1                  # real count, not a guess
    assert isinstance(out["activeChats"], int)
    assert "lastBackup" in out["unknown"]          # never fabricated
    assert isinstance(out["logExports"], list)
    assert out["logRetentionDays"] == log_export.RETENTION_DAYS
    assert out["logSuperadminConfigured"] in (True, False)


# ====================================================== empty chats §34 ====
async def test_admin_chat_list_excludes_empty_chats_at_db_level():
    a = await mk_user(pid="8111")
    b = await mk_user(pid="8112")
    c = await mk_user(pid="8113")
    d = await mk_user(pid="8114")
    _, sid = await make_admin("owner")
    async with db.session_scope() as s:
        empty = db.Chat(user_a_id=a.id, user_b_id=b.id, age_group="18-60", status="active")
        full = db.Chat(user_a_id=c.id, user_b_id=d.id, age_group="18-60", status="active")
        s.add_all([empty, full])
        await s.flush()
        s.add(db.ChatMessage(chat_id=full.id, sender_id=c.id, msg_type="text", text="hi"))
    out = await webadmin.list_chats(req(sid), userId=None, page=1)
    ids = {str(row["id"]) for row in out["chats"]}
    assert str(full.id) in ids and str(empty.id) not in ids


# ================================================= users search/sort §35 ===
async def test_user_search_handles_persian_digits_platform_ids_and_pins():
    _, sid = await make_admin("owner")
    target = await mk_user(pid="8123456", name="علی رضایی")
    other = await mk_user(pid="8123999", name="Sara")
    async with db.session_scope() as s:
        s.add(db.UserPin(user_id=other.id, admin_id=1, note="vip"))
    # Persian digits in the query match the platform id
    r1 = await webadmin.list_users(req(sid), resp(), q="۸۱۲۳۴۵۶", page=1, pageSize=50)
    assert any(u["id"] == str(target.id) for u in r1)
    # plain ASCII platform id
    r2 = await webadmin.list_users(req(sid), resp(), q="8123456", page=1, pageSize=50)
    assert any(u["id"] == str(target.id) for u in r2)
    # display-name search
    r3 = await webadmin.list_users(req(sid), resp(), q="علی", page=1, pageSize=50)
    assert any(u["id"] == str(target.id) for u in r3)
    # pinned sort: pinned users first
    r4 = await webadmin.list_users(req(sid), resp(), q="", sortBy="pinned", page=1, pageSize=50)
    assert r4[0]["id"] == str(other.id)


# ================================================= notes/tags/pins §35 =====
async def test_notes_tags_pins_rbac_audit_and_persistence():
    owner_id, sid = await make_admin("owner")
    sup_id, sup_sid = await make_admin("support")
    u = await mk_user(pid="8130")
    # support may view but never edit
    await webadmin.list_user_notes(str(u.id), req(sup_sid))
    with pytest.raises(ApiErr) as exc:
        await webadmin.add_user_note(str(u.id), ReasonBody(reason="x"), req(sup_sid))
    assert exc.value.status_code == 403
    # owner: note + tag + pin, each with a persisted audit row
    await webadmin.add_user_note(str(u.id), ReasonBody(reason="VIP contact"), req(sid))
    await webadmin.add_user_tag(str(u.id), ReasonBody(reason="vip"), req(sid))
    p1 = await webadmin.toggle_user_pin(str(u.id), ReasonBody(reason="follow up"), req(sid))
    assert p1["pinned"] is True
    notes = await webadmin.list_user_notes(str(u.id), req(sid))
    tags = await webadmin.list_user_tags(str(u.id), req(sid))
    pins = await webadmin.list_pins(req(sid))
    assert notes and notes[0]["text"] == "VIP contact"
    assert tags and tags[0]["tag"] == "vip"
    assert any(p["userId"] == str(u.id) for p in pins)
    # pin toggles off; audit rows recorded every change
    p2 = await webadmin.toggle_user_pin(str(u.id), ReasonBody(reason=""), req(sid))
    assert p2["pinned"] is False
    async with db.session_scope() as s:
        audits = (await s.execute(select(db.AuditLog).where(
            db.AuditLog.admin_id == owner_id))).scalars().all()
        actions = {a.action for a in audits}
        assert {"user.note_added", "user.tag_added", "user.pinned", "user.unpinned"} <= actions


# ======================================= refunds_v2 — dry run only =========
async def _seed_retired(pid, quote_id, *, sku="starters", coins=30,
                        status="delivered", debit=-30, grant=True):
    u = await mk_user(pid=pid, coins=0)
    async with db.session_scope() as s:
        s.add(db.ShopQuote(id=quote_id, payer_id=u.id, recipient_id=u.id, sku=sku,
                           coins=coins, detail="{}", status=status,
                           expires_at=utcnow() + timedelta(hours=1)))
        if debit is not None:
            s.add(db.CoinTransaction(user_id=u.id, amount=debit, balance_after=0,
                                     type="shop_purchase",
                                     idempotency_key=f"shop:{quote_id}"))
        if grant:
            s.add(db.MemberGrant(user_id=u.id, sku=sku, purchase_id=quote_id))
    return u


async def _financial_state(user_id, quote_id):
    """Everything an execution would have touched — for no-mutation checks."""
    async with db.session_scope() as s:
        user = await s.get(db.User, user_id)
        quote = await s.get(db.ShopQuote, quote_id)
        grants = (await s.execute(select(db.MemberGrant).where(
            db.MemberGrant.user_id == user_id))).scalars().all()
        refunds = (await s.execute(select(db.RetiredRefund).where(
            db.RetiredRefund.quote_id == quote_id))).scalars().all()
        txns = (await s.execute(select(db.CoinTransaction).where(
            db.CoinTransaction.user_id == user_id))).scalars().all()
        return {
            "balance": user.coin_balance,
            "quote_status": quote.status,
            "grants": sorted(g.sku for g in grants),
            "retired_refunds": len(refunds),
            "txn_keys": sorted(t.idempotency_key or "" for t in txns),
        }


async def test_refund_plan_is_dry_run_and_reports_verified_rows():
    u = await _seed_retired("8140", "rq1")
    before = await _financial_state(u.id, "rq1")
    async with db.session_scope() as s:
        plan = await refunds_v2.plan(s)
    d = plan.as_dict()
    assert d["refundable_count"] == 1
    assert d["refundable_coins"] == 30
    assert d["review_count"] == 0
    # dry run: nothing was written, credited, revoked or re-statused
    assert await _financial_state(u.id, "rq1") == before
    assert before["balance"] == 0
    assert before["quote_status"] == "delivered"
    assert before["grants"] == ["starters"]
    assert before["retired_refunds"] == 0


async def test_refund_plan_repeated_runs_are_consistent_and_mutation_free():
    u = await _seed_retired("8142", "rq3")
    before = await _financial_state(u.id, "rq3")
    first = second = None
    for _ in range(3):
        async with db.session_scope() as s:
            d = (await refunds_v2.plan(s)).as_dict()
        first = first or d
        second = d
    assert first == second, "repeated dry runs must be stable"
    assert first["refundable_count"] == 1
    assert await _financial_state(u.id, "rq3") == before


async def test_refund_plan_marks_already_processed_rows_without_touching_them():
    u = await _seed_retired("8143", "rq4")
    async with db.session_scope() as s:
        s.add(db.RetiredRefund(user_id=u.id, sku="starters", quote_id="rq4",
                               coins=30, status="refunded", reason="historical",
                               idempotency_key="retired-refund:rq4"))
    before = await _financial_state(u.id, "rq4")
    async with db.session_scope() as s:
        d = (await refunds_v2.plan(s)).as_dict()
    assert d["already_refunded"] == 1
    assert d["refundable_count"] == 0
    assert await _financial_state(u.id, "rq4") == before


async def test_refund_plan_reports_amount_mismatch_and_user_unavailable():
    mism = await _seed_retired("8144", "rq5", coins=30, debit=-25)
    banned = await _seed_retired("8145", "rq6", coins=10, debit=-10, sku="links")
    async with db.session_scope() as s:
        (await s.get(db.User, banned.id)).status = "banned"
    before_mism = await _financial_state(mism.id, "rq5")
    before_banned = await _financial_state(banned.id, "rq6")
    async with db.session_scope() as s:
        d = (await refunds_v2.plan(s)).as_dict()
    reasons = {r["quote"]: r["reason"] for r in d["review_rows"]}
    assert reasons.get("rq5") == "amount_mismatch"
    assert reasons.get("rq6") == "user_unavailable"
    assert d["refundable_count"] == 0
    assert await _financial_state(mism.id, "rq5") == before_mism
    assert await _financial_state(banned.id, "rq6") == before_banned


async def test_refunds_v2_has_no_execution_path():
    """Owner policy: no module-level function may execute historical refunds."""
    import inspect
    public = {n for n, f in inspect.getmembers(refunds_v2, inspect.isfunction)
              if not n.startswith("_") and f.__module__ == refunds_v2.__name__}
    assert public == {"plan"}, public
    assert not hasattr(refunds_v2, "execute")


async def test_refunds_leave_unverified_rows_in_review():
    u = await mk_user(pid="8141", coins=0)
    async with db.session_scope() as s:
        s.add(db.ShopQuote(id="rq2", payer_id=u.id, recipient_id=u.id, sku="links",
                           coins=10, detail="{}", status="paid",
                           expires_at=utcnow() + timedelta(hours=1)))
        plan = await refunds_v2.plan(s)
        assert plan.as_dict()["refundable_count"] == 0
        assert plan.as_dict()["review_count"] == 1     # no verifiable debit


# ================================================= log export §41 ==========
class _BotStub:
    def __init__(self, fail=False):
        self.calls = []
        self.fail = fail

    async def call(self, method, payload, files=None):
        from app.platform import PlatformError
        self.calls.append((method, payload.get("chat_id"), files))
        if self.fail:
            raise PlatformError("sendDocument", 500, "down")


async def test_log_export_rotates_delivers_only_to_superadmin_and_deletes(tmp_path, monkeypatch):
    active = tmp_path / "app.log"
    active.write_bytes(b"x" * (log_export.EXPORT_THRESHOLD + 1024))
    monkeypatch.setattr(log_export, "LOG_DIR", tmp_path)
    monkeypatch.setattr(log_export, "active_path", lambda: active)
    monkeypatch.setattr(log_export, "superadmin_id", lambda: 424242)
    # rotate: >100 KiB active file becomes one pending snapshot row
    assert await log_export.maybe_rotate() is True
    async with db.session_scope() as s:
        rows = list((await s.execute(select(db.LogExport))).scalars())
        assert len(rows) == 1
        assert rows[0].status == "pending" and rows[0].size_bytes > log_export.EXPORT_THRESHOLD
        assert rows[0].sha256 and rows[0].filename.startswith("app-snapshot-")
    # delivery failure: attempts counted, file kept for retry
    bad = _BotStub(fail=True)
    assert await log_export.deliver_pending(bad) == 0
    async with db.session_scope() as s:
        row = (await s.execute(select(db.LogExport))).scalars().one()
        assert row.status == "failed" and row.attempts == 1
    snap = tmp_path / row.filename
    assert snap.exists()
    # retry succeeds: delivered row, file deleted ONLY after confirmed delivery
    good = _BotStub()
    assert await log_export.deliver_pending(good) == 1
    assert good.calls[0][1] == 424242           # only the superadmin
    async with db.session_scope() as s:
        row = (await s.execute(select(db.LogExport))).scalars().one()
        assert row.status == "delivered" and row.delivered_at is not None
    assert not snap.exists()      # delete ONLY the delivered snapshot


async def test_log_export_without_superadmin_never_sends_anywhere(tmp_path, monkeypatch):
    active = tmp_path / "app.log"
    active.write_bytes(b"x" * (log_export.EXPORT_THRESHOLD + 10))
    monkeypatch.setattr(log_export, "LOG_DIR", tmp_path)
    monkeypatch.setattr(log_export, "active_path", lambda: active)
    monkeypatch.setattr(log_export, "superadmin_id", lambda: None)
    await log_export.maybe_rotate()
    bot = _BotStub()
    assert await log_export.deliver_pending(bot) == 0
    assert not bot.calls, "no validated destination → nothing is ever sent"
    async with db.session_scope() as s:
        row = (await s.execute(select(db.LogExport))).scalars().one()
        assert row.status == "pending"


# ============================== wallet / privacy / notification §21 §28 ====
async def test_wallet_landing_keeps_coins_and_toman_separate(adapters):
    tg, _ = adapters
    u = await mk_user(pid="8150", coins=7)
    async with db.session_scope() as s:
        user = await s.get(db.User, u.id)
        user.ref_balance = 1234
    from app import bot
    await bot.show_wallet(u)
    texts = " ".join(t for _, t, _kb in tg.sent)
    from app import i18n
    title = i18n.S["wallet_title_v2"]["fa"]
    assert title.split("{")[0].strip() in texts or "کیف" in texts
    assert "7" in texts and "1,234" in texts or "1234" in texts
    # the wallet page is NOT the store: it links to the store, it isn't it
    actions = set()
    for _chat, _text, keyboard in tg.sent:
        for row in keyboard or []:
            for btn in row:
                if isinstance(btn, dict):
                    actions.add(btn.get("callback_data"))
                elif isinstance(btn, str):
                    actions.add(btn)
    assert "m:coins" in actions and "wallet_hist" in actions


async def test_privacy_toggles_persist_and_gate_only_their_own_display():
    from app import gifts
    a = await mk_user(pid="8151")
    b = await mk_user(pid="8152")
    async with db.session_scope() as s:
        from app.db import MemberProfile
        prof = MemberProfile(user_id=b.id)
        s.add(prof)
        await s.flush()
        prof.show_coin_gifts = False
        prof.notify_gifts = False
        prof.notify_anon = False
        prof.notify_games = False
        prof.notify_friends = True        # unrelated preference stays ON
    async with db.session_scope() as s:
        assert await __import__("app.bot", fromlist=["notify_allowed"]).notify_allowed(s, b.id, "gifts") is False
        assert await __import__("app.bot", fromlist=["notify_allowed"]).notify_allowed(s, b.id, "anon") is False
        assert await __import__("app.bot", fromlist=["notify_allowed"]).notify_allowed(s, b.id, "games") is False
        assert await __import__("app.bot", fromlist=["notify_allowed"]).notify_allowed(s, b.id, "friends") is True
        # prefs persist across profile reloads
        prof2 = await s.get(db.MemberProfile, b.id)
        assert prof2.show_coin_gifts is False and prof2.notify_gifts is False


async def test_copy_link_is_the_real_deep_link_not_a_fake_wallet_url():
    """§4: «لینک اختصاصی من» copies the real profile deep link."""
    from app import bot
    u = await mk_user(pid="8153")
    link = bot.deep_link(u, "profile")
    assert link.startswith("https://t.me/") and "start=profile" in link
    # never a fabricated wallet URL
    assert "wallet" not in link.lower()


# ============================ daily scheduler must never refund ===========
async def test_daily_maintenance_scheduler_is_dry_run_only(monkeypatch):
    """The daily job reports the plan and never changes financial state."""
    from app import main as app_main
    u = await _seed_retired("8154", "rq_sched")
    before = await _financial_state(u.id, "rq_sched")
    plans = []
    real_plan = refunds_v2.plan

    async def spy_plan(session):
        p = await real_plan(session)
        plans.append(p.as_dict())
        return p

    monkeypatch.setattr(refunds_v2, "plan", spy_plan)
    # keep the unrelated birthday/age work inert
    async def no_changes(*a, **k):
        return 0
    async def no_users(*a, **k):
        return []
    monkeypatch.setattr(app_main.service, "update_dynamic_ages", no_changes)
    monkeypatch.setattr(app_main.service, "today_birthdays", no_users)
    from app import log_export as _le
    async def no_export_maint(*a, **k):
        return None
    monkeypatch.setattr(_le, "maintenance", no_export_maint)

    await app_main.daily_maintenance_jobs()

    assert plans, "the scheduler must run the dry-run plan"
    assert plans[0]["refundable_count"] == 1
    stored = app_main.RUNTIME.get("retired_refund_plan")
    assert stored and stored["refundable_count"] == 1
    assert "retired_refunds" not in app_main.RUNTIME or not app_main.RUNTIME.get("retired_refunds")
    assert await _financial_state(u.id, "rq_sched") == before


# ===================== log export destination (real config path) ==========
async def test_log_destination_requires_explicit_positive_superadmin_id(monkeypatch):
    """Only a real, positive LOG_SUPERADMIN_TELEGRAM_ID is a destination."""
    from app.config import settings
    monkeypatch.setattr(settings, "backup_owner_telegram_id", 860835914, raising=False)
    for value, expected in [(0, None), (None, None), ("", None), (-100123, None),
                            ("abc", None), (424242, 424242)]:
        monkeypatch.setattr(settings, "log_superadmin_telegram_id", value,
                            raising=False)
        assert log_export.superadmin_id() == expected, value


async def test_log_export_never_falls_back_to_backup_owner(tmp_path, monkeypatch):
    """Unset superadmin + configured backup owner → nothing is sent at all."""
    from app.config import settings
    active = tmp_path / "app.log"
    active.write_bytes(b"x" * (log_export.EXPORT_THRESHOLD + 10))
    monkeypatch.setattr(log_export, "LOG_DIR", tmp_path)
    monkeypatch.setattr(log_export, "active_path", lambda: active)
    monkeypatch.setattr(settings, "log_superadmin_telegram_id", 0, raising=False)
    monkeypatch.setattr(settings, "backup_owner_telegram_id", 860835914, raising=False)
    await log_export.maybe_rotate()
    bot = _BotStub()
    assert await log_export.deliver_pending(bot) == 0
    assert not bot.calls, "must never fall back to the backup owner"
    # pending snapshot retained for a later, correctly-configured attempt
    async with db.session_scope() as s:
        row = (await s.execute(select(db.LogExport))).scalars().one()
        assert row.status == "pending" and row.attempts == 0
    assert (tmp_path / row.filename).exists()


async def test_log_export_active_file_is_never_deleted(tmp_path, monkeypatch):
    active = tmp_path / "app-current.log"
    active.write_bytes(b"y" * (log_export.EXPORT_THRESHOLD + 5))
    monkeypatch.setattr(log_export, "LOG_DIR", tmp_path)
    monkeypatch.setattr(log_export, "active_path", lambda: active)
    monkeypatch.setattr(log_export, "superadmin_id", lambda: 424242)
    await log_export.maybe_rotate()
    async with db.session_scope() as s:
        row = (await s.execute(select(db.LogExport))).scalars().one()
    assert active.exists(), "a fresh ACTIVE file replaces the rotated one"
    assert (tmp_path / row.filename).exists()
    assert await log_export.deliver_pending(_BotStub()) == 1
    assert active.exists(), "delivery must never delete the active log file"
    assert not (tmp_path / row.filename).exists()
    # pruning never removes the active file either
    import os as _os, time as _t
    _os.utime(active, (_t.time() - 400 * 86400,) * 2)
    log_export.prune_old()
    assert active.exists()


# ==================== boot restore must be disarmed by default ============
async def test_boot_restore_refuses_without_explicit_confirmation(tmp_path, monkeypatch):
    """A stale/incidental RESTORE_ON_BOOT_FILE alone must never restore."""
    from app import main as app_main
    archive = tmp_path / "backup.bin"
    archive.write_bytes(b"not-a-real-archive")
    calls = []

    async def spy_restore(blob, password):
        calls.append((len(blob), password))
        return {"status": "succeeded", "message": "should never be reached"}

    monkeypatch.setattr(app_main.backup_mod, "execute_restore", spy_restore)
    monkeypatch.setenv("RESTORE_ON_BOOT_FILE", str(archive))
    monkeypatch.delenv("RESTORE_ON_BOOT_CONFIRM", raising=False)
    await app_main._one_shot_boot_restore()
    assert calls == [], "execute_restore must NOT run without confirmation"
    assert archive.exists(), "the archive is left untouched when refused"
    assert not (tmp_path / "backup.bin.done").exists()


async def test_boot_restore_refuses_wrong_confirmation_and_empty_path(tmp_path, monkeypatch):
    from app import main as app_main
    calls = []

    async def spy_restore(blob, password):
        calls.append(1)
        return {"status": "succeeded"}

    monkeypatch.setattr(app_main.backup_mod, "execute_restore", spy_restore)
    archive = tmp_path / "b.bin"
    archive.write_bytes(b"x")
    for wrong in ("", "restore all hamchat data", "YES", "RESTORE HAMCHAT DB"):
        monkeypatch.setenv("RESTORE_ON_BOOT_FILE", str(archive))
        monkeypatch.setenv("RESTORE_ON_BOOT_CONFIRM", wrong)
        await app_main._one_shot_boot_restore()
    # empty path: nothing at all
    monkeypatch.setenv("RESTORE_ON_BOOT_FILE", "")
    monkeypatch.setenv("RESTORE_ON_BOOT_CONFIRM", app_main.BOOT_RESTORE_CONFIRM)
    await app_main._one_shot_boot_restore()
    assert calls == []


async def test_boot_restore_is_one_shot_when_fully_armed(tmp_path, monkeypatch):
    """Even when correctly armed it runs once and leaves a .done marker."""
    from app import main as app_main
    archive = tmp_path / "armed.bin"
    archive.write_bytes(b"payload")
    calls = []

    async def spy_restore(blob, password):
        calls.append(blob)
        return {"status": "succeeded", "message": "ok"}

    monkeypatch.setattr(app_main.backup_mod, "execute_restore", spy_restore)
    monkeypatch.setenv("RESTORE_ON_BOOT_FILE", str(archive))
    monkeypatch.setenv("RESTORE_ON_BOOT_CONFIRM", app_main.BOOT_RESTORE_CONFIRM)
    monkeypatch.setenv("RESTORE_ON_BOOT_PASSWORD", "x" * 24)
    await app_main._one_shot_boot_restore()
    assert calls == [b"payload"]
    assert (tmp_path / "armed.bin.done").exists()
    assert not archive.exists()
    # a second boot must refuse (marker present) and never re-run
    await app_main._one_shot_boot_restore()
    assert calls == [b"payload"], "boot restore must never run twice"
