"""Realistic load/persona simulation for HamChat.

* Fake Bot API on :9100 for BOTH platforms with network latency and
  Telegram-style flood control (per-chat token bucket + global cap → 429 with
  retry_after, and a penalty window during which the chat keeps getting 429).
* Telegram updates arrive by webhook POST (as in production), Bale updates by
  long polling getUpdates (as in production).
* Personas chat in parallel; every relayed text is timed end-to-end:
  user sends → partner's chat receives the bot's sendMessage.
"""
import argparse
import asyncio
import hashlib
import json
import math
import os
import random
import re
import statistics
import sys
import time
from collections import Counter, defaultdict, deque

import httpx
import uvicorn
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

ap = argparse.ArgumentParser()
ap.add_argument("--app", default="http://127.0.0.1:8100")
ap.add_argument("--db", required=True)
ap.add_argument("--pairs", type=int, default=15)
ap.add_argument("--rounds", type=int, default=2)
ap.add_argument("--msgs", type=int, default=12)
ap.add_argument("--limits", default="on")
ap.add_argument("--label", default="run")
ap.add_argument("--seed", type=int, default=7)
ap.add_argument("--json", default="")
ap.add_argument("--extra", default="", help="v211: also tap reply-keyboard labels")
ap.add_argument("--mode", default="load", choices=["load", "personas"],
                help="load: uniform chatters (latency); personas: varied behaviours (bug hunt)")
ap.add_argument("--newcomers", type=int, default=4, help="personas: unregistered users doing /start")
ap.add_argument("--repo", default=os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))
args = ap.parse_args()
random.seed(args.seed)

WEBHOOK_SECRET = "sim-webhook-secret-0123456789"
PATH_SECRET = hashlib.sha256(("path:" + WEBHOOK_SECRET).encode()).hexdigest()[:22]
T0 = time.monotonic()
now = lambda: time.monotonic() - T0  # noqa: E731

# ------------------------------------------------------------- fake API --
LAT = {"tg": (0.04, 0.12), "bale": (0.15, 0.40)}          # one API round trip
CHAT_CAP = {"tg": 5, "bale": 3}                           # burst per chat
CHAT_RATE = {"tg": 1.0, "bale": 1.0}                      # sustained msgs/s per chat
GLOBAL_CAP = {"tg": 30, "bale": 20}                       # msgs/s per bot
PENALTY = {"tg": (2, 6), "bale": (3, 8)}                  # retry_after on per-chat flood
LIMITED = re.compile(r"^(send|edit|delete|forward|copy)")

deliveries = []            # (t, plat, chat, method, text, markup)
calls = Counter()
r429 = Counter()
msg_ids = Counter()
buckets = {}               # (plat, chat) -> [tokens, last, penalty_until]
blocked = set()            # (plat, chat) that blocked the bot -> 403 on send
gwin = defaultdict(deque)
bale_q: asyncio.Queue = None
inbox = defaultdict(list)  # (plat, chat) -> [(t, text, markup)]
inbox_ev = defaultdict(asyncio.Event)


def plat_of(token: str) -> str:
    return "tg" if token.endswith("SIMTG") else "bale"


def flood(plat, chat):
    if args.limits != "on":
        return None
    t = time.monotonic()
    w = gwin[plat]
    while w and t - w[0] > 1.0:
        w.popleft()
    if len(w) >= GLOBAL_CAP[plat]:
        return 1
    b = buckets.setdefault((plat, chat), [CHAT_CAP[plat], t, 0.0])
    if t < b[2]:
        return max(1, math.ceil(b[2] - t))
    b[0] = min(CHAT_CAP[plat], b[0] + (t - b[1]) * CHAT_RATE[plat])
    b[1] = t
    if b[0] < 1:
        ra = random.randint(*PENALTY[plat])
        b[2] = t + ra
        return ra
    b[0] -= 1
    w.append(t)
    return None


