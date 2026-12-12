"""v2.11 tests: normal (reply) keyboards + coloured glass buttons, the
keyboard-label intercept, the match card, profile likes, media / forwarded
admin broadcasts and the faster shared update lane."""
from __future__ import annotations

import asyncio
import json
from datetime import timedelta

import pytest
from sqlalchemy import select, update

from test_all import FakeAdapter, _UPD_SEQ, adapters, clean_db, mk_user  # noqa: F401
from test_chat_personas import Persona, active_chat_id, datas, pair
from app import db, keyboards, service
from app.config import RUNTIME, settings
from app.db import BroadcastCampaign, Chat, ProfileLike, UpdateInbox, User, utcnow
from app.i18n import tr
from app.platform import BaleAdapter, PlatformError, TelegramAdapter

OWNER_TG = 860835914


def tina():
    return Persona("telegram", 9801, "Tina", 26, "female")


def bardia():
    return Persona("bale", 9802, "Bardia", 27, "male")


def owner():
    return Persona("telegram", OWNER_TG, "Boss", 35, "male")


def glass_kbs(p: Persona):
    return [k for _, k in p.inbox() if isinstance(k, list) and k]


def raw_datas(kb) -> set:
    return {b.get("callback_data") for row in kb or [] for b in row}


# ------------------------------------------------------------ keyboards --
def test_auto_style_colours_follow_the_meaning_of_the_button():
    s = keyboards.auto_style
    assert s("search") == s("chat_next") == s("c:7:chat_more") == s("home_more") == "primary"
    assert s("buy_pkg_20") == s("chat_gift") == s("m:coins") == s("adm_bcf_fwd") == "success"
    assert s("c:7:chat_end") == s("chat_report") == s("chat_block") == s("adm_bcast_cancel") == "danger"
    assert s("back_home") is None and s("lk:5:m") is None and s("lang_fa") is None
    assert s("paysupport_ticket") is None        # support is not a purchase


def test_glass_markup_coloured_on_telegram_and_plain_on_bale():
    rows = [[{"text": "end", "callback_data": "c:1:chat_end"},
             {"text": "plain", "callback_data": "chat_next", "style": None},
             {"text": "forced", "callback_data": "back_home", "style": "success"},
             {"text": "link", "url": "https://t.me/x"}]]
    tg = keyboards.build_markup(rows, colors=True)["inline_keyboard"][0]
    assert tg[0]["style"] == "danger" and "style" not in tg[1] and tg[2]["style"] == "success"
    assert "style" not in tg[3]
    bale = keyboards.build_markup(rows, colors=False)["inline_keyboard"][0]
    assert all("style" not in b for b in bale)
    assert rows[0][0] == {"text": "end", "callback_data": "c:1:chat_end"}   # input untouched


def test_reply_markup_minimal_on_bale_and_persistent_on_telegram():
    kb = keyboards.chat_keyboard("fa")
    tg = keyboards.build_markup(kb, colors=True)
    bale = keyboards.build_markup(kb, colors=False)
    strip = lambda rows: [[b["text"] for b in r] for r in rows]   # noqa: E731
    assert strip(tg["keyboard"]) == strip(bale["keyboard"])
    assert tg["resize_keyboard"] and tg["is_persistent"] and tg["input_field_placeholder"]
    assert set(bale) == {"keyboard", "resize_keyboard"}
    # v2.12: Telegram reply buttons may carry a colour; Bale gets text only
    assert all(set(b) <= {"text", "style"} for row in tg["keyboard"] for b in row)
    assert all(set(b) == {"text"} for row in bale["keyboard"] for b in row)
    assert keyboards.build_markup({"remove_keyboard": True}, colors=False) == {"remove_keyboard": True}


