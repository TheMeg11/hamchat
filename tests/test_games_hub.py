"""v2.9 persona tests: games hub, one-time invite links, friend rooms and the
compatibility test («تست تفاهم»)."""
from __future__ import annotations

import re
from datetime import timedelta

import pytest
from sqlalchemy import select, update

from test_all import adapters, clean_db  # noqa: F401
from test_chat_personas import Persona, active_chat_id, datas, pair
from app import db
from app.db import Chat, GameInvite, SocialGame, User


def nima():
    return Persona("telegram", 8401, "Nima", 25, "male")


def lili():
    return Persona("bale", 8402, "Lili", 23, "female")


def link_token(texts) -> str:
    for t in reversed(texts):
        m = re.search(r"start=g([0-9a-f]{16})", t)
        if m:
            return m.group(1)
    raise AssertionError(f"no invite link in {texts}")


async def open_link(p: Persona, token: str) -> None:
    await p.say(f"/start g{token}")


async def game_of(chat_id: int) -> SocialGame:
    async with db.session_scope() as s:
        return (await s.execute(select(SocialGame).where(SocialGame.chat_id == chat_id)
                                .order_by(SocialGame.created_at.desc()))).scalars().first()


async def answer_all(p: Persona, gid: str, picks) -> None:
    for pos, opt in enumerate(picks):
        async with db.session_scope() as s:
            g = await s.get(SocialGame, gid)
        await p.press(f"g:{gid}:{g.version}:q{pos}_{opt}")


def all_texts(p: Persona) -> list[str]:
    """Sent + edited texts addressed to this persona."""
    out = [str(m[1]) for m in p.adp.sent if str(m[0]) == str(p.pid)]
    out += [str(e[3]) for e in p.adp.edits if len(e) > 3 and str(e[0]) == str(p.pid)]
    return out


# ------------------------------------------------------------------ tests ---
def test_question_bank_is_big_and_well_formed():
    from app.compat_questions import QUESTIONS
    assert len(QUESTIONS) >= 100
    for q in QUESTIONS:
        assert set(q["q"]) == {"fa", "en", "ru"} and all(q["q"].values())
        assert 2 <= len(q["options"]) <= 4
        for o in q["options"]:
            assert all(o[l] for l in ("fa", "en", "ru")) and len(o["fa"]) <= 40


@pytest.mark.asyncio
async def test_main_menu_has_games_hub_listing_every_game(adapters):
    n = nima()
    await n.register(adapters)
    n.mark()
    await n.press("back_home")
    assert "friends_list" in datas(n.last_kb())
    await n.press("friends_list")
    assert "gh:home" in datas(n.last_kb())
    n.mark()
    await n.press("gh:home")
    kb = datas(n.last_kb())
    for kind in ("compat", "ttt", "coop", "wyr", "icebreaker"):
        assert f"gh:pick:{kind}" in kb
    assert "تست تفاهم" in n.texts()[-1]
    n.assert_clean()


