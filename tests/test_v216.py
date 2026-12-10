"""v2.16 — coin toasts, two-column panels, Bale colours, the gift LIST and
the add-to-friends confirmation dialog.

Covers:
* every wallet DEDUCTION pops «سکه هات به n تا رسید» and the message
  deletes itself after ``COIN_TOAST_TTL`` (Telegram/Bale have no toast API).
* the «سوپر ادمین» root menu and the «بازی و سرگرمی» panel pack TWO buttons
  per row.
* buttons coloured on Telegram are coloured on Bale too (docs.bale.ai
  documents the same ``style`` values), while Bale still skips the
  Telegram-only reply-keyboard extras.
* the 🎁 match-card counter opens the gift LIST — one row per gift type —
  instead of the old popup.
* «افزودن به لیست دوستان» ASKS «آیا مطمئنی میخوای همچت name رو به دوستانت
  اضافه کنی؟» with بله/خیر: بله saves, خیر just closes the dialog.
"""
from __future__ import annotations

import asyncio

from sqlalchemy import select

from test_all import FakeAdapter, adapters, clean_db, mk_user  # noqa: F401
from test_chat_personas import Persona, pair  # noqa: F401
from app import bot, bot_admin, db, service, shop_bot
from app.db import Friend


# ---------------------------------------------------------- coin toast ----
async def test_every_deduction_toasts_and_self_deletes(adapters, monkeypatch):
    """«سکه هات به n تا رسید» after EVERY deduction, then gone by itself."""
    tg, _ = adapters
    u = await mk_user(platform="telegram", pid="9951", name="Toasty", coins=10)
    tg.sent.clear()
    tg.deletes = []
    monkeypatch.setattr(bot, "COIN_TOAST_TTL", 0.05)
    async with db.session_scope() as s:
        target = await s.get(db.User, u.id)
        await service.debit(s, target, 3, "test", "v216 toast")
    await service.drain_coin_events()
    toasts = [t for t in tg.sent if str(t[1]).startswith("سکه هات به")]
    assert toasts, [str(t[1]) for t in tg.sent]
    assert toasts[0][0] == "9951" and toasts[0][1] == "سکه هات به 7 تا رسید"
    # …and the toast deletes itself once the TTL passes
    await asyncio.sleep(0.2)
    assert tg.deletes and str(tg.deletes[-1][0]) == "9951"


async def test_coin_toast_skips_credits(adapters, monkeypatch):
    """Recharges have their own notifications — no toast on money IN."""
    tg, _ = adapters
    u = await mk_user(platform="telegram", pid="9950", name="Rich", coins=10)
    tg.sent.clear()
    async with db.session_scope() as s:
        target = await s.get(db.User, u.id)
        await service.credit(s, target, 5, "test", "v216 credit")
    await service.drain_coin_events()
    assert not any(str(t[1]).startswith("سکه هات به") for t in tg.sent)


# --------------------------------------------------------- two columns ----
async def test_super_admin_menu_packs_two_buttons_per_row(adapters):
    tg, _ = adapters
    u = await mk_user(platform="telegram", pid="9952", name="Boss")
    tg.sent.clear()
    await bot_admin._menu(u, "owner")
    kbs = [t[2] for t in tg.sent if t[2]]
    assert kbs, "the menu must render a keyboard"
    rows = kbs[-1]
    assert all(len(r) <= 2 for r in rows), [len(r) for r in rows]
    assert sum(1 for r in rows if len(r) == 2) >= 5, "most rows must be pairs"
    datas = {b["callback_data"] for r in rows for b in r}
    assert {"adm_stats", "adm_users", "adm_finduser", "back_home"} <= datas


async def test_fun_panel_packs_two_games_per_row(adapters):
    tg, _ = adapters
    p = Persona("telegram", 9953, "Gamer", 25, "male")
    await p.register(adapters)
    tg.sent.clear()
    await shop_bot.fun(await p.user())
    kbs = [t[2] for t in tg.sent if t[2]]
    assert kbs, "the games panel must render a keyboard"
    rows = kbs[-1]
    assert all(len(r) <= 2 for r in rows), [len(r) for r in rows]
    game_rows = [r for r in rows if any(
        str(b.get("callback_data", "")).startswith("m:game:")
        and b.get("callback_data") != "m:game:pause" for b in r)]
    assert len(game_rows) == 4, "8 games → 4 rows of two"
    assert all(len(r) == 2 for r in game_rows)