def test_home_keyboard_layout_matches_the_approved_design():
    home = keyboards.home_keyboard("fa")
    acts = [[keyboards.action_for(lbl) for lbl in row] for row in home["keyboard"]]
    # Overhaul §15: the top-level «game with friends» entry is consolidated
    # into 👥 دوستان; the friends button owns that space alone.
    # v2.18: the anon-message hub sits next to «شروع گفت‌وگو» on row 1.
    assert acts == [["search", "anon_hub"], ["friends_list", "profile"], ["wallet", "rewards"],
                    ["settings_help"]]
    searching = keyboards.home_keyboard("fa", searching=True)
    assert keyboards.action_for(searching["keyboard"][0][0]) == "stop_search"
    assert keyboards.action_for(searching["keyboard"][0][1]) == "anon_hub"
    admin = keyboards.home_keyboard("fa", admin=True)
    assert keyboards.action_for(admin["keyboard"][-1][0]) == "admin_open"
    room = keyboards.chat_keyboard("fa", friend=True)
    room_acts = {keyboards.action_for(lbl) for row in room["keyboard"] for lbl in row}
    assert "chat_next" not in room_acts and {"chat_end", "chat_fun", "chat_tools"} <= room_acts


def test_labels_are_unambiguous_in_every_language():
    from app.i18n import LANG_NAMES
    for lang in LANG_NAMES:
        seen = {}
        for key, action in keyboards._ACTIONS.items():
            label = tr(lang, key).strip()
            assert 0 < len(label) <= 64
            assert seen.setdefault(label, action) == action, (lang, label)
            assert keyboards.action_for(label) == action
            assert keyboards.action_for(f"  {label} ") == action
    assert keyboards.action_for("سلام") is None and keyboards.action_for("") is None
    assert keyboards.action_for("x" * 100) is None


@pytest.mark.asyncio
async def test_real_adapters_coloured_buttons_on_both_platforms():
    """v2.16: docs.bale.ai documents `style` with the same primary/success/
    danger values as Telegram — coloured buttons go to BOTH platforms.
    Bale still skips the Telegram-only reply-keyboard extras."""
    calls = []

    async def fake_call(self, method, payload=None, files=None):
        calls.append((self.platform, method, payload, files))
        return {"message_id": 1}

    tg, bale = TelegramAdapter("1:x", "s"), BaleAdapter("1:x")
    for a in (tg, bale):
        a.call = fake_call.__get__(a)
        a.rate_per_sec = 1000
    rows = [[{"text": "end", "callback_data": "chat_end"}]]
    await tg.send_message(1, "t", keyboard=rows)
    await bale.send_message(1, "b", keyboard=rows)
    await bale.send_media(1, "photo", bytes_data=b"x", keyboard=rows, caption="c")
    assert calls[0][2]["reply_markup"]["inline_keyboard"][0][0]["style"] == "danger"
    assert calls[1][2]["reply_markup"]["inline_keyboard"][0][0]["style"] == "danger"
    sent_markup = json.loads(calls[2][2]["reply_markup"])     # multipart → JSON string
    assert sent_markup["inline_keyboard"][0][0]["style"] == "danger"
    # reply keyboards: Telegram keeps is_persistent/placeholder, Bale neither
    from app import keyboards
    await tg.send_message(1, "t2", keyboard=keyboards.chat_keyboard("fa"))
    await bale.send_message(1, "b2", keyboard=keyboards.chat_keyboard("fa"))
    tg_kb, bale_kb = calls[-2][2]["reply_markup"], calls[-1][2]["reply_markup"]
    assert tg_kb.get("is_persistent") and tg_kb.get("input_field_placeholder")
    assert set(bale_kb) == {"keyboard", "resize_keyboard"}
    await tg.forward_message(5, 6, 7)
    assert calls[-1][1] == "forwardMessage" and calls[-1][2] == {
        "chat_id": 5, "from_chat_id": 6, "message_id": 7}
    await tg.close(); await bale.close()