@pytest.mark.asyncio
async def test_link_has_copy_button_and_opens_private_room_with_compat(adapters):
    """Nima (Telegram) sends a compat link to Lili (Bale). Opening it creates a
    friend room, starts the test immediately, both answer 5 questions and
    see answers side by side plus «شما n٪ تفاهم دارید». Nothing is charged."""
    n, l = nima(), lili()
    await n.register(adapters); await l.register(adapters)
    n_coins, l_coins = await n.coins(), await l.coins()
    n.mark()
    await n.press("gh:pick:compat")
    kb = n.last_kb()
    flat = [b for r in kb for b in r]
    copy = [b for b in flat if "copy_text" in b]
    assert copy and copy[0]["copy_text"]["text"].startswith("https://t.me/")
    assert any(b.get("url", "").startswith("https://t.me/share/url") for b in flat)
    assert "gh:fr:compat:0" in datas(kb)
    token = link_token(n.texts())

    n.mark(); l.mark()
    await open_link(l, token)
    cid = await active_chat_id()
    assert cid
    async with db.session_scope() as s:
        chat = await s.get(Chat, cid)
        inv = await s.get(GameInvite, token)
    assert chat.kind == "friend" and inv.status == "used" and inv.chat_id == cid
    # friend-room panel: no «next», has the leave button and compat
    for p in (n, l):
        kb = datas(p.last_kb()) | {d for _, k in p.inbox() if k for d in datas(k)}
        assert "chat_end" in kb and "chat_next" not in kb and "chat_compat" in kb
    g = await game_of(cid)
    assert g.kind == "compat" and g.status == "playing" and len(g.data["qs"]) == 5

    # chat freely, no charge
    l.mark(); n.mark()
    await n.say("سلام لیلی! شماره‌ام ۰۹۱۲۳۴۵۶۷۸۹ ـه")  # contact info is fine among friends
    assert l.texts() == ["سلام لیلی! شماره‌ام ۰۹۱۲۳۴۵۶۷۸۹ ـه"]

    # Nima answers everything first → waits; Lili's answers reveal the result
    await answer_all(n, g.id, [0, 0, 0, 0, 0])
    g = await game_of(cid)
    assert g.status == "playing"
    assert any("منتظر هم‌بازی" in t for t in all_texts(n))
    await answer_all(l, g.id, [0, 1, 0, 1, 0])
    g = await game_of(cid)
    assert g.status == "won"
    for p in (n, l):
        final = [t for t in all_texts(p) if "تفاهم دارید" in t]
        assert final and "۶۰٪" in final[-1], final
        # count the per-question markers only (some option labels contain ✅)
        marks = [ln[0] for ln in final[-1].splitlines() if re.match(r"^[✅❌] [۰-۹]+\.", ln)]
        assert marks.count("✅") == 3 and marks.count("❌") == 2, final[-1]
    assert await n.coins() == n_coins and await l.coins() == l_coins
    n.assert_clean(); l.assert_clean()


@pytest.mark.asyncio
async def test_link_is_one_time_self_and_expired(adapters):
    n, l = nima(), lili()
    k = Persona("telegram", 8403, "Kian", 30, "male")
    for p in (n, l, k):
        await p.register(adapters)
    n.mark()
    await n.press("gh:pick:ttt")
    token = link_token(n.texts())
    # the host opening their own link gets a friendly hint, link stays valid
    n.mark()
    await open_link(n, token)
    assert any("لینک دعوت خودته" in t for t in n.texts())
    assert await active_chat_id() is None
    await open_link(l, token)
    assert await active_chat_id()
    # one-time: a third person is told it was used
    k.mark()
    await open_link(k, token)
    assert any("قبلاً استفاده شده" in t for t in k.texts())
    # expired link
    n.mark()
    cid = await active_chat_id()
    await n.press("chat_end")
    await n.press(f"c:{cid}:confirm_chat_end")
    await n.press("gh:pick:compat")
    t2 = link_token(n.texts())
    async with db.session_scope() as s:
        await s.execute(update(GameInvite).where(GameInvite.token == t2).values(
            expires_at=db.utcnow().replace(year=2000)))
    k.mark()
    await open_link(k, t2)
    assert any("اعتبار این لینک" in t for t in k.texts())
    assert await active_chat_id() is None
    # garbage token
    k.mark()
    await open_link(k, "0" * 16)
    assert any("معتبر نیست" in t for t in k.texts())
    for p in (n, l, k):
        p.assert_clean()


@pytest.mark.asyncio
async def test_ttt_free_in_friend_room_and_leave_room(adapters):
    """Host already used the paid-game trial: still free in a friend room.
    «پایان اتاق بازی» closes the room for both, no reconnect/paid CTA."""
    from app import commerce
    n, l = nima(), lili()
    await n.register(adapters); await l.register(adapters)
    async with db.session_scope() as s:
        p = await commerce.profile(s, (await n.user()).id)
        p.game_trial_used = True
    n.mark()
    await n.press("gh:pick:ttt")
    await open_link(l, link_token(n.texts()))
    cid = await active_chat_id()
    g = await game_of(cid)
    assert g.kind == "ttt" and g.status == "playing"
    # a move works (user_a moves first)
    a_is_n = (await n.user()).id < (await l.user()).id
    first = n if a_is_n else l
    await first.press(f"g:{g.id}:{g.version}:4")
    assert (await game_of(cid)).data["board"][4] == "X"
    # coop invite from the room's games menu is not LOCKED either
    n.mark()
    await n.press_chat("chat_fun")
    assert "m:game:coop" in datas(n.last_kb())
    await n.press("g:%s:%d:stop" % (g.id, (await game_of(cid)).version))
    n.mark()
    await n.press("m:game:coop")
    assert not any("VIP" in t for t in n.texts())
    # leave the room
    n.mark(); l.mark()
    await n.press_chat("chat_end")
    await n.press(f"c:{cid}:confirm_chat_end")
    assert await active_chat_id() is None
    assert any("اتاق بازی" in t for t in l.texts())
    assert all("m:recon" not in str(k) for _, k in l.inbox())
    async with db.session_scope() as s:
        chat = await s.get(Chat, cid)
        pairs = (await s.execute(select(db.RecentPair))).scalars().all()
    assert chat.status == "ended" and not pairs
    n.assert_clean(); l.assert_clean()


