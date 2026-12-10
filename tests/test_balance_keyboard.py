"""Reply-keyboard balances and preflight affordability for game requests."""
import pytest
from sqlalchemy import func, select

from test_all import adapters, clean_db, mk_user  # noqa: F401
from test_chat_personas import Persona, pair as persona_pair
from test_overhaul_games_friends import pair
from app import bot, commerce, db, keyboards, service, shop_bot, social_games
from app.i18n import LANG_NAMES, tr
from app.platform import BaleAdapter, TelegramAdapter


@pytest.mark.parametrize("mine,partner", [(0, 9), (9, 10), (10, 32), (32, 0)])
@pytest.mark.parametrize("friend", [False, True])
def test_balances_share_first_row_and_only_low_balance_is_red(mine, partner, friend):
    keyboard = keyboards.chat_keyboard("fa", friend=friend, admin=True,
                                       own_balance=mine, partner_balance=partner)
    for cls in (TelegramAdapter, BaleAdapter):
        # Markup construction needs no network or adapter instance.
        adapter = object.__new__(cls)
        row = adapter._markup(keyboard)["keyboard"][0]
        assert len(row) == 2
        assert [b["text"] for b in row] == [tr("fa", "btn_balance_self", n=mine),
                                            tr("fa", "btn_balance_partner", n=partner)]
        for button, value in zip(row, (mine, partner)):
            assert (button.get("style") == "danger") == (value < 10)


def test_balance_labels_are_recognised_even_after_language_or_balance_changes():
    for lang in LANG_NAMES:
        for key in ("btn_balance_self", "btn_balance_partner"):
            for value in (0, 9, 10, 32, 999999):
                assert keyboards.action_for(tr(lang, key, n=value)) == "chat_balance"
    assert keyboards.action_for("🪙 موجودی من: abc") is None
    assert keyboards.action_for("سلام، موجودی من: ۳۲") is None


async def test_ordinary_response_refreshes_both_committed_balances_without_extra_message(adapters):
    tg, _ = adapters
    a, b, _ = await pair(coins_a=32, coins_b=18)
    async with db.session_scope() as s:
        await service.debit(s, await s.get(db.User, a.id), 23, "test", "deduction")
        await service.credit(s, await s.get(db.User, b.id), 10, "test", "credit")
    await service.drain_coin_events()
    tg.sent.clear()
    # a and b are stale detached snapshots; the keyboard must read fresh data.
    await bot.send(a, "chat_controls_hint")
    assert len(tg.sent) == 1
    row = tg.sent[0][2]["keyboard"][0]
    assert row[0] == {"text": tr("fa", "btn_balance_self", n=9), "style": "danger"}
    assert row[1] == {"text": tr("fa", "btn_balance_partner", n=28), "style": None}
    opposite = await bot.reply_keyboard(b, "chat")
    assert opposite["keyboard"][0][0]["text"] == tr("fa", "btn_balance_self", n=28)
    assert opposite["keyboard"][0][1]["style"] == "danger"


async def test_balance_tap_is_not_relayed_or_charged_and_stale_tap_is_safe(adapters):
    a = Persona("telegram", 9971, "Ava", 25, "female")
    b = Persona("bale", 9972, "Arash", 26, "male")
    await persona_pair(adapters, a, b)
    a.mark(); b.mark()
    before = await a.coins()
    await a.say(tr("en", "btn_balance_partner", n=999))
    assert await a.coins() == before
    assert not b.inbox()
    assert a.last_reply_kb()["mode"] == "chat"
    assert "999" not in a.texts()
    a.assert_clean(); b.assert_clean()
    await a.end_chat()
    a.mark(); b.mark()
    await a.say(tr("fa", "btn_balance_self", n=32))
    assert a.last_reply_kb()["mode"] == "home"
    assert not b.inbox()


@pytest.mark.parametrize("kind", ["ttt", "compat"])
async def test_unfunded_request_never_creates_or_publishes_invitation(adapters, kind):
    tg, _ = adapters
    a, b, _ = await pair(coins_a=0, coins_b=100)
    tg.sent.clear()
    await shop_bot.handle(a, f"m:game:{kind}")
    assert tg.sent  # requester receives the existing insufficient-funds error
    assert all(str(msg[0]) == a.platform_user_id for msg in tg.sent)
    async with db.session_scope() as s:
        assert await s.scalar(select(func.count()).select_from(db.SocialGame)) == 0
        assert await s.scalar(select(func.count()).select_from(db.CoinTransaction)
                              .where(db.CoinTransaction.type == "game_entry")) == 0


@pytest.mark.parametrize("kind", ["ttt", "compat"])
async def test_one_coin_host_can_invite_zero_coin_guest_but_accept_rechecks(kind):
    a, b, _ = await pair(coins_a=1, coins_b=0)
    gid = await social_games.invite(a.id, kind)
    async with db.session_scope() as s:
        host = await s.get(db.User, a.id)
        assert host.coin_balance == 1  # check only: no premature charge
        await service.debit(s, host, 1, "test", "spent before acceptance")
    with pytest.raises(commerce.ShopError, match="BALANCE"):
        await social_games.act(b.id, gid, 0, "accept")
    async with db.session_scope() as s:
        assert (await s.get(db.SocialGame, gid)).status == "invited"


@pytest.mark.parametrize("room,kind", [("friend", "ttt"), ("friend", "compat"),
                                       ("anon", "truthdare"), ("anon", "guess")])
async def test_free_games_still_allow_zero_balance(room, kind):
    a, b, _ = await pair(kind=room, coins_a=0, coins_b=0)
    gid = await social_games.invite(a.id, kind)
    await social_games.act(b.id, gid, 0, "accept")
    async with db.session_scope() as s:
        assert (await s.get(db.SocialGame, gid)).status == "playing"
        assert (await s.get(db.User, a.id)).coin_balance == 0


@pytest.mark.parametrize("kind", ["ttt", "compat"])
async def test_exact_fee_is_enough_and_guest_needs_no_coins(kind):
    a, b, _ = await pair(coins_a=1, coins_b=0)
    gid = await social_games.invite(a.id, kind)
    await social_games.act(b.id, gid, 0, "accept")
    async with db.session_scope() as s:
        assert (await s.get(db.SocialGame, gid)).status == "playing"
        assert (await s.get(db.User, a.id)).coin_balance == 0
        assert (await s.get(db.User, b.id)).coin_balance == 0