# ------------------------------------------------- keyboards in the bot --
@pytest.mark.asyncio
async def test_keyboard_follows_the_user_home_search_chat_home(adapters):
    t, b = tina(), bardia()
    await t.register(adapters); await b.register(adapters)
    t.mark()
    await t.press("back_home")
    assert t.last_reply_kb()["mode"] == "home"
    t.mark()
    await t.press("search"); await t.press("gf_everyone")
    assert t.last_reply_kb()["mode"] == "search"
    t.mark(); b.mark()
    await b.press("search"); await b.press("gf_everyone")
    cid = await active_chat_id()
    assert cid
    for p in (t, b):
        assert p.last_reply_kb()["mode"] == "chat"
        card = [k for k in glass_kbs(p) if any(str(d).startswith("lk:") for d in raw_datas(k))]
        assert card, p.inbox()
        # Spec §4: [🤍 likes · 🎁 gifts] / [🎁 gift · 🎮 play] / [⏭ next · 🚩 report]
        assert raw_datas(card[-1]) == {f"lk:{cid}:m", f"giftlist:{cid}",
                                       f"c:{cid}:chat_gift", f"c:{cid}:chat_fun",
                                       f"c:{cid}:chat_next", f"c:{cid}:chat_report",
                                       f"c:{cid}:chat_icebreaker", f"c:{cid}:chat_addfriend"}
        assert "🤍 0" in [btn["text"] for row in card[-1] for btn in row]
        assert any(btn["text"].startswith("🎁") for row in card[-1] for btn in row)
    # ending the chat: 🚪 asks for confirmation first (§5), ✅ ends it
    t.mark(); b.mark()
    await t.say(tr("fa", "btn_end"))
    async with db.session_scope() as s:
        assert (await s.get(Chat, cid)).status == "active"   # confirm shown only
    assert tr("fa", "confirm_end_ask") in t.texts()
    await t.press_chat("endok")
    async with db.session_scope() as s:
        assert (await s.get(Chat, cid)).status == "ended"
    for p in (t, b):
        assert p.last_reply_kb().get("mode") == "home", p.inbox()
    t.assert_clean(); b.assert_clean()


@pytest.mark.asyncio
async def test_keyboard_labels_are_never_relayed_and_stale_buttons_rerender(adapters):
    t, b = tina(), bardia()
    cid = await pair(adapters, t, b)
    # a label is a command: partner never sees it, the action runs
    await t.say(tr("fa", "btn_chat_partner"))
    assert tr("fa", "btn_chat_partner") not in b.texts()
    assert any(str(d).startswith(f"lk:{cid}") for k in glass_kbs(t) for d in raw_datas(k))
    # «☰ امکانات بیشتر» opens the coloured extras glass panel
    t.mark()
    await t.say(tr("fa", "btn_chat_more"))
    assert f"c:{cid}:chat_icebreaker" in raw_datas(glass_kbs(t)[-1])
    # an English label works too (old keyboard after a language switch)
    t.mark()
    await t.say(tr("en", "btn_chat_more"))
    assert glass_kbs(t)
    # a home button inside the chat re-renders the chat menu, nothing relayed
    t.mark()
    await t.say(tr("fa", "btn_rk_store"))
    assert t.last_reply_kb().get("mode") == "chat"
    assert tr("fa", "btn_rk_store") not in b.texts()
    # a FORWARDED message that happens to contain a label is normal chat text
    b.mark()
    await t.send(text=tr("fa", "btn_next"), forward_origin={"type": "hidden_user", "sender_user_name": "X"})
    assert await active_chat_id() == cid
    # ordinary text still flows
    await t.say("سلام خوبی؟")
    assert "سلام خوبی؟" in b.texts()
    # stale chat keyboard after the chat ended: re-renders home, no error
    await b.end_chat()
    t.mark()
    await t.say(tr("fa", "btn_next"))
    assert t.last_reply_kb().get("mode") == "home"
    assert await active_chat_id() is None
    t.assert_clean(); b.assert_clean()


