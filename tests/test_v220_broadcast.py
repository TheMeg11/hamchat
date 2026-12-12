"""v2.20: reliable bot broadcasts + the new audience segments.

Regression coverage for the live report «در حالت پخش همگانی پیام رو به ربات
می‌فرستم ولی هیچ واکنشی نداره» and for the follow-up hang («فقط برای من جواب
نمی‌دهد»):

* an armed admin input step now owns the message — the reply-keyboard label
  intercept and the in-chat decision can no longer swallow it (one of them
  wiped the step with no answer at all, the other could drop it silently and
  relay the admin's text to the chat partner);
* a crash inside an admin step is recovered in-process (state disarmed +
  a visible reply + an AdminNotification) instead of escaping to the inbox,
  where the per-actor claim rule parked every later press of that admin;
* the inline audience picker offers the requested segments — همه، VIP، غیر
  VIP، تازهٔ این هفته، جدیدِ امروز، جدیدِ این ماه — with rolling windows.
"""
from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import select

from test_all import adapters, clean_db, mk_user, register_via_bot  # noqa: F401
from test_chat_personas import Persona, active_chat_id, pair  # noqa: F401
from app import bot as bot_mod, db, service
from app.db import (BroadcastCampaign, Chat, MemberGrant, User, utcnow)
from app.config import RUNTIME

OWNER_TG = 860835914
NEW_SEGMENT_BUTTONS = {"adm_baud_vip", "adm_baud_non_vip",
                       "adm_baud_new_24h", "adm_baud_new_7d", "adm_baud_new_30d"}


def owner() -> Persona:
    return Persona("telegram", OWNER_TG, "Boss", 35, "male")


def glass(p: Persona) -> list:
    return [k for _, k in p.inbox() if isinstance(k, list) and k]


def datas(kb) -> set:
    return {b.get("callback_data") for row in kb or [] for b in row}


async def _owner(adapters) -> Persona:
    o = owner()
    await o.register(adapters)
    return o


# ------------------------------------------------- admin step survives -----
@pytest.mark.asyncio
async def test_broadcast_text_that_equals_a_keyboard_label_is_still_captured(adapters):
    """Regression: «👤 پروفایل من» (a bottom-keyboard label) sent as the
    broadcast text used to wipe `state` and open the profile instead — the
    broadcast step died with no explanation."""
    o = await _owner(adapters)
    o.mark()
    await o.press("adm_bcast")
    await o.say("👤 پروفایل من")
    assert (await o.user()).state and (await o.user()).state["step"] == "adm_bcast_aud"
    assert "adm_baud_all" in datas(glass(o)[-1])
    # the message was kept as the campaign text, not run as a button
    async with db.session_scope() as s:
        me = (await s.execute(select(User).where(
            User.platform_user_id == str(OWNER_TG)))).scalar_one()
        assert me.state["content"]["text"] == "👤 پروفایل من"
    assert not any("تولد" in t for t in o.texts())   # profile card never opened


@pytest.mark.asyncio
async def test_broadcast_text_inside_an_active_chat_is_not_lost_or_relayed(adapters):
    """Regression: inside a live chat the in-chat decision could return
    «stale» (state older than the chat) — the step was cleared with NO reply
    and the admin's broadcast text was relayed to the partner."""
    t = Persona("telegram", 9901, "Tina", 26, "female")
    o = await _owner(adapters)
    await t.register(adapters)
    await o.register(adapters)

    # the admin arms the broadcast BEFORE the chat exists
    o.mark()
    await o.press("adm_bcast")
    await o.say("پیام اول همگانی")
    assert (await o.user()).state["step"] == "adm_bcast_aud"

    # …then the chat starts, and the partner writes after the step began
    await o.press("search")
    await o.press("gf_everyone")
    await t.press("search")
    await t.press("gf_everyone")
    assert await active_chat_id()
    await t.say("سلام طرف مقابل")

    o.mark(); t.mark()
    await o.say("پیام دوم همگانی")
    # the admin gets the audience picker again (message replaced), …
    assert any("جایگزین شد" in x for x in o.texts())
    # …and the partner never receives the admin's broadcast text
    assert not any("پیام دوم همگانی" in x for x in t.texts())