@pytest.mark.asyncio
async def test_next_in_friend_room_closes_instead_of_requeue(adapters):
    n, l = nima(), lili()
    await n.register(adapters); await l.register(adapters)
    n.mark()
    await n.press("gh:pick:wyr")
    await open_link(l, link_token(n.texts()))
    cid = await active_chat_id()
    assert cid
    await l.press(f"c:{cid}:chat_next")  # stale/old button
    await l.press(f"c:{cid}:confirm_chat_next")
    assert await active_chat_id() is None
    async with db.session_scope() as s:
        q = (await s.execute(select(db.QueueEntry))).scalars().all()
    assert not q


@pytest.mark.asyncio
async def test_blocked_and_busy_guests(adapters):
    n, l = nima(), lili()
    k = Persona("telegram", 8403, "Kian", 30, "male")
    m = Persona("bale", 8404, "Mina", 28, "female")
    for p in (n, l, k, m):
        await p.register(adapters)
    # Lili blocked Nima → generic unavailable, no room
    async with db.session_scope() as s:
        s.add(db.Block(blocker_id=(await l.user()).id, blocked_id=(await n.user()).id))
    n.mark()
    await n.press("gh:pick:compat")
    token = link_token(n.texts())
    l.mark()
    await open_link(l, token)
    assert await active_chat_id() is None
    assert any("در دسترس نیست" in t for t in l.texts())
    # guest is in an anonymous chat → asked to finish it, can retry with a button
    cid = await pair(adapters, k, m)
    k.mark()
    await open_link(k, token)
    assert any("گفتگوی دیگه" in t for t in k.texts())
    assert f"gi:join:{token}" in datas(k.last_kb())
    await k.press_chat("chat_end")
    await k.press(f"c:{cid}:confirm_chat_end")
    await k.press(f"gi:join:{token}")
    async with db.session_scope() as s:
        chat = (await s.execute(select(Chat).where(Chat.status == "active"))).scalars().first()
    assert chat and chat.kind == "friend" and chat.id != cid
    for p in (n, l, k, m):
        p.assert_clean()


@pytest.mark.asyncio
async def test_host_busy_guest_told_and_host_notified(adapters):
    n, l = nima(), lili()
    k = Persona("telegram", 8403, "Kian", 30, "male")
    for p in (n, l, k):
        await p.register(adapters)
    n.mark()
    await n.press("gh:pick:icebreaker")
    token = link_token(n.texts())
    await pair(adapters, n, Persona("bale", 8405, "Sami", 27, "male"))
    n.mark(); k.mark()
    await open_link(k, token)
    assert any("دوستت الان در گفتگوی" in t for t in k.texts())
    assert any("گفتگو رو تموم کن" in t for t in n.texts())
    async with db.session_scope() as s:
        assert (await s.get(GameInvite, token)).status == "open"


@pytest.mark.asyncio
async def test_unregistered_friend_joins_right_after_signup(adapters):
    from test_all import register_via_bot
    n = nima()
    await n.register(adapters)
    n.mark()
    await n.press("gh:pick:compat")
    token = link_token(n.texts())
    newbie = Persona("bale", 8406, "Tara", 22, "female")
    await open_link(newbie, token)
    assert any("دعوت کرده" in t for t in newbie.texts())
    assert await active_chat_id() is None
    await register_via_bot(adapters, "bale", "8406", "Tara", 22, "female")
    cid = await active_chat_id()
    assert cid
    async with db.session_scope() as s:
        assert (await s.get(Chat, cid)).kind == "friend"
    assert (await game_of(cid)).kind == "compat"
    newbie.assert_clean(); n.assert_clean()