@pytest.mark.asyncio
async def test_label_clears_a_half_finished_input_step(adapters):
    t = tina()
    await t.register(adapters)
    await t.set_state({"step": "bio"})
    t.mark()
    await t.say(tr("fa", "btn_profile"))
    assert (await t.user()).state in (None, {})
    assert (await t.user()).bio != tr("fa", "btn_profile")
    t.assert_clean()


@pytest.mark.asyncio
async def test_home_more_panel_has_link_direct_help_language(adapters):
    t = tina()
    await t.register(adapters)
    t.mark()
    await t.say(tr("fa", "btn_home_more"))
    d = raw_datas(glass_kbs(t)[-1])
    assert {"help", "language", "notify", "privacy", "back_home"} == d


# ----------------------------------------------------------------- likes --
@pytest.mark.asyncio
async def test_like_toggle_notifies_once_and_shows_on_profile(adapters):
    t, b = tina(), bardia()
    cid = await pair(adapters, t, b)
    tg, bale = adapters
    tg.edits.clear()
    await t.press(f"lk:{cid}:m")
    assert tg.toasts[-1][1] == tr("fa", "like_done")
    edited = tg.edits[-1][2]
    assert edited[1][0]["text"] == "❤️ 1" and f"c:{cid}:chat_next" in raw_datas(edited)
    assert b.texts().count(tr("fa", "like_received", count=1)) == 1
    assert tr("fa", "like_received", count=1).split("\n")[0] not in t.texts()
    # withdraw → 🤍 0, no notice
    b.mark()
    await t.press(f"lk:{cid}:m")
    assert tg.toasts[-1][1] == tr("fa", "like_undone") and tg.edits[-1][2][1][0]["text"] == "🤍 0"
    assert not b.texts()
    # like again → counted, but the liked user is not spammed again
    await t.press(f"lk:{cid}:m")
    assert tg.edits[-1][2][1][0]["text"] == "❤️ 1"
    assert not any("لایک" in x for x in b.texts())
    async with db.session_scope() as s:
        assert await service.like_count(s, (await b.user()).id) == 1
        assert len((await s.execute(select(ProfileLike))).scalars().all()) == 1
    # the partner card also carries the like button, with the live state
    t.mark()
    await t.press_chat("chat_partner")
    assert any(b_["text"] == "❤️ 1" and b_["callback_data"] == f"lk:{cid}:m"
               for k in glass_kbs(t) for row in k for b_ in row)
    # Bardia sees his like count on his own profile (spec §24 header line)
    b.mark()
    await b.end_chat()
    b.mark()
    await b.press("profile")
    assert any("✨ 🤍 1 · 🎁 0" in x for x in b.texts())
    t.assert_clean(); b.assert_clean()


@pytest.mark.asyncio
async def test_like_rules_strangers_old_chats_and_self(adapters):
    t, b = tina(), bardia()
    cid = await pair(adapters, t, b)
    stranger = Persona("telegram", 9809, "Stranger", 30, "male")
    await stranger.register(adapters)
    tg, _ = adapters
    await stranger.press(f"lk:{cid}")
    assert tg.toasts[-1][1] == tr("fa", "like_unavailable")
    # an ended chat keeps the card likeable for a day
    await t.end_chat()
    await t.press(f"lk:{cid}")
    assert tg.toasts[-1][1] == tr("fa", "like_done")
    async with db.session_scope() as s:
        await s.execute(update(Chat).where(Chat.id == cid).values(ended_at=utcnow() - timedelta(days=2)))
    await t.press(f"lk:{cid}")
    assert tg.toasts[-1][1] == tr("fa", "like_unavailable")
    await t.press("lk:abc")      # malformed → silently answered
    async with db.session_scope() as s:
        tid = (await t.user()).id
        assert await service.toggle_like(s, tid, tid) == (False, 0, False)
        assert await service.like_count(s, (await b.user()).id) == 1
    t.assert_clean()


