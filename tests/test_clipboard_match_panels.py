"""Bale/Telegram native clipboard contracts and protected connected cards."""
import json

import httpx
import pytest
from sqlalchemy import select

from test_all import clean_db, adapters, mk_user  # noqa: F401
from test_overhaul_games_friends import pair
from app import bot, db, game_hub, panels, service, xpay
from app.config import RUNTIME
from app.i18n import tr
from app.platform import BaleAdapter, TelegramAdapter


def copy_buttons(rows):
    return [button for row in rows for button in row if "copy_text" in button]


@pytest.mark.parametrize("platform", ["telegram", "bale"])
async def test_native_copy_button_survives_real_adapter_json_serialization(platform, monkeypatch):
    u = await mk_user(platform=platform)
    adp = TelegramAdapter("1:local-test", "test") if platform == "telegram" else BaleAdapter("2:local-test")
    posted = []
    def capture(req):
        posted.append(json.loads(req.content))
        return httpx.Response(200, json={"ok": True, "result": {"message_id": 99}})
    adp._client = httpx.AsyncClient(transport=httpx.MockTransport(capture))
    async def unthrottled(*args, **kwargs):
        return True
    monkeypatch.setattr(adp, "_throttle", unthrottled)
    link = "https://ble.ir/local_example?start=a123"
    rows = bot.copy_link_row(u, link)
    try:
        await adp.send_message(100, link, keyboard=rows)
        await adp.edit_reply_markup(100, 99, rows)
        await adp.send_media(100, "photo", "test-photo", caption=link, keyboard=rows)
    finally:
        await adp.close()
    assert len(posted) == 3
    for payload in posted:
        button = payload["reply_markup"]["inline_keyboard"][0][0]
        assert button["copy_text"] == {"text": link}
        assert not {"callback_data", "url", "web_app"} & button.keys()


@pytest.mark.parametrize("platform", ["telegram", "bale"])
async def test_anon_and_referral_offer_native_copy_for_both_exact_links(adapters, platform):
    u = await mk_user(platform=platform)
    adp = adapters[0 if platform == "telegram" else 1]
    await bot.show_anon_links(u)
    text, rows = adp.sent[-1][1:3]
    buttons = copy_buttons(rows)
    assert len(buttons) == 2
    assert [b["text"] for b in buttons] == [tr(u.language, "btn_copy_link_telegram"), tr(u.language, "btn_copy_link_bale")]
    for b in buttons:
        assert b["copy_text"]["text"] in text
        assert "callback_data" not in b
    assert buttons[0]["copy_text"]["text"].startswith("https://t.me/")
    assert buttons[1]["copy_text"]["text"].startswith("https://ble.ir/")
    await bot.show_referral(u)
    buttons = copy_buttons(adp.sent[-1][2])
    assert len(buttons) == 2
    assert all("?start=ref_" in b["copy_text"]["text"] for b in buttons)
    assert not RUNTIME.get("copy_links")  # no expiring callback-token dependency


@pytest.mark.parametrize("platform", ["telegram", "bale"])
async def test_friend_game_and_payment_links_use_same_native_clipboard(adapters, monkeypatch, platform):
    u = await mk_user(platform=platform)
    adp = adapters[0 if platform == "telegram" else 1]
    await bot.friend_link_flow(u)
    friend_button = copy_buttons(adp.sent[-1][2])[0]
    assert friend_button["copy_text"]["text"] in adp.sent[-1][1]
    await game_hub.handle(u, "gh:pick:ttt")
    game_button = copy_buttons(adp.sent[-1][2])[0]
    assert game_button["copy_text"]["text"] in adp.sent[-1][1]
    assert game_button["copy_text"]["text"] != friend_button["copy_text"]["text"]
    async def payment_link(*args, **kwargs):
        return "local-payment-token", 100, 40000
    monkeypatch.setattr(xpay, "create_link", payment_link)
    await bot.send_xpay_link(u, coins=100)
    button = copy_buttons(adp.sent[-1][2])[0]
    open_url = next(b["url"] for row in adp.sent[-1][2] for b in row if "url" in b)
    assert button["copy_text"]["text"] == open_url
    assert button["copy_text"]["text"].endswith("xplocal-payment-token")