@pytest.mark.asyncio
async def test_friends_list_invite_accept_and_decline(adapters):
    n, l = nima(), lili()
    k = Persona("telegram", 8403, "Kian", 30, "male")
    for p in (n, l, k):
        await p.register(adapters)
    nid, lid = (await n.user()).id, (await l.user()).id
    # empty friends list → helpful hint + link option
    n.mark()
    await n.press("gh:fr:compat:0")
    assert "gh:pick:compat" in datas(n.last_kb())
    async with db.session_scope() as s:
        s.add(db.Friend(user_id=nid, friend_id=lid))
    n.mark()
    await n.press("gh:fr:compat:0")
    assert f"gh:send:compat:{lid}" in datas(n.last_kb())
    l.mark(); n.mark()
    await n.press(f"gh:send:compat:{lid}")
    assert any("فرستاده شد" in t for t in n.texts())
    acc = [d for d in datas(l.last_kb()) if d.startswith("gi:join:")]
    assert acc and any(d.startswith("gi:no:") for d in datas(l.last_kb()))
    # duplicate send is not spammed
    l.mark()
    await n.press(f"gh:send:compat:{lid}")
    assert not l.texts()
    # an outsider can't use a friend-addressed invite
    k.mark()
    await k.press(acc[0])
    assert await active_chat_id() is None
    # decline → host gets a neutral notice
    tok = acc[0].split(":")[2]
    n.mark()
    await l.press(f"gi:no:{tok}")
    assert any("نمی‌تونه" in t for t in n.texts())
    await l.press(acc[0])  # accepting after declining is refused
    assert await active_chat_id() is None
    # fresh invite → accept → room + game
    l.mark()
    await n.press(f"gh:send:ttt:{lid}")
    acc2 = [d for d in datas(l.last_kb()) if d.startswith("gi:join:")][0]
    await l.press(acc2)
    cid = await active_chat_id()
    assert cid and (await game_of(cid)).kind == "ttt"
    for p in (n, l, k):
        p.assert_clean()


@pytest.mark.asyncio
async def test_compat_in_anonymous_chat_needs_consent_and_costs_one_coin(adapters):
    s_, o = Persona("telegram", 8407, "Sara", 24, "female"), Persona("bale", 8408, "Omid", 26, "male")
    cid = await pair(adapters, s_, o)
    before = await s_.coins()
    s_.mark(); o.mark()
    await s_.press_chat("chat_compat")
    g = await game_of(cid)
    assert g.kind == "compat" and g.status == "invited"
    assert any("تست تفاهم" in t for t in o.texts())
    await o.press(f"g:{g.id}:{g.version}:accept")
    g = await game_of(cid)
    assert g.status == "playing"
    # double tap on the same question is ignored quietly
    await s_.press(f"g:{g.id}:{g.version}:q0_1")
    s_.mark()
    await s_.press(f"g:{g.id}:{g.version}:q0_1")
    assert not any("دیگر قابل اجرا" in t for t in s_.texts()), s_.texts()
    g = await game_of(cid)
    assert g.data["ans"][str((await s_.user()).id)] == [1]
    # the partner answering with an "old" version still works (simultaneous)
    await o.press(f"g:{g.id}:0:q0_1")
    g = await game_of(cid)
    assert g.data["ans"][str((await o.user()).id)] == [1]
    await answer_all_from(s_, g.id, 1, [1, 1, 1, 1])
    await answer_all_from(o, g.id, 1, [0, 0, 0, 0])
    g = await game_of(cid)
    assert g.status == "won"
    assert any("۲۰٪" in t for t in all_texts(s_) if "تفاهم دارید" in t)
    # the anonymous chat is still active afterwards, and the profile trial untouched
    assert await active_chat_id() == cid
    from app import commerce
    async with db.session_scope() as s:
        assert not (await commerce.profile(s, (await s_.user()).id)).game_trial_used
    assert await s_.coins() == before - 1
    s_.assert_clean(); o.assert_clean()


async def answer_all_from(p: Persona, gid: str, start: int, picks) -> None:
    for i, opt in enumerate(picks):
        async with db.session_scope() as s:
            g = await s.get(SocialGame, gid)
        await p.press(f"g:{gid}:{g.version}:q{start + i}_{opt}")