# ------------------------------------------------------ media broadcast --
async def _start_broadcast(adapters, o: Persona, message: dict, choice: str | None = None,
                           audience: str = "adm_baud_all") -> int:
    from app import main as main_mod
    o.mark()
    await o.press("adm_bcast")
    await o.send(**message)
    if choice:
        assert {"adm_bcf_fwd", "adm_bcf_copy"} <= raw_datas(glass_kbs(o)[-1])
        await o.press(choice)
    assert "adm_baud_all" in raw_datas(glass_kbs(o)[-1])
    await o.press(audience)
    async with db.session_scope() as s:
        camp = (await s.execute(select(BroadcastCampaign).order_by(
            BroadcastCampaign.id.desc()))).scalars().first()
    assert camp and camp.status == "sending"
    await main_mod._run_broadcast(camp.id, set())
    return camp.id


async def _audience(adapters):
    t, b = tina(), bardia()
    await t.register(adapters); await b.register(adapters)
    o = owner()
    await o.register(adapters)
    return t, b, o


@pytest.mark.asyncio
async def test_photo_broadcast_reaches_both_platforms_with_one_reupload(adapters):
    t, b, o = await _audience(adapters)
    b2 = Persona("bale", 9803, "Baran", 22, "female")
    await b2.register(adapters)
    tg, bale = adapters
    tg.media, bale.media = [], []
    bid = await _start_broadcast(adapters, o, {
        "photo": [{"file_id": "small", "file_size": 10}, {"file_id": "tg-photo", "file_size": 999}],
        "caption": "جشنواره 🎉"})
    tg_media = [m for m in tg.media if str(m["chat_id"]) == str(t.pid)]
    assert tg_media and tg_media[0]["file_id"] == "tg-photo" and tg_media[0]["caption"] == "جشنواره 🎉"
    bale_media = [m for m in bale.media if str(m["chat_id"]) in (str(b.pid), str(b2.pid))]
    assert len(bale_media) == 2 and all(m["type"] == "photo" for m in bale_media)
    assert [m["bytes"] for m in bale_media] == [True, False]      # downloaded + uploaded once
    assert bale_media[1]["file_id"].startswith("up-bale-")        # then reused by file id
    async with db.session_scope() as s:
        camp = await s.get(BroadcastCampaign, bid)
        assert camp.status == "completed" and camp.failed_count == 0
        assert camp.content["type"] == "photo" and camp.forward_mode == "copy"
        assert camp.message.startswith("[") and "جشنواره" in camp.message


@pytest.mark.asyncio
async def test_forwarded_broadcast_forward_mode_and_copy_mode(adapters):
    t, b, o = await _audience(adapters)
    tg, bale = adapters
    fwd = {"text": "خبر مهم", "forward_origin": {"type": "channel", "chat": {"title": "کانال خبری"},
                                                "message_id": 3}}
    tg.forwards = []
    await _start_broadcast(adapters, o, fwd, choice="adm_bcf_fwd")
    assert any(str(c) == str(t.pid) for c, _f, _m in tg.forwards)          # real forward
    bale_texts = [x[1] for x in bale.sent if str(x[0]) == str(b.pid)]
    assert any(x.startswith("↪️ فوروارد از: کانال خبری") and "خبر مهم" in x for x in bale_texts)
    # copy mode: everybody gets a plain message without attribution
    tg.forwards, t_mark = [], len(tg.sent)
    b.mark()
    await _start_broadcast(adapters, o, fwd, choice="adm_bcf_copy")
    assert not tg.forwards
    assert "خبر مهم" in [x[1] for x in tg.sent[t_mark:] if str(x[0]) == str(t.pid)]
    assert "خبر مهم" in b.texts() and not any("فوروارد از" in x for x in b.texts())