@pytest.mark.parametrize("length", [1, 256])
async def test_native_copy_limit_never_truncates(length):
    u = await mk_user(platform="bale")
    text = "x" * length
    assert bot.copy_link_row(u, text)[0][0]["copy_text"]["text"] == text


@pytest.mark.parametrize("value", ["", "x" * 257, None])
async def test_out_of_contract_copy_text_omits_button_instead_of_corrupting_url(value):
    u = await mk_user(platform="bale")
    assert bot.copy_link_row(u, value) == []


@pytest.mark.parametrize("photo", [False, True])
async def test_connected_card_preserved_across_menus_like_and_balance_refresh(adapters, photo):
    a, b, cid = await pair(coins_a=23, coins_b=18)
    tg, _ = adapters
    if photo:
        b.photo_file_id = "partner-photo"
    assert await bot.send_match_card(a, b, cid, "💬✅ وصل شدی!")
    card = panels.get_match(a.platform, a.platform_user_id)
    assert card and card[1:] == ("match", cid)
    mid = card[0]
    tg.edits.clear()
    await bot.start_gift(a)
    await bot.chat_safety_flow(a)
    await bot.chat_tools_flow(a)
    await bot.chat_partner_flow(a)
    await bot.friend_link_flow(a)
    await panels.drain()
    assert not any(e[1] == mid for e in tg.edits)
    assert panels.get_match(a.platform, a.platform_user_id) == card
    # A like redraws the complete match panel rather than a like-only row.
    await bot.toggle_like_flow(a, cid, mid, "like-protected", on_match_card=True)
    edits = [e for e in tg.edits if e[1] == mid]
    assert edits and len(edits[-1][2]) == 4
    assert any(button["callback_data"] == f"c:{cid}:chat_fun" for row in edits[-1][2] for button in row)
    # Both markup systems can coexist without registering the balance as a menu.
    from test_chat_personas import Persona
    await Persona(b.platform, int(b.platform_user_id), b.display_name).say("hello friend")
    assert panels.get_match(a.platform, a.platform_user_id) == card
    assert not any(e[1] == mid and not e[2] for e in tg.edits)
    assert await bot.reply_keyboard(a, "chat")


async def test_home_and_transient_menu_retirement_do_not_remove_active_match_card(adapters):
    a, b, cid = await pair()
    tg, _ = adapters
    await bot.send_match_card(a, b, cid, "connected")
    mid = panels.get_match(a.platform, a.platform_user_id)[0]
    await panels.send(tg, a.platform, a.platform_user_id, "one", [[{"text": "one", "callback_data": "one"}]])
    transient = panels.get(a.platform, a.platform_user_id)[0]
    await panels.send(tg, a.platform, a.platform_user_id, "home", {"keyboard": [["home"]], "retire": True})
    await panels.drain()
    assert any(e[1] == transient and e[2] is None for e in tg.edits)
    assert not any(e[1] == mid for e in tg.edits)


async def test_end_retires_correct_match_and_transient_card_but_not_new_chat(adapters):
    a, b, cid = await pair()
    tg, _ = adapters
    await bot.send_match_card(a, b, cid, "connected")
    mid = panels.get_match(a.platform, a.platform_user_id)[0]
    await bot.chat_safety_flow(a)
    menu_mid = panels.get(a.platform, a.platform_user_id)[0]
    async with db.session_scope() as s:
        await service.end_chat(s, await s.get(db.Chat, cid), "left")
    await bot.retire_controls(a, cid)
    assert all(any(e[1] == m and e[2] == bot.search_cta(a.language) for e in tg.edits) for m in (mid, menu_mid))
    assert panels.get_match(a.platform, a.platform_user_id) is None
    # Delayed retirement for an old chat must not affect a newer match.
    res = await panels.send(tg, a.platform, a.platform_user_id, "new", [[{"text": "new", "callback_data": "chat_end"}]], kind="match", chat_id=cid + 100)
    tg.edits.clear()
    await panels.retire_chat(a.platform, a.platform_user_id, cid, bot.search_cta(a.language))
    assert not tg.edits
    assert panels.get_match(a.platform, a.platform_user_id)[0] == res["message_id"]