async def api(request: Request):
    token, method = request.path_params["token"], request.path_params["method"]
    plat = plat_of(token)
    ctype = request.headers.get("content-type", "")
    if "json" in ctype:
        body = await request.json()
    else:
        form = await request.form()
        body = {k: v for k, v in form.items() if isinstance(v, str)}
        if "reply_markup" in body:
            try:
                body["reply_markup"] = json.loads(body["reply_markup"])
            except Exception:
                pass
    calls[f"{plat}.{method}"] += 1
    if method == "getUpdates":
        await asyncio.sleep(random.uniform(*LAT[plat]) / 2)
        items = []
        try:
            items.append(await asyncio.wait_for(bale_q.get(), timeout=min(float(body.get("timeout", 25)), 25)))
        except asyncio.TimeoutError:
            pass
        while not bale_q.empty() and len(items) < int(body.get("limit", 50)):
            items.append(bale_q.get_nowait())
        await asyncio.sleep(random.uniform(*LAT[plat]) / 2)
        return JSONResponse({"ok": True, "result": items})
    await asyncio.sleep(random.uniform(*LAT[plat]))
    chat = str(body.get("chat_id", ""))
    if method == "answerCallbackQuery":
        presser = str(body.get("callback_query_id", "")).split("_")[0][2:]
        if presser:
            inbox[(plat, presser)].append((now(), body.get("text") or "", None, "answer"))
            inbox_ev[(plat, presser)].set()
        return JSONResponse({"ok": True, "result": True})
    if (plat, chat) in blocked and (method.startswith("send") or method in ("copyMessage", "forwardMessage")):
        return JSONResponse({"ok": False, "error_code": 403,
                             "description": "Forbidden: bot was blocked by the user"}, status_code=403)
    if LIMITED.match(method) and chat:
        ra = flood(plat, chat)
        if ra:
            r429[f"{plat}.{method}"] += 1
            return JSONResponse({"ok": False, "error_code": 429,
                                 "description": f"Too Many Requests: retry after {ra}",
                                 "parameters": {"retry_after": ra}}, status_code=429)
    if method == "getMe":
        return JSONResponse({"ok": True, "result": {"id": 1, "is_bot": True, "username": f"sim{plat}bot"}})
    if method == "getFile":
        return JSONResponse({"ok": True, "result": {"file_id": body.get("file_id"), "file_path": "x.jpg", "file_size": 2000}})
    if method == "getWebhookInfo":
        return JSONResponse({"ok": True, "result": {"url": ""}})
    if method.startswith("send") or method in ("forwardMessage", "copyMessage"):
        msg_ids[plat] += 1
        markup = body.get("reply_markup")
        text = body.get("text") or body.get("caption") or ""
        deliveries.append((now(), plat, chat, method, text, markup))
        inbox[(plat, chat)].append((now(), text, markup, method))
        inbox_ev[(plat, chat)].set()
        res = {"message_id": msg_ids[plat], "chat": {"id": chat}, "date": int(time.time())}
        if method == "sendPhoto":
            res["photo"] = [{"file_id": f"ph{msg_ids[plat]}", "file_size": 2000}]
        return JSONResponse({"ok": True, "result": res})
    if method.startswith("edit"):
        deliveries.append((now(), plat, chat, method, body.get("text") or "", body.get("reply_markup")))
        if method != "editMessageReplyMarkup" or body.get("reply_markup"):
            inbox[(plat, chat)].append((now(), body.get("text") or "", body.get("reply_markup"), method))
            inbox_ev[(plat, chat)].set()
        return JSONResponse({"ok": True, "result": True})
    return JSONResponse({"ok": True, "result": True})


async def files(request: Request):
    return Response(b"\xff\xd8" + b"0" * 2000, media_type="image/jpeg")


fake = Starlette(routes=[Route("/bot{token}/{method}", api, methods=["POST", "GET"]),
                         Route("/file/bot{token}/{path:path}", files)])

# ------------------------------------------------------------ personas --
UPD = Counter()
client: httpx.AsyncClient = None