@pytest.mark.asyncio
async def test_forward_falls_back_to_labelled_copies_when_source_deleted(adapters, monkeypatch):
    t, b, o = await _audience(adapters)
    tg, _ = adapters
    calls = []

    async def gone(chat_id, from_chat_id, message_id, bulk=False):
        calls.append(chat_id)
        raise PlatformError("forwardMessage", 400, "Bad Request: message to forward not found")
    monkeypatch.setattr(tg, "forward_message", gone)
    mark = len(tg.sent)
    bid = await _start_broadcast(adapters, o, {
        "video": {"file_id": "vid1", "file_size": 100}, "caption": "ویدیو",
        "forward_from": {"first_name": "Ali", "id": 5}}, choice="adm_bcf_fwd")
    assert len(calls) == 1                                    # tried once, then copies
    vids = [m for m in tg.media if m["type"] == "video" and str(m["chat_id"]) == str(t.pid)]
    assert vids and vids[-1]["caption"].startswith("↪️ فوروارد از: Ali")
    async with db.session_scope() as s:
        assert (await s.get(BroadcastCampaign, bid)).failed_count == 0
    assert len(tg.sent) > mark


@pytest.mark.asyncio
async def test_broadcast_rejects_unsupported_and_counts_platform_failures(adapters, monkeypatch):
    t, b, o = await _audience(adapters)
    o.mark()
    await o.press("adm_bcast")
    await o.send(sticker={"file_id": "st"})
    assert any("قابل ارسال همگانی نیست" in x for x in o.texts())
    assert (await o.user()).state["step"] == "adm_bcast_text"
    await o.say("لغو")
    assert not (await o.user()).state
    # a cross-platform file that is too big fails per user, not the campaign
    _, bale = adapters
    monkeypatch.setattr(settings, "cross_media_max_bytes", 50)
    bid = await _start_broadcast(adapters, o, {
        "document": {"file_id": "doc", "file_size": 5000, "file_name": "a.pdf"}, "caption": ""})
    async with db.session_scope() as s:
        camp = await s.get(BroadcastCampaign, bid)
        assert camp.status == "completed" and camp.failed_count == 1 and camp.delivered_count >= 2


def test_extract_content_and_forward_labels():
    from app.broadcast_media import extract_content, forward_label, preview
    assert forward_label({"forward_origin": {"type": "user", "sender_user": {
        "first_name": "Sara", "last_name": "K"}}}) == "Sara K"
    assert forward_label({"forward_origin": {"type": "hidden_user", "sender_user_name": "Hid"}}) == "Hid"
    assert forward_label({"forward_from_chat": {"title": "Chan"}}) == "Chan"
    assert forward_label({"text": "x"}) in (None, "")
    c = extract_content("telegram", {"chat": {"id": 1}, "message_id": 2, "voice": {
        "file_id": "v", "file_size": 3}, "caption": "hi"})
    assert c["type"] == "voice" and c["file_id"] == "v" and c["caption"] == "hi"
    assert extract_content("telegram", {"chat": {"id": 1}, "message_id": 2,
                                        "animation": {"file_id": "g"},
                                        "document": {"file_id": "g"}})["type"] == "animation"
    assert extract_content("telegram", {"chat": {"id": 1}, "message_id": 2, "poll": {}}) is None
    assert preview({"type": "text", "text": "abc"}) == "abc"