@pytest.mark.asyncio
async def test_commands_still_work_while_a_broadcast_step_is_armed(adapters):
    o = await _owner(adapters)
    o.mark()
    await o.press("adm_bcast")
    await o.say("/help")
    assert any("راهنمای کامل" in x for x in o.texts())
    assert (await o.user()).state["step"] == "adm_bcast_text"   # step untouched


@pytest.mark.asyncio
async def test_unknown_admin_step_gets_an_answer_instead_of_silence(adapters):
    o = await _owner(adapters)
    await o.set_state({"step": "adm_ghost_step"})
    o.mark()
    await o.say("متن دلخواه")
    assert any("پذیرفته نشد" in x for x in o.texts()), "silent fall-through"
    assert (await o.user()).state is None


@pytest.mark.asyncio
async def test_admin_step_crash_is_recovered_in_process(adapters, monkeypatch):
    """A crash inside the step must NOT reach the inbox: there it is re-queued
    with backoff and the per-actor claim rule parks every later press of that
    admin («the bot hangs and answers nobody»)."""
    from app import bot_admin
    o = await _owner(adapters)

    def boom(*_a, **_k):
        raise RuntimeError("simulated panel crash")

    monkeypatch.setattr(bot_admin, "_bcast_audience", boom)
    o.mark()
    await o.press("adm_bcast")
    await o.say("متن همگانی")
    assert any("خطای غیرمنتظره" in x for x in o.texts()), "no visible recovery"
    assert (await o.user()).state is None, "a crashing step must be disarmed"
    async with db.session_scope() as s:
        from app.db import AdminNotification
        notes = list((await s.execute(
            select(AdminNotification)
            .where(AdminNotification.title.contains("پنل مدیریت"))
            .order_by(AdminNotification.id.desc()))).scalars())
        assert notes and "adm_bcast_text" in notes[0].body

    # the stream keeps flowing: the very next message is answered normally
    monkeypatch.undo()
    o.mark()
    await o.press("adm_bcast")
    await o.say("بدون مشکل")
    assert any("ذخیره شد" in x for x in o.texts())


@pytest.mark.asyncio
async def test_admin_button_crash_is_answered_and_keeps_the_composed_message(adapters,
                                                                            monkeypatch):
    """A crash inside a PANEL BUTTON must not escape to the inbox either (it
    would park that admin's whole stream), and it must not throw away the
    broadcast message that is already composed."""
    from app import bot_admin
    o = await _owner(adapters)
    o.mark()
    await o.press("adm_bcast")
    await o.say("متن مهم")
    assert (await o.user()).state["step"] == "adm_bcast_aud"

    def boom(*_a, **_k):
        raise RuntimeError("simulated button crash")

    monkeypatch.setattr(bot_admin, "admin_callback", boom)
    o.mark()
    await o.press("adm_stats")
    assert any("خطای غیرمنتظره" in x for x in o.texts()), "button crash was silent"
    assert (await o.user()).state["step"] == "adm_bcast_aud", "composed message lost"

    monkeypatch.undo()
    o.mark()
    await o.press("adm_baud_all")
    async with db.session_scope() as s:
        camp = (await s.execute(select(BroadcastCampaign).order_by(
            BroadcastCampaign.id.desc()))).scalars().first()
    assert camp is not None and camp.message == "متن مهم"


@pytest.mark.asyncio
async def test_say_never_raises_when_the_platform_adapter_is_missing(adapters):
    from app.bot_admin import _say
    o = await _owner(adapters)
    u = await o.user()
    saved = RUNTIME.pop("adapter_telegram")
    try:
        await _say(u, "hi")                    # must not raise, must log
    finally:
        RUNTIME["adapter_telegram"] = saved
    await _say(u, "hi")                        # and works again once restored