@pytest.mark.asyncio
async def test_my_invites_and_cancel(adapters):
    n, l = nima(), lili()
    await n.register(adapters); await l.register(adapters)
    n.mark()
    await n.press("gh:pick:coop")
    token = link_token(n.texts())
    n.mark()
    await n.press("gh:mine")
    assert f"gh:cancel:{token}" in datas(n.last_kb())
    await n.press(f"gh:cancel:{token}")
    l.mark()
    await open_link(l, token)
    assert await active_chat_id() is None
    assert any("قبلاً استفاده شده" in t for t in l.texts())


@pytest.mark.asyncio
async def test_friends_menu_has_two_column_names_and_confirmed_one_sided_delete(adapters):
    n, l = nima(), lili()
    await n.register(adapters); await l.register(adapters)
    a, b = await n.user(), await l.user()
    async with db.session_scope() as s:
        s.add_all([db.Friend(user_id=a.id, friend_id=b.id),
                   db.Friend(user_id=b.id, friend_id=a.id)])
    n.mark()
    await n.press("friends_list")
    assert f"frview_{b.id}" in datas(n.last_kb())
    assert f"frdel_{b.id}" not in datas(n.last_kb())
    await n.press(f"frview_{b.id}")
    assert {f"frdm_{b.id}", f"frgames_{b.id}", f"frdel_{b.id}"} <= datas(n.last_kb())
    await n.press(f"frdel_{b.id}")
    async with db.session_scope() as s:
        assert (await s.execute(select(db.Friend).where(db.Friend.user_id == a.id))).scalar_one()
    await n.press(f"frdelok_{b.id}")
    async with db.session_scope() as s:
        assert (await s.execute(select(db.Friend).where(db.Friend.user_id == a.id))).scalar_one_or_none() is None
        assert (await s.execute(select(db.Friend).where(db.Friend.user_id == b.id))).scalar_one()


@pytest.mark.asyncio
async def test_random_question_directly_sends_a_fresh_question_to_both(adapters):
    n, l = nima(), lili()
    await pair(adapters, n, l)
    n.mark(); l.mark()
    await n.press("m:question")
    first_n, first_l = n.texts()[-1], l.texts()[-1]
    assert "❓" in first_n and first_n == first_l
    n.mark(); l.mark()
    await n.press("m:question")
    assert n.texts()[-1] == l.texts()[-1] and n.texts()[-1] != first_n


@pytest.mark.asyncio
async def test_gift_popup_shows_counts_and_honours_recipient_privacy(adapters):
    n, l = nima(), lili()
    cid = await pair(adapters, n, l)
    host, recipient = await n.user(), await l.user()
    async with db.session_scope() as s:
        s.add(db.ShopQuote(id="delivered-gift", payer_id=host.id, recipient_id=recipient.id,
                           sku="rose", coins=5, status="delivered", detail={},
                           expires_at=db.utcnow() + timedelta(minutes=1)))
        s.add(db.Payment(platform="telegram", user_id=host.id, coins=100, amount=5,
                         currency="XTR", status="succeeded", telegram_payment_charge_id="gift-charge"))
        s.add(db.CoinTransaction(user_id=recipient.id, amount=100, balance_after=130,
                                 type="gift_received", reference_id="gift-charge"))
    await n.press(f"gc:{cid}")
    text = adapters[0].toasts[-1][1]
    assert "🌹" in text and "100" in text
    from app import commerce
    async with db.session_scope() as s:
        (await commerce.profile(s, recipient.id)).show_coin_gifts = False
    await n.press(f"gc:{cid}")
    text = adapters[0].toasts[-1][1]
    assert "🌹" in text and "100" not in text


@pytest.mark.asyncio
async def test_pause_requests_blocks_game_but_not_direct_question(adapters):
    from app import social_games, commerce
    n, l = nima(), lili()
    cid = await pair(adapters, n, l)
    host, guest = await n.user(), await l.user()
    await l.press(f"c:{cid}:chat_toggle_requests")
    with pytest.raises(commerce.ShopError, match="REQUESTS_PAUSED"):
        await social_games.invite(host.id, "ttt")
    l.mark()
    await n.press("m:question")
    assert any("❓" in text for text in l.texts())
    await l.press(f"c:{cid}:chat_toggle_requests")
    gid = await social_games.invite(host.id, "ttt")
    assert gid
    await l.press(f"c:{cid}:chat_toggle_requests")
    with pytest.raises(commerce.ShopError, match="REQUESTS_PAUSED"):
        await social_games.act(guest.id, gid, 0, "accept")