# ---------------------------------------------------------------- speed --
@pytest.mark.asyncio
async def test_shared_lane_keeps_per_actor_order_and_runs_actors_in_parallel(adapters, monkeypatch):
    from app import bot, inbox
    order, running, peak = [], [0], [0]

    async def fake_process(platform, payload):
        running[0] += 1
        peak[0] = max(peak[0], running[0])
        await asyncio.sleep(0.05)
        order.append((payload["message"]["from"]["id"], payload["message"]["text"]))
        running[0] -= 1
    monkeypatch.setattr(bot, "process_update", fake_process)
    uid = 900000
    for k in range(3):
        for actor in (1, 2, 3, 4):
            uid += 1
            await inbox.enqueue("telegram", {"update_id": uid, "message": {
                "message_id": uid, "chat": {"id": actor}, "from": {"id": actor}, "text": str(k)}})
    workers = [asyncio.create_task(inbox.worker(None)) for _ in range(4)]
    try:
        for _ in range(750):        # 15 s budget: only a real deadlock fails this
            if len(order) == 12:
                break
            await asyncio.sleep(0.02)
    finally:
        for w in workers:
            w.cancel()
        await asyncio.gather(*workers, return_exceptions=True)
    assert len(order) == 12
    for actor in (1, 2, 3, 4):
        assert [t for a, t in order if a == actor] == ["0", "1", "2"]
    assert peak[0] >= 2                 # different people really ran at the same time


@pytest.mark.asyncio
async def test_rebalance_moves_rows_of_an_old_partition_count(adapters):
    from app import inbox
    async with db.session_scope() as s:
        s.add(UpdateInbox(platform="telegram", update_id=1, actor="a", partition=7, payload={}))
        s.add(UpdateInbox(platform="telegram", update_id=2, actor="b", partition=0, payload={}))
    assert await inbox.rebalance() == 1
    async with db.session_scope() as s:
        parts = sorted(r.partition for r in (await s.execute(select(UpdateInbox))).scalars())
    assert parts == [0, 0]


def test_pool_auto_sizes_for_the_worker_count(monkeypatch):
    """12 workers × 2 connections + 4 must fit, even with a tiny DB_POOL_SIZE."""
    from app import db as db_mod
    captured = {}

    def fake_engine(url, **kw):
        captured.update(kw)
        return object()
    monkeypatch.setattr(db_mod, "create_async_engine", fake_engine)
    monkeypatch.setattr(settings, "update_concurrency", 12)
    monkeypatch.setattr(settings, "db_pool_size", 3)
    monkeypatch.setattr(settings, "db_max_overflow", 2)
    old_engine, old_session = db_mod._engine, db_mod.SessionLocal
    try:
        try:
            db_mod.init_engine("postgresql://u:p@h:5432/x")
        except Exception:
            pass   # sessionmaker on a fake engine may complain; kwargs are captured
    finally:
        db_mod._engine, db_mod.SessionLocal = old_engine, old_session
    assert captured["pool_size"] == 10
    assert captured["pool_size"] + captured["max_overflow"] >= 12 * 2 + 4


@pytest.mark.asyncio
async def test_scoped_drain_waits_only_for_its_own_update():
    from app import panels
    slow_done, fast_done = asyncio.Event(), asyncio.Event()

    async def slow():
        # Long enough that a loaded runner's scheduling delay cannot make it
        # finish inside the scoped drain's own budget (that is the whole point
        # of the assertion below), yet well inside drain(timeout=5).
        await asyncio.sleep(2.0)
        slow_done.set()

    async def fast():
        await asyncio.sleep(0.01)
        fast_done.set()

    async def update_a():
        tok = panels.begin_scope()
        panels._background(slow())
        await asyncio.sleep(0)

    async def update_b():
        tok = panels.begin_scope()
        panels._background(fast())
        t0 = asyncio.get_running_loop().time()
        await panels.drain(timeout=5, token=tok)
        return asyncio.get_running_loop().time() - t0

    await asyncio.create_task(update_a())
    took = await asyncio.create_task(update_b())
    # Scopedness is proven by `not slow_done` (slow needs 2 s); `took` only
    # guards against a hang, so its bound sits well under slow's duration
    # instead of at a stopwatch guess.
    assert fast_done.is_set() and not slow_done.is_set() and took < 1.0
    await panels.drain(timeout=5)       # outside a scope: waits for everything
    assert slow_done.is_set()