# ------------------------------------------------------- new segments ------
async def _seed_segments(*, with_owner: bool = False) -> dict[str, set]:
    """Build a deterministic population and return the expected id sets.

    ``with_owner`` accounts for the owner persona, who registers through the
    real bot (registered_at = now → every rolling window, no VIP grant).
    """
    now = utcnow()

    async def add(pid, *, days_ago=60, vip=None, blocked=False):
        async with db.session_scope() as s:
            u = User(platform="telegram", platform_user_id=pid, display_name=f"U{pid}",
                     age=25, gender="male", language="fa", accepted_rules_at=now,
                     registration_rewarded=True, registered_at=now - timedelta(days=days_ago),
                     bot_blocked=blocked)
            s.add(u)
            await s.flush()
            if vip == "live":
                s.add(MemberGrant(user_id=u.id, sku="vip30", purchase_id=f"p-{pid}",
                                  expires_at=now + timedelta(days=10)))
            elif vip == "expired":
                s.add(MemberGrant(user_id=u.id, sku="vip30", purchase_id=f"p-{pid}",
                                  expires_at=now - timedelta(days=1)))

    await add("vip1", days_ago=60, vip="live")       # long-time VIP
    await add("vip2", days_ago=0, vip="live")        # VIP registered an hour ago
    await add("old1", days_ago=60, vip="expired")    # lapsed VIP → non-VIP
    await add("new1", days_ago=0)                    # today
    await add("new2", days_ago=3)                    # this week
    await add("new3", days_ago=10)                   # this month
    await add("old2", days_ago=90)                   # none of the windows
    await add("blk1", days_ago=0, blocked=True)      # isolated from every segment

    expected = {
        "all": {"vip1", "vip2", "old1", "new1", "new2", "new3", "old2"},
        "vip": {"vip1", "vip2"},
        "non_vip": {"old1", "new1", "new2", "new3", "old2"},
        "new_24h": {"vip2", "new1"},
        "new_7d": {"vip2", "new1", "new2"},
        "new_30d": {"vip2", "new1", "new2", "new3"},
    }
    if with_owner:
        me = str(OWNER_TG)
        for key in ("all", "non_vip", "new_24h", "new_7d", "new_30d"):
            expected[key].add(me)
    return expected


@pytest.mark.asyncio
async def test_new_audience_queries(adapters):
    expected = await _seed_segments()
    async with db.session_scope() as s:
        for audience, want in expected.items():
            got = {u.platform_user_id
                   for u in await service.broadcast_targets(s, audience)}
            assert got == want, f"{audience}: {sorted(got)} != {sorted(want)}"
            count = await service.broadcast_target_count(s, audience)
            assert count == len(want), f"{audience} count {count}"
    # labels exist for every segment the bot can offer
    from app.bot_admin import BCAST_AUDIENCES
    for audience in BCAST_AUDIENCES:
        assert service.AUDIENCE_LABELS.get(audience), f"missing label for {audience}"


@pytest.mark.asyncio
async def test_inline_picker_offers_the_new_segments(adapters):
    o = await _owner(adapters)
    await _seed_segments(with_owner=True)
    o.mark()
    await o.press("adm_bcast")
    await o.say("سلام به همه")
    offered = datas(glass(o)[-1])
    assert NEW_SEGMENT_BUTTONS <= offered, sorted(offered)
    assert {"adm_baud_all", "adm_baud_telegram", "adm_baud_bale",
            "adm_baud_incomplete", "adm_baud_active_7d", "adm_baud_inactive_7d",
            "adm_baud_low_balance"} <= offered


@pytest.mark.asyncio
@pytest.mark.parametrize("button,audience", [
    ("adm_baud_vip", "vip"),
    ("adm_baud_non_vip", "non_vip"),
    ("adm_baud_new_24h", "new_24h"),
    ("adm_baud_new_7d", "new_7d"),
    ("adm_baud_new_30d", "new_30d"),
])
async def test_each_new_segment_starts_a_campaign(adapters, button, audience):
    o = await _owner(adapters)
    expected = await _seed_segments(with_owner=True)
    o.mark()
    await o.press("adm_bcast")
    await o.say("پیام آزمایشی")
    await o.press(button)
    async with db.session_scope() as s:
        camp = (await s.execute(select(BroadcastCampaign).order_by(
            BroadcastCampaign.id.desc()))).scalars().first()
        assert camp is not None and camp.status == "sending"
        assert camp.audience == audience
        assert camp.audience_label == service.AUDIENCE_LABELS[audience]
        assert camp.target_count == len(expected[audience])
        assert camp.message == "پیام آزمایشی"
        assert (await o.user()).state is None
    assert any(service.AUDIENCE_LABELS[audience] in x for x in o.texts())
