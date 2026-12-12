"""v2.12 tests: speed under flood control (per-chat 429s, optional keyboard
clean-ups, no platform I/O while rows are locked), persona-sim findings
(Bale stickers, one-message rules screen) and the wider button colouring."""
from __future__ import annotations

import asyncio
import json
import time
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import select, update

from test_all import FakeAdapter, _UPD_SEQ, adapters, clean_db, mk_user  # noqa: F401
from test_chat_personas import Persona, active_chat_id, pair
from app import db, keyboards, panels, service
from app.db import QueueEntry, User, utcnow
from app.i18n import tr
from app.platform import BaleAdapter, TelegramAdapter


def _mock(adp, handler):
    adp._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    adp.rate_per_sec = 1000


def _ok(request: httpx.Request, n=[0]) -> httpx.Response:
    n[0] += 1
    return httpx.Response(200, json={"ok": True, "result": {"message_id": n[0]}})


# ------------------------------------------------------- flood control --
@pytest.mark.asyncio
async def test_one_flooded_chat_never_stalls_the_others():
    """v2.11 paused the WHOLE adapter on every 429 — the root cause of the
    reported slowness. Now only the flooded chat waits."""
    tg = TelegramAdapter("1:a", "s")
    hits = {"n": 0}

    def handler(request):
        body = json.loads(request.content)
        if body["chat_id"] == 1 and hits["n"] == 0:
            hits["n"] += 1
            return httpx.Response(429, json={"ok": False, "error_code": 429, "description": "flood",
                                             "parameters": {"retry_after": 2}})
        return _ok(request)

    _mock(tg, handler)
    slow = asyncio.create_task(tg.send_message(1, "x"))
    await asyncio.sleep(0.1)
    t0 = time.monotonic()
    for chat in range(2, 12):              # ten other chats keep flowing
        await tg.send_message(chat, "hi")
    # Other chats must keep flowing DURING chat 1's 2 s flood cooldown. The
    # proof is that the flooded send is still pending — a wall-clock bound
    # alone would flake on a loaded runner.
    assert time.monotonic() - t0 < 1.5
    assert not slow.done(), "other chats must not be blocked by chat 1's cooldown"
    assert (await slow)["message_id"]       # …and the flooded one is not lost
    assert tg.stats["global_cooldowns"] == 0
    await tg.close()


@pytest.mark.asyncio
async def test_real_message_survives_repeated_429s_but_optional_edit_gives_up():
    tg = TelegramAdapter("1:b", "s")
    state = {"n": 0}

    def handler(request):
        state["n"] += 1
        if state["n"] <= 2:
            return httpx.Response(429, json={"ok": False, "error_code": 429, "description": "flood",
                                             "parameters": {"retry_after": 0.5}})
        return _ok(request)

    _mock(tg, handler)
    assert (await tg.send_message(5, "important"))["message_id"]
    assert state["n"] == 3                 # retried through two 429s
    state["n"] = 0
    tg._per_chat.clear(); tg._chat_cooldown.clear()
    with pytest.raises(Exception):         # optional: one try, no retry
        await tg.edit_reply_markup(6, 1, None, optional=True)
    assert state["n"] == 1
    await tg.close()


@pytest.mark.asyncio
async def test_optional_cleanup_waits_for_budget_instead_of_competing(monkeypatch):
    """A keyboard clean-up that finds the chat busy is deferred, not sent
    in the middle of a burst of real messages."""
    tg = TelegramAdapter("1:c", "s")
    _mock(tg, _ok)
    for _ in range(tg.chat_burst):
        await tg.send_message(7, "burst")
    assert await tg.edit_reply_markup(7, 1, None, optional=True) is None
    later = []
    monkeypatch.setattr(panels, "_later", lambda delay, coro: (later.append(delay), coro.close()))
    assert await panels.strip(tg, "telegram", 7, 1) is False
    assert later == [2.0]                  # retried once, a moment later
    await tg.close()


@pytest.mark.asyncio
async def test_bale_stays_under_its_documented_rate():
    bale = BaleAdapter("1:x")
    assert bale.rate_per_sec < 20 and bale.chat_burst <= TelegramAdapter.chat_burst
    await bale.close()


# ------------------------------------------- no I/O while rows are locked --
@pytest.mark.asyncio
async def test_invites_are_sent_after_the_transaction_commits(adapters, monkeypatch):
    """invite_recently_active used to send while holding the invited users'
    row locks; with Postgres the invited users' own updates then failed with
    «canceling statement due to lock timeout»."""
    from app import bot
    for i in range(3):
        await mk_user("telegram", str(9300 + i))
    async with db.session_scope() as s:
        await s.execute(update(User).values(last_seen_at=utcnow() - timedelta(minutes=2)))
    seen_committed = []

    async def fake_send(user, key, **kw):
        # a DIFFERENT session must already see last_invite_at → committed
        async with db.session_scope() as s2:
            row = await s2.get(User, user.id)
            seen_committed.append(row.last_invite_at is not None)

    monkeypatch.setattr(bot, "send", fake_send)
    inviter = await mk_user("telegram", "9399")
    await bot.invite_recently_active(inviter)
    assert len(seen_committed) == 3 and all(seen_committed)