async def inject(plat, upd_body):
    UPD[plat] += 1
    upd = {"update_id": 10_000 + UPD[plat], **upd_body}
    if plat == "tg":
        await asyncio.sleep(random.uniform(0.02, 0.06))      # Telegram → our webhook
        r = await client.post(f"{args.app}/webhook/telegram/{PATH_SECRET}", json=upd,
                              headers={"X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET})
        if r.status_code != 200:
            print("webhook status", r.status_code, r.text[:200])
    else:
        await bale_q.put(upd)


def callbacks(markup):
    out = []
    if isinstance(markup, dict):
        for row in markup.get("inline_keyboard") or []:
            for b in row:
                if b.get("callback_data"):
                    out.append(b["callback_data"])
    return out


sent_at = {}          # text -> (t, sender key, cid)
chat_end_at = {}      # cid -> t
button_lat = defaultdict(list)
match_wait = []
errors = Counter()


class User:
    def __init__(self, plat, pid):
        self.plat, self.pid, self.key = plat, pid, (plat, str(pid))
        self.seen = 0
        self.cid = None

    def msg(self, **kw):
        return {"message_id": random.randint(1, 10**6), "date": int(time.time()),
                "from": {"id": self.pid, "first_name": f"U{self.pid}", "is_bot": False},
                "chat": {"id": self.pid, "type": "private"}, **kw}

    async def say(self, text):
        await inject(self.plat, {"message": self.msg(text=text)})

    async def photo(self):
        await inject(self.plat, {"message": self.msg(photo=[{"file_id": f"up{self.pid}", "file_size": 2000}])})

    async def press(self, data):
        await inject(self.plat, {"callback_query": {
            "id": f"cb{self.pid}_{random.randint(1, 10**9)}", "from": {"id": self.pid, "first_name": "x"},
            "message": {"message_id": 1, "chat": {"id": self.pid, "type": "private"}}, "data": data}})

    def mark(self):
        self.seen = len(inbox[self.key])

    async def wait(self, pred, timeout, any_kind=False):
        """Wait for a NEW bot message to me matching pred(text, markup).
        any_kind: also count callback answers (toasts) and message edits."""
        end = time.monotonic() + timeout
        while True:
            items = inbox[self.key]
            for i in range(self.seen, len(items)):
                t, text, markup, m = items[i]
                if not any_kind and not (m.startswith("send") or m in ("copyMessage", "forwardMessage")):
                    continue
                if pred(text, markup):
                    self.seen = i + 1
                    return t, text, markup
            left = end - time.monotonic()
            if left <= 0:
                return None
            ev = inbox_ev[self.key]
            ev.clear()
            try:
                await asyncio.wait_for(ev.wait(), timeout=left)
            except asyncio.TimeoutError:
                return None

    async def timed_button(self, name, data, label=None):
        self.mark()
        t0 = now()
        if label:
            await self.say(label)
        else:
            await self.press(data)
        got = await self.wait(lambda t, m: True, 20)
        if got:
            button_lat[name].append(got[0] - t0)
        else:
            errors[f"no reply to {name}"] += 1

    async def run(self):
        for rnd in range(args.rounds):
            self.mark()
            t0 = now()
            await self.press("search")
            got = await self.wait(lambda t, m: "gf_everyone" in callbacks(m) or
                                  any(c.startswith("c:") for c in callbacks(m)), 20)
            if got and "gf_everyone" in callbacks(got[2]):
                button_lat["search"].append(got[0] - t0)
                await asyncio.sleep(random.uniform(0.3, 1.0))
                await self.press("gf_everyone")
            got = await self.wait(lambda t, m: any(c.startswith("c:") for c in callbacks(m)), 90)
            if not got:
                errors["never matched"] += 1
                await self.press("stop_search")
                continue
            match_wait.append(got[0] - t0)
            self.cid = next(c for c in callbacks(got[2]) if c.startswith("c:")).split(":")[1]
            await asyncio.sleep(random.uniform(0.5, 2.0))
            k = 0
            while k < args.msgs:
                if self.cid in chat_end_at:
                    break
                r = random.random()
                if r < 0.15:              # quick burst, like real typing in pieces
                    for _ in range(3):
                        text = f"m {self.pid} {rnd} {k}"
                        sent_at[text] = (now(), self.key, self.cid)
                        await self.say(text)
                        k += 1
                        await asyncio.sleep(random.uniform(0.1, 0.4))
                elif r < 0.20:
                    await self.photo()
                elif r < 0.25:
                    await self.timed_button("partner_card", f"c:{self.cid}:chat_partner")
                elif r < 0.28 and args.extra == "v211":
                    await self.timed_button("rk_label", None, label="👤 مشخصات هم‌چت")
                else:
                    text = f"m {self.pid} {rnd} {k}"
                    sent_at[text] = (now(), self.key, self.cid)
                    await self.say(text)
                    k += 1
                await asyncio.sleep(min(6.0, max(0.4, random.expovariate(1 / 2.2))))
            await asyncio.sleep(random.uniform(2, 5))
            if self.cid not in chat_end_at:
                chat_end_at[self.cid] = now()
                await self.timed_button("end_chat", f"c:{self.cid}:chat_end")
            await asyncio.sleep(random.uniform(1, 3))



# ----------------------------------------------------- persona mode (bug hunt) --
issues = Counter()            # issue -> count
issue_examples = {}
texts_seen = Counter()        # first line of every bot text shown to personas
REG_BUTTONS = ("lang_fa", "accept_rules")
SKIP_CB = ("adm", "pay", "buy_", "del_acc", "delete_account", "confirm_delete")
WARN_MARKS = ("⚠️", "خطا", "نامعتبر", "منقضی", "نرسید", "error", "Error")
MEDIA = {
    "sticker": lambda u: {"sticker": {"file_id": f"st{u.pid}", "file_unique_id": "s1", "width": 512,
                                      "height": 512, "is_animated": False, "is_video": False,
                                      "file_size": 9000, "emoji": "😂"}},
    "voice": lambda u: {"voice": {"file_id": f"vo{u.pid}", "file_unique_id": "v1", "duration": 3,
                                  "mime_type": "audio/ogg", "file_size": 6000}},
    "video": lambda u: {"video": {"file_id": f"vi{u.pid}", "file_unique_id": "vi1", "duration": 4,
                                  "width": 320, "height": 240, "mime_type": "video/mp4",
                                  "file_size": 90000}, "caption": "ببین 😄"},
    "document": lambda u: {"document": {"file_id": f"do{u.pid}", "file_unique_id": "d1",
                                        "file_name": "notes.pdf", "mime_type": "application/pdf",
                                        "file_size": 30000}},
    "animation": lambda u: {"animation": {"file_id": f"an{u.pid}", "file_unique_id": "a1", "duration": 2,
                                          "width": 200, "height": 200, "mime_type": "video/mp4",
                                          "file_size": 40000},
                            "document": {"file_id": f"an{u.pid}", "file_unique_id": "a1",
                                         "mime_type": "video/mp4", "file_size": 40000}},
}
TEXTS = ["سلام 👋", "خوبی؟", "اهل کجایی؟", "😂😂😂", "منم همینطور", "چه خبر",
         "امروز خیلی خسته‌ام", "فیلم خوب سراغ داری؟", "hi, how are you?", "۱۲۳ تست",
         "آره دقیقا!", "😍", "کتاب می‌خونی؟"]


def issue(kind, who, detail=""):
    issues[kind] += 1
    issue_examples.setdefault(kind, f"{who}: {detail}"[:300])


def note_texts(u, start):
    for t, text, markup, m in inbox[u.key][start:]:
        if text:
            first = text.strip().split("\n")[0][:70]
            texts_seen[first] += 1


class Persona(User):
    kind = "chatter"

    def __init__(self, plat, pid, kind):
        super().__init__(plat, pid)
        self.kind = kind
        self.reply_kb = []        # labels of the last reply keyboard shown
        self.partner = None

    def tag(self):
        return f"{self.kind}/{self.plat}:{self.pid}"

    def last_inline(self):
        for t, text, markup, m in reversed(inbox[self.key]):
            cbs = callbacks(markup)
            if cbs:
                return cbs
        return []

    def refresh_reply_kb(self):
        for t, text, markup, m in reversed(inbox[self.key]):
            if isinstance(markup, dict) and markup.get("keyboard"):
                self.reply_kb = [b["text"] if isinstance(b, dict) else b
                                 for row in markup["keyboard"] for b in row]
                return
            if isinstance(markup, dict) and markup.get("remove_keyboard"):
                self.reply_kb = []
                return

    async def act(self, name, coro_factory, timeout=12, want=None):
        """Do an action and require SOME visible response (message, edit or
        callback toast). Returns the response or None (recorded as an issue)."""
        self.mark()
        start = self.seen
        t0 = now()
        await coro_factory()
        pred = want or (lambda t, m: True)
        got = await self.wait(pred, timeout, any_kind=True)
        if got:
            button_lat[name].append(got[0] - t0)
            # a silent callback answer alone = a button that seems to do nothing
            if want is None and got[1] == "" and got[2] is None:
                more = await self.wait(lambda t, m: True, 3, any_kind=True)
                if not more:
                    issue("silent tap", self.tag(), name)
        else:
            issue(f"no response: {name.split(':')[0]}", self.tag(), name)
        note_texts(self, start)
        self.refresh_reply_kb()
        return got

    # ---------------------------------------------------------- flows --
    async def register(self):
        import datetime as _dt
        today = _dt.date.today()
        gender = "male" if self.pid % 2 else "female"
        steps = [
            ("reg:/start", lambda: self.say("/start"), "lang_fa"),
            ("reg:lang", lambda: self.press("lang_fa"), "accept_rules"),
            ("reg:rules", lambda: self.press("accept_rules"), None),
            ("reg:name", lambda: self.say(random.choice(["سارا", "Ali", "مهسا", "رضا ✌️"])), "bcal_gregorian"),
            ("reg:calendar", lambda: self.press("bcal_gregorian"), None),
            ("reg:year", lambda: self.press(f"byear_{today.year - 22}"), None),
            ("reg:month", lambda: self.press(f"bmon_{today.month}"), None),
            ("reg:day", lambda: self.press(f"bday_{today.day}"), "bage_ok"),
            ("reg:age_ok", lambda: self.press("bage_ok"), f"reg_{gender}"),
            ("reg:gender", lambda: self.press(f"reg_{gender}"), None),
        ]
        for name, fn, expect in steps:
            await asyncio.sleep(random.uniform(0.8, 3.0))        # reading time
            want = (lambda e: (lambda t, m: e in callbacks(m)))(expect) if expect else None
            got = await self.act(name, fn, timeout=15, want=want)
            if not got:
                issue("registration stuck", self.tag(), name)
                return False
        return True

    async def search_and_match(self, timeout=75):
        await self.press("search")
        got = await self.wait(lambda t, m: "gf_everyone" in callbacks(m) or
                              any(c.startswith("c:") for c in callbacks(m)), 15)
        if got and "gf_everyone" in callbacks(got[2]):
            if self.kind == "racer":                   # impatient double tap
                await self.press("gf_everyone")
            await asyncio.sleep(random.uniform(0.3, 1.0))
            await self.press("gf_everyone")
        elif not got:
            issue("no response: search", self.tag())
            return False
        got = await self.wait(lambda t, m: any(c.startswith("c:") for c in callbacks(m)), timeout)
        if not got:
            await self.press("stop_search")
            return False
        self.cid = next(c for c in callbacks(got[2]) if c.startswith("c:")).split(":")[1]
        self.refresh_reply_kb()
        return True

    async def chat(self, n_actions):
        for k in range(n_actions):
            if self.cid in chat_end_at:
                return
            r = random.random()
            if self.kind == "media" and r < 0.45:
                kind = random.choice(list(MEDIA))
                await self.send_media(kind)
            elif r < 0.06:
                await inject(self.plat, {"edited_message": self.msg(text="ویرایش شد")})
            elif r < 0.10:
                await self.say("ب" * 3900)                       # very long message
            elif r < 0.14 and self.reply_kb:
                lbl = random.choice(self.reply_kb)
                if any(w in lbl for w in ("پایان", "بعدی")):
                    chat_end_at.setdefault(self.cid, now())    # this label ends the chat
                await self.act(f"rk:{lbl}", lambda: self.say(lbl))
            else:
                SEQ[0] += 1
                text = f"{random.choice(TEXTS)} #{self.pid}.{SEQ[0]}"
                sent_at[text] = (now(), self.key, self.cid)
                await self.say(text)
            await asyncio.sleep(min(5.0, max(0.5, random.expovariate(1 / 2.0))))

    async def send_media(self, kind):
        partner_keys = [u.key for u in ALL if u.cid == self.cid and u is not self]
        before = {k: len(inbox[k]) for k in partner_keys}
        await inject(self.plat, {"message": self.msg(**MEDIA[kind](self))})
        if not partner_keys:
            return
        pk = partner_keys[0]
        mine = len(inbox[self.key])
        for _ in range(40):
            told = [t for _, t, _mk, m in inbox[self.key][mine:] if t.startswith("🚫")]
            if told:
                issues[f"(info) media rejected with notice: {kind}"] += 1
                texts_seen[told[0].split("\n")[0][:70]] += 1
                return
            await asyncio.sleep(0.25)
            new = inbox[pk][before[pk]:]
            if any(m not in ("sendMessage", "answer") or (t and "#" not in t) for _, t, _mk, m in new):
                return
            if self.cid in chat_end_at:
                return
        issue(f"media not delivered: {kind}", self.tag(), f"partner {pk}")

    async def end_chat(self, double=False):
        if self.cid in chat_end_at:
            return
        chat_end_at[self.cid] = now()
        if double:
            await asyncio.gather(self.press(f"c:{self.cid}:chat_end"),
                                 self.press(f"c:{self.cid}:chat_end"))
            await self.wait(lambda t, m: True, 10)
        else:
            await self.act("end_chat", lambda: self.press(f"c:{self.cid}:chat_end"))

    async def explore(self, n):
        cmds = ["/start", "/help", "/profile", "/coins", "/rules", "/invite"]
        for _ in range(n):
            r = random.random()
            cbs = [c for c in self.last_inline() if not c.startswith(SKIP_CB)]
            if r < 0.45 and cbs:
                c = random.choice(cbs)
                await self.act(f"cb:{c.split(':')[0] if not c.startswith('c:') else c.split(':')[-1]}",
                               lambda: self.press(c))
            elif r < 0.85 and self.reply_kb:
                lbl = random.choice(self.reply_kb)
                await self.act(f"rk:{lbl}", lambda: self.say(lbl))
            else:
                cmd = random.choice(cmds)
                await self.act(f"cmd:{cmd}", lambda: self.say(cmd))
            if self.cid and self.cid not in chat_end_at and random.random() < 0.3:
                await self.say(f"{random.choice(TEXTS)} #{self.pid}")
            # stuck in a text prompt (ticket, edit name…)? leave it like a user would
            if random.random() < 0.15:
                await self.act("cb:back_home", lambda: self.press("back_home"))
            await asyncio.sleep(random.uniform(0.6, 2.5))

    async def run_persona(self):
        if self.kind == "newcomer":
            if not await self.register():
                return
            self.kind = "chatter"
        else:
            await self.act("cmd:/start", lambda: self.say("/start"))
        if self.kind == "explorer":
            await self.explore(30)
            return
        for rnd in range(args.rounds):
            if not await self.search_and_match():
                continue
            await asyncio.sleep(random.uniform(0.5, 2.0))
            if self.kind == "blocker" and rnd == 0:
                await self.chat(3)
                await self.block_and_return()
                continue
            await self.chat(args.msgs)
            if self.kind == "racer":
                # both ends at once, then poke the dead chat's buttons
                partner = next((u for u in ALL if u.cid == self.cid and u is not self), None)
                if partner and self.cid not in chat_end_at:
                    chat_end_at[self.cid] = now()
                    await asyncio.gather(self.press(f"c:{self.cid}:chat_end"),
                                         partner.press(f"c:{self.cid}:chat_end"),
                                         self.press(f"c:{self.cid}:chat_end"))
                    await asyncio.sleep(3)
                await self.act("stale:chat_partner", lambda: self.press(f"c:{self.cid}:chat_partner"))
                await self.act("stale:chat_end", lambda: self.press(f"c:{self.cid}:chat_end"))
            else:
                await asyncio.sleep(random.uniform(1, 4))
                await self.end_chat()
            await asyncio.sleep(random.uniform(1, 3))

    async def block_and_return(self):
        partner = next((u for u in ALL if u.cid == self.cid and u is not self), None)
        blocked.add(self.key)
        await inject(self.plat, {"my_chat_member": {
            "chat": {"id": self.pid, "type": "private"}, "from": {"id": self.pid, "first_name": "x"},
            "date": int(time.time()),
            "old_chat_member": {"user": {"id": 1, "is_bot": True}, "status": "member"},
            "new_chat_member": {"user": {"id": 1, "is_bot": True}, "status": "kicked"}}})
        if partner:
            await asyncio.sleep(1.5)
            partner.mark()
            text = f"هستی؟ #{partner.pid}.blk"
            await partner.say(text)
            got = await partner.wait(lambda t, m: t and "#" not in t, 15, any_kind=False)
            if not got:
                issue("partner not told that the other side left/blocked", partner.tag())
            chat_end_at.setdefault(self.cid, now())
        await asyncio.sleep(random.uniform(3, 6))
        blocked.discard(self.key)
        await self.act("unblock:/start", lambda: self.say("/start"))


ALL: list = []
SEQ = [0]


async def run_personas(veterans, n_new):
    global ALL
    kinds = ["media", "chatter", "explorer", "racer", "blocker", "media"]
    people = [Persona(u.plat, u.pid, kinds[i % len(kinds)]) for i, u in enumerate(veterans)]
    for j in range(n_new):
        people.append(Persona("tg" if j % 2 == 0 else "bale", 800000 + j, "newcomer"))
    ALL = people
    await asyncio.gather(*(p.run_persona() for p in people))
    return people


async def seed(n_pairs):
    sys.path.insert(0, args.repo)
    os.environ.setdefault("ENCRYPTION_KEY", "sim-encryption-key-0123456789abcdef")
    os.environ.setdefault("BACKUP_PASSWORD", "Sim-Backup-Pass-1234567890")
    os.environ.setdefault("WEBHOOK_SECRET", WEBHOOK_SECRET)
    os.environ["DATABASE_URL"] = args.db
    from app import db
    db.init_engine(args.db)
    users = []
    async with db.session_scope() as s:
        for i in range(n_pairs * 2):
            plat = "tg" if i % 3 != 2 else "bale"           # ~2/3 Telegram, 1/3 Bale
            pid = 700000 + i
            users.append(User(plat, pid))
            s.add(db.User(platform="telegram" if plat == "tg" else "bale", platform_user_id=str(pid),
                          display_name=f"Sim{i}", age=25, gender="male" if i % 2 else "female",
                          coin_balance=100000, language="fa", accepted_rules_at=db.utcnow(),
                          registration_rewarded=True))
    await db.dispose_engine()
    return users


async def main():
    global bale_q, client
    bale_q = asyncio.Queue()
    server = uvicorn.Server(uvicorn.Config(fake, host="127.0.0.1", port=9100, log_level="warning"))
    srv = asyncio.create_task(server.serve())
    client = httpx.AsyncClient(timeout=30)
    for _ in range(240):
        try:
            if (await client.get(f"{args.app}/health")).status_code == 200:
                break
        except Exception:
            pass
        await asyncio.sleep(0.5)
    else:
        print("app never became healthy"); return
    users = await seed(args.pairs)
    print(f"[{args.label}] seeded {len(users)} users; limits={args.limits}", flush=True)
    t_start = now()
    calls.clear(); r429.clear(); deliveries.clear()
    if args.mode == "personas":
        users = await run_personas(users, args.newcomers)
    else:
        await asyncio.gather(*(u.run() for u in users))
    await asyncio.sleep(3)
    wall = now() - t_start
    # ---------------------------------------------------------- report --
    by_text = {}
    for t, plat, chat, method, text, markup in deliveries:
        if method == "sendMessage" and text in sent_at and text not in by_text:
            if (plat, chat) != sent_at[text][1]:
                by_text[text] = t
    lat, lost = [], 0
    lost_why = Counter()
    slow = []
    for text, (t0, sender, cid) in sent_at.items():
        end = chat_end_at.get(cid)
        if text in by_text:
            lat.append(by_text[text] - t0)
            slow.append((round(by_text[text] - t0, 2), sender[0], round(t0, 1), text[-14:]))
        elif end is None or t0 < end - 0.5:
            # sent after the bot had told the sender the chat is over ("🔚 …")?
            # Then the user simply ignored the notice — not a lost message.
            told_end = any(tx.startswith(("🔚", "🔌")) and t < t0 for t, tx, _mk, m in inbox[sender]
                           if t > t0 - 30)
            if told_end:
                continue
            lost += 1
            # what did the bot tell the SENDER right after? (explains the loss)
            after = [(t, tx) for t, tx, _mk, m in inbox[sender] if t >= t0 and tx][:1]
            why = after[0][1].split("\n")[0][:60] if after and after[0][0] - t0 < 6 else "(nothing)"
            lost_why[why] += 1
    lat.sort()
    q = lambda p: lat[min(len(lat) - 1, int(len(lat) * p))] if lat else float("nan")  # noqa: E731
    out = {
        "label": args.label, "limits": args.limits, "users": len(users), "wall_s": round(wall, 1),
        "texts": len(sent_at), "delivered": len(lat), "lost": lost,
        "lat_avg": round(statistics.mean(lat), 3) if lat else None,
        "lat_p50": round(q(0.5), 3), "lat_p90": round(q(0.9), 3), "lat_p99": round(q(0.99), 3),
        "lat_max": round(lat[-1], 3) if lat else None,
        "over_3s": sum(1 for x in lat if x > 3), "over_10s": sum(1 for x in lat if x > 10),
        "match_wait_avg": round(statistics.mean(match_wait), 2) if match_wait else None,
        "buttons": {k: {"n": len(v), "avg": round(statistics.mean(v), 2), "max": round(max(v), 2)}
                    for k, v in button_lat.items()},
        "api_calls": sum(calls.values()), "calls": dict(calls.most_common()),
        "r429": dict(r429), "errors": dict(errors), "lost_why": dict(lost_why.most_common(12)),
        "slowest": sorted(slow, reverse=True)[:6],
    }
    if args.mode == "personas":
        out["issues"] = dict(issues.most_common())
        out["issue_examples"] = issue_examples
        out["warn_texts"] = {t: n for t, n in texts_seen.most_common()
                             if any(w in t for w in WARN_MARKS)}
        out["top_texts"] = dict(texts_seen.most_common(40))
    print(json.dumps(out, ensure_ascii=False, indent=1), flush=True)
    if args.json:
        with open(args.json, "w") as f:
            json.dump(out, f, ensure_ascii=False, indent=1)
    server.should_exit = True
    await asyncio.sleep(0.5)

asyncio.run(main())