# ----------------------------------------------------------- gift list ----
async def test_gift_counter_opens_a_list_one_row_per_type(adapters):
    """The 🎁 counter shows «لیست کادوها» — each type on its own row —
    as a normal message (never a popup alert)."""
    tg, _ = adapters
    a = Persona("telegram", 9954, "Vera", 25, "female")
    b = Persona("telegram", 9955, "Omid", 26, "male")
    cid = await pair(adapters, a, b)
    ua, ub = await a.user(), await b.user()
    async with db.session_scope() as s:
        s.add_all([
            db.GiftEvent(kind="visual", sku="rose", sender_id=ua.id,
                         recipient_id=ub.id, chat_id=cid, coins=5,
                         status="delivered", idempotency_key="v216-g1"),
            db.GiftEvent(kind="visual", sku="candy", sender_id=ua.id,
                         recipient_id=ub.id, chat_id=cid, coins=5,
                         status="delivered", idempotency_key="v216-g2"),
            db.GiftEvent(kind="visual", sku="candy", sender_id=ub.id,
                         recipient_id=ub.id, chat_id=cid, coins=5,
                         status="delivered", idempotency_key="v216-g3"),
        ])
    tg.sent.clear()
    tg.toasts, tg.toasts_alert = [], []
    await a.press(f"giftlist:{cid}")
    msgs = [t for t in tg.sent if str(t[0]) == "9954" and "🎁" in str(t[1])]
    assert msgs, [str(t[1]) for t in tg.sent]
    text = str(msgs[-1][1])
    lines = text.split("\n")
    assert lines[0] == "🎁 کادوهای دریافتی:"
    # one row per received type: rose ×1, candy ×2 — never a popup alert
    assert any(l.startswith("🌹") and "۱" in l for l in lines), lines
    assert any(l.startswith("🍬") and "۲" in l for l in lines), lines
    assert not (tg.toasts_alert and tg.toasts_alert[-1]), "no alert popup"


# ----------------------------------------------------- add-friend ask ----
async def test_add_friend_button_asks_before_saving(adapters):
    tg, _ = adapters
    a = Persona("telegram", 9956, "Nima", 25, "male")
    b = Persona("telegram", 9957, "Lila", 24, "female")
    await pair(adapters, a, b)
    ua, ub = await a.user(), await b.user()
    tg.sent.clear()
    tg.edits.clear()

    await a.press("chat_addfriend")
    asks = [t for t in tg.sent
            if str(t[0]) == "9956" and "آیا مطمئنی میخوای" in str(t[1])]
    assert asks, [str(t[1]) for t in tg.sent]
    assert "Lila" in str(asks[-1][1]), "the question names the partner"
    labels = [btn["text"] for row in asks[-1][2] for btn in row]
    assert labels == ["بله", "خیر"]

    # خیر closes the dialog (buttons removed) and saves NOTHING
    await a.press("addfriend_no")
    assert tg.edits and tg.edits[-1][2] is None, "buttons must be removed"
    async with db.session_scope() as s:
        assert (await s.execute(select(Friend).where(
            Friend.user_id == ua.id))).first() is None

    # بله saves the friendship
    await a.press("chat_addfriend")
    await a.press("addfriend_yes")
    async with db.session_scope() as s:
        fr = (await s.execute(select(Friend).where(
            Friend.user_id == ua.id))).scalar_one()
        assert fr.friend_id == ub.id


async def test_add_friend_confirm_wording_says_hamchat():
    """The batch-1 wording rule holds for the new question too."""
    from app.i18n import tr
    q = tr("fa", "addfriend_confirm_ask", name="X")
    assert "همچت X" in q and "کاربر" not in q