@pytest.mark.asyncio
async def test_queue_wait_nudge_commits_before_sending(adapters):
    from app import growth
    tg, _ = adapters
    u = await mk_user("telegram", "9401")
    async with db.session_scope() as s:
        s.add(QueueEntry(user_id=u.id, gender=u.gender or "male", age_group="all",
                         created_at=utcnow() - timedelta(seconds=90)))
    orig = tg.send_message

    async def checking_send(chat_id, text, **kw):
        async with db.session_scope() as s2:
            e = (await s2.execute(select(QueueEntry))).scalars().first()
            assert e.notified_at is not None       # already committed
        return await orig(chat_id, text, **kw)

    tg.send_message = checking_send
    assert await growth.notify_stale_queue_waiters() == 1


def test_last_seen_is_written_at_most_once_a_minute():
    from app.bot import _touch_seen
    u = User(platform="telegram", platform_user_id="1")
    _touch_seen(u)
    first = u.last_seen_at
    _touch_seen(u)
    assert u.last_seen_at == first
    u.last_seen_at = first - timedelta(seconds=61)
    _touch_seen(u)
    assert u.last_seen_at > first - timedelta(seconds=61)


# ----------------------------------------------------- persona findings --
@pytest.mark.asyncio
async def test_bale_sticker_is_relayed_not_rejected(adapters):
    """v2.13: Bale→Bale stickers go through (sendSticker, copyMessage fallback)."""
    _, bale = adapters
    a = Persona("bale", 9501, "Arash", 25, "male")
    b = Persona("bale", 9502, "Bahar", 24, "female")
    await pair(adapters, a, b)
    await a.send(sticker={"file_id": "st1", "file_unique_id": "u1", "width": 512, "height": 512})
    assert not a.got("msg_rejected_bale_kind")
    assert not a.got("msg_rejected_cross")      # both are on Bale — not «another platform»
    assert [m for m in b.inbox() if "[sticker]" in str(m)]


@pytest.mark.asyncio
async def test_rules_screen_is_one_message_with_the_accept_button(adapters):
    tg, _ = adapters
    p = Persona("telegram", 9601, "Nika", 23, "female")
    await p.say("/start")
    p.mark()
    await p.press("lang_fa")
    texts = p.texts()
    rules = [t for t in texts if tr("fa", "rules_body")[:30] in t]
    assert len(rules) == 1 and tr("fa", "accept_rules")[:20] in rules[0]
    assert "accept_rules" in {b.get("callback_data") for row in p.last_glass() or [] for b in row}
    assert len(texts) <= 2                      # «language set» + rules


# ------------------------------------------------------------ colours --
def test_more_buttons_coloured_by_purpose():
    s = keyboards.auto_style
    assert s("anonr_ab12") == "primary"
    assert s("anonblk_ab12") == s("anonrep_ab12") == "danger"
    assert s("m:ra:4") == "success" and s("m:rd:4") == "danger"
    assert s("rw:conv") == s("rw:wd") == s("rw:wdok") == s("referral") == "success"
    assert s("gf_everyone") == s("resume_signup") == "primary"
    assert s("admub_5_unban") == s("admban_3_revoke") == s("admuc_5_100") == "success"
    assert s("admub_5_24") == s("admuc_5_-10") == s("admrep_2_pban") == s("adm_restore_go") == "danger"
    # pickers and lists stay plain — colour only what should stand out
    for plain in ("gf_female", "reg_male", "byear_2000", "bmon_3", "wyr:4:0", "gh:send:xo:5",
                  "rw:hist", "edit_bio", "admrep_2_dismiss", "back_home", "lk:3"):
        assert s(plain) is None, plain


def test_normal_keyboard_highlights_only_key_buttons_on_telegram():
    def styles(kb, colors=True):
        m = keyboards.build_markup(kb, colors=colors)
        return {keyboards.action_for(b["text"]): b.get("style") for row in m["keyboard"] for b in row}

    home = styles(keyboards.home_keyboard("fa"))
    # Overhaul §15: «بازی با دوستان» is consolidated into 👥 دوستان.
    assert home == {"search": "primary", "anon_hub": None, "friends_list": None, "profile": None,
                    "wallet": "success", "rewards": "success", "settings_help": None}
    assert styles(keyboards.home_keyboard("en", searching=True))["stop_search"] == "danger"
    chat = styles(keyboards.chat_keyboard("fa"))
    # v2.16: the bottom keyboard's end button was replaced by add-to-friends
    assert chat["chat_next"] == "primary" and chat["chat_addfriend"] == "success"
    assert chat.get("chat_end") == "danger"    # end lives in the glass panel now
    assert sum(1 for v in chat.values() if v) == 3
    room = styles(keyboards.chat_keyboard("ru", friend=True))
    assert room["chat_end"] == "danger" and sum(1 for v in room.values() if v) == 1
    # Bale: no colours at all
    assert all(v is None for v in styles(keyboards.home_keyboard("fa"), colors=False).values())
    # explicit style wins (also «no colour»)
    kb = {"keyboard": [[{"text": tr("fa", "btn_search"), "style": None}, {"text": "x", "style": "danger"}]]}
    row = keyboards.build_markup(kb, colors=True)["keyboard"][0]
    assert "style" not in row[0] and row[1]["style"] == "danger"
