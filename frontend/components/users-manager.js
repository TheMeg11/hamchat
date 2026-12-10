// HamChat admin — fast, accessible user management (v2.6).
// Server-side filtering/sorting/pagination, live segment counters, bulk
// moderation, inline quick actions and a single-request user dossier.
// New layout uses explicit `um-*` classes defined in panel.css.

const SEGMENTS = [
  { value: "all", key: "total", label: "همه کاربران", tone: "accent" },
  { value: "online", key: "online", label: "آنلاین (۵ دقیقه)", tone: "mint" },
  { value: "in_chat", key: "inChat", label: "در حال گفتگو", tone: "sky" },
  { value: "searching", key: "searching", label: "در صف جستجو", tone: "lavender" },
  { value: "reported", key: "reported", label: "گزارش‌شده", tone: "rose" },
  { value: "violations", key: "violations", label: "دارای تخلف", tone: "amber" },
  { value: "banned_any", key: "banned", label: "مسدود", tone: "rose" },
  { value: "vip", key: "vip", label: "VIP فعال", tone: "amber" },
  { value: "new24h", key: "new24h", label: "عضو جدید ۲۴ ساعت", tone: "mint" },
  { value: "incomplete", key: "incomplete", label: "ثبت‌نام ناقص", tone: "neutral" },
  { value: "blocked_bot", key: "blockedBot", label: "ربات را بلاک کرده", tone: "neutral" },
];

const STATUS_OPTIONS = [
  ["all", "همه وضعیت‌ها"],
  ["active", "فعال"],
  ["online", "آنلاین"],
  ["in_chat", "در حال گفتگو"],
  ["searching", "در صف جستجو"],
  ["reported", "گزارش‌شده"],
  ["violations", "دارای تخلف"],
  ["vip", "VIP فعال"],
  ["banned_any", "همه مسدودها"],
  ["temp_banned", "مسدود موقت"],
  ["perm_banned", "مسدود دائم"],
  ["new24h", "عضو جدید ۲۴ ساعت"],
  ["new7d", "عضو جدید ۷ روز"],
  ["new30d", "عضو جدید ۳۰ روز"],
  ["active24h", "فعال امروز (DAU)"],
  ["active7d", "فعال این هفته (WAU)"],
  ["active30d", "فعال این ماه (MAU)"],
  ["incomplete", "ثبت‌نام ناقص"],
  ["blocked_bot", "ربات را بلاک کرده"],
  ["deleted", "حذف‌شده"],
];

const SORT_OPTIONS = [
  ["id:desc", "جدیدترین ثبت‌نام"],
  ["id:asc", "قدیمی‌ترین ثبت‌نام"],
  ["newest:desc", "جدیدترین عضویت"],
  ["oldest:asc", "قدیمی‌ترین عضویت"],
  ["mostActive:desc", "فعال‌ترین کاربر"],
  ["pinned:desc", "📌 سنجاق‌شده‌ها اول"],
  ["lastSeen:desc", "آخرین فعالیت"],
  ["coins:desc", "بیشترین سکه"],
  ["coins:asc", "کمترین سکه"],
  ["chats:desc", "بیشترین گفتگو"],
  ["messages:desc", "بیشترین پیام"],
  ["reports:desc", "بیشترین گزارش دریافتی"],
  ["name:asc", "نام (الفبایی)"],
];

const STATUS_LABEL = {
  active: ["فعال", "mint"],
  temp_banned: ["مسدود موقت", "amber"],
  perm_banned: ["مسدود دائم", "rose"],
  deleted: ["حذف‌شده", "neutral"],
};

const COIN_PRESETS = [10, 50, 100, 500, -50, -100];
const COIN_REASONS = ["جبران مشکل فنی", "هدیه پشتیبانی", "جایزه مسابقه", "اصلاح خطای پرداخت", "کسر بابت تخلف"];
const BAN_PRESETS = [
  { label: "۱ ساعت", type: "temporary", hours: 1 },
  { label: "۲۴ ساعت", type: "temporary", hours: 24 },
  { label: "۳ روز", type: "temporary", hours: 72 },
  { label: "۷ روز", type: "temporary", hours: 168 },
  { label: "دائم", type: "permanent", hours: 0 },
];
const BAN_REASONS = ["توهین و آزار", "اسپم و تبلیغات", "ارسال اطلاعات تماس", "محتوای نامناسب", "مغایرت سنی", "کلاهبرداری"];
const MSG_TEMPLATES = [
  "سلام! گزارش شما بررسی شد و اقدام لازم انجام شد. ممنون از همراهی‌تون 🌹",
  "لطفاً قوانین گفتگو را رعایت کنید؛ تکرار تخلف باعث محدودیت حساب می‌شود.",
  "مشکل پرداخت شما بررسی و سکه‌ها به کیف‌پول‌تان اضافه شد.",
];
const TX_LABEL = {
  admin_grant: "اعطای مدیر",
  admin_deduct: "کسر مدیر",
  purchase: "خرید",
  daily_bonus: "جایزه روزانه",
  referral: "معرفی",
  chat_cost: "هزینه گفتگو",
  gift: "هدیه",
};

export function createUsersManager(deps) {
  const { b, u, Te, Bt, ln, Ae, fe, Ke, Xt, Ms, xr, sr, ve, tt, JB, Ma, Yl, Sr, isTypingTarget, icons = {} } = deps;
  const ico = (name, fallback) => (icons[name] ? u.jsx(icons[name], { className: "um-ico", "aria-hidden": true }) : fallback);
  const el = (type, props, ...children) =>
    u.jsx(type, {
      ...(props || {}),
      ...(children.length ? { children: children.length === 1 ? children[0] : children } : {}),
    });
  const num = (n) => ve(Number(n || 0));
  const when = (iso) => (iso ? tt(iso) : "—");
  const ago = (iso) => (iso ? JB(iso) : "—");
  const genderFa = (g) => (g === "female" ? "دختر" : g === "male" ? "پسر" : "—");

  async function copy(text, notice) {
    try {
      await navigator.clipboard.writeText(String(text));
      notice.success("کپی شد", String(text));
    } catch {
      notice.error("کپی ممکن نشد", "مرورگر اجازه دسترسی به کلیپ‌بورد را نداد.");
    }
  }

  // Inline two-step confirmation (avoids nested modal dialogs).
  function ConfirmButton({ onConfirm, children, confirmLabel = "برای تأیید دوباره بزنید", variant = "danger", disabled, size = "sm", ...rest }) {
    const [armed, setArmed] = b.useState(false);
    b.useEffect(() => {
      if (!armed) return;
      const t = setTimeout(() => setArmed(false), 4000);
      return () => clearTimeout(t);
    }, [armed]);
    return u.jsx(Ae, {
      ...rest,
      size,
      variant: armed ? "danger" : variant,
      disabled,
      "aria-live": "polite",
      onClick: () => {
        if (armed) {
          setArmed(false);
          onConfirm();
        } else setArmed(true);
      },
      children: armed ? "⚠️ " + confirmLabel : children,
    });
  }

  function StatusBadges({ user: x, compact }) {
    const st = STATUS_LABEL[x.status] || [x.status, "neutral"];
    const out = [];
    if (x.status !== "active") out.push(u.jsx(fe, { tone: st[1], children: st[0] }, "st"));
    if (x.inChat) out.push(u.jsx(fe, { tone: "sky", children: "💬 در گفتگو" }, "chat"));
    else if (x.searching) out.push(u.jsx(fe, { tone: "lavender", children: "🔎 در صف" }, "q"));
    else if (x.online) out.push(u.jsx(fe, { tone: "mint", children: "● آنلاین" }, "on"));
    if (x.vipActive) out.push(u.jsx(fe, { tone: "amber", children: "⭐ VIP" }, "vip"));
    if (x.passActive && !compact) out.push(u.jsx(fe, { tone: "amber", children: "🎫 پاس" }, "pass"));
    if (x.ageGroup === "incomplete") out.push(u.jsx(fe, { tone: "neutral", children: "ناقص" }, "inc"));
    if (x.botBlocked) out.push(u.jsx(fe, { tone: "neutral", children: "بلاک ربات" }, "bb"));
    if (x.reportsReceived > 0 && !compact)
      out.push(u.jsx(fe, { tone: "rose", children: `⚑ ${num(x.reportsReceived)}` }, "rep"));
    if (!out.length) out.push(u.jsx(fe, { tone: "neutral", children: "آفلاین" }, "off"));
    return el("span", { className: "um-badges" }, ...out);
  }

  // -------------------------------------------------- notes / tags / pin ----
  function NotesTags({ userId }) {
    const notice = ln();
    const [notes, setNotes] = b.useState([]);
    const [tags, setTags] = b.useState([]);
    const [text, setText] = b.useState("");
    const [tag, setTag] = b.useState("");
    async function load() {
      try {
        const [n, t] = await Promise.all([Te(`/users/${userId}/notes`), Te(`/users/${userId}/tags`)]);
        setNotes(n);
        setTags(t);
      } catch (e) {
        /* keep the section quiet — permissions may exclude it */
      }
    }
    b.useEffect(() => { load(); }, [userId]);
    async function addNote() {
      if (!text.trim()) return;
      try {
        await Te(`/users/${userId}/notes`, { method: "POST", body: { reason: text.trim() } });
        setText("");
        load();
        notice.success("یادداشت داخلی ثبت شد");
      } catch (e) { notice.error("ثبت یادداشت ناموفق بود", e.message); }
    }
    async function delNote(id) {
      try { await Te(`/users/${userId}/notes/${id}`, { method: "DELETE" }); load(); } catch (e) { notice.error("حذف ناموفق", e.message); }
    }
    async function addTag() {
      if (!tag.trim()) return;
      try {
        await Te(`/users/${userId}/tags`, { method: "POST", body: { reason: tag.trim() } });
        setTag("");
        load();
      } catch (e) { notice.error("ثبت برچسب ناموفق", e.message); }
    }
    async function delTag(id) {
      try { await Te(`/users/${userId}/tags/${id}`, { method: "DELETE" }); load(); } catch (e) { notice.error("حذف ناموفق", e.message); }
    }
    return el(
      "div",
      { className: "um-stack" },
      el("h4", { className: "um-section-title" }, "یادداشت‌ها، برچسب‌ها و سنجاق (فقط داخلی)"),
      tags.length > 0 &&
        el("div", { className: "um-chip-row" }, ...tags.map((t) =>
          el("button", { key: t.id, type: "button", className: "um-chip is-on", onClick: () => delTag(t.id), title: "برداشتن برچшиб" }, `#${t.tag} ✕`))),
      el("div", { className: "um-inline-form" },
        u.jsx(Ke, { label: "برچسب جدید", value: tag, maxLength: 48, onChange: (e) => setTag(e.target.value) }),
        u.jsx(Ae, { size: "sm", variant: "outline", onClick: addTag, children: "افزودن برچسب" })),
      notes.length === 0
        ? el("p", { className: "um-muted" }, "یادداشتی ثبت نشده است.")
        : el("ul", { className: "um-list" }, ...notes.map((n) =>
            el("li", { key: n.id }, el("strong", null, n.author), " · ", when(n.createdAt), " — ", n.text, " ",
              el("button", { type: "button", className: "um-link", onClick: () => delNote(n.id) }, "حذف")))),
      el("div", { className: "um-inline-form" },
        u.jsx(Ms, { label: "یادداشت داخلی جدید (برای کاربر قابل مشاهده نیست)", rows: 2, maxLength: 2000, value: text, onChange: (e) => setText(e.target.value) }),
        u.jsx(Ae, { size: "sm", variant: "primary", onClick: addNote, children: "ثبت یادداشت" })),
    );
  }

  // ------------------------------------------------------------ dossier ----
  function Dossier({ userId, onClose, onPrev, onNext, hasPrev, hasNext, onChanged, openUser }) {
    const notice = ln();
    const [data, setData] = b.useState(null);
    const [error, setError] = b.useState("");
    const [tab, setTab] = b.useState("overview");
    const [busy, setBusy] = b.useState(false);
    const [coins, setCoins] = b.useState({ amount: "50", reason: COIN_REASONS[0] });
    const [ban, setBan] = b.useState({ type: "temporary", hours: 24, reason: BAN_REASONS[0] });
    const [msg, setMsg] = b.useState("");
    const [reset, setReset] = b.useState({ reset_state: true, leave_queue: false, end_chat: false, clear_bio: false, clear_photo: false });
    const [profile, setProfile] = b.useState(null);
    const [transcript, setTranscript] = b.useState({});

    async function load() {
      try {
        const d = await Te(`/users/${userId}/dossier`);
        setData(d);
        setProfile({
          displayName: d.user.displayName,
          city: d.user.city || "",
          age: d.user.age || 18,
          gender: d.user.gender || "male",
          language: d.user.language || "fa",
          bio: d.user.bio || "",
        });
        setError("");
      } catch (e) {
        setError(e.message);
      }
    }
    b.useEffect(() => {
      setData(null);
      setTranscript({});
      load();
    }, [userId]);

    b.useEffect(() => {
      function onKey(e) {
        if (!e.altKey || isTypingTarget(e.target)) return;
        if (e.key === "ArrowDown" && hasNext) {
          e.preventDefault();
          onNext();
        } else if (e.key === "ArrowUp" && hasPrev) {
          e.preventDefault();
          onPrev();
        }
      }
      document.addEventListener("keydown", onKey);
      return () => document.removeEventListener("keydown", onKey);
    }, [hasNext, hasPrev, onNext, onPrev]);

    async function act(fn, ok) {
      if (busy) return;
      setBusy(true);
      try {
        const r = await fn();
        notice.success(ok);
        await load();
        onChanged?.();
        return r;
      } catch (e) {
        notice.error("عملیات انجام نشد", e.message);
      } finally {
        setBusy(false);
      }
    }

    const x = data?.user;
    const perms = data?.permissions || {};
    const tabs = [
      { value: "overview", label: "نمای کلی" },
      { value: "actions", label: "اقدامات سریع" },
      { value: "chats", label: "گفتگوها", count: data?.chats?.length },
      ...(perms.viewTransactions ? [{ value: "wallet", label: "کیف‌پول", count: data?.transactions?.length }] : []),
      {
        value: "safety",
        label: "تخلف و گزارش",
        count: data ? data.reports.length + data.violations.length + data.bans.length : undefined,
      },
      ...(perms.edit ? [{ value: "profile", label: "ویرایش پروفایل" }] : []),
    ];

    const idRow = (label, value) =>
      el(
        "div",
        { className: "um-id-row" },
        el("dt", null, label),
        el(
          "dd",
          null,
          el("code", { dir: "ltr" }, value || "—"),
          value &&
            el(
              "button",
              {
                type: "button",
                className: "um-copy",
                "aria-label": `کپی ${label}`,
                onClick: () => copy(value, notice),
              },
              ico("copy", "⧉"),
            ),
        ),
      );
    const stat = (label, value, tone) =>
      el("div", { className: "um-stat" + (tone ? " tone-" + tone : "") }, el("span", { className: "um-stat-label" }, label), el("span", { className: "um-stat-value" }, value));
    const section = (title, ...children) =>
      el("section", { className: "um-section", "aria-label": title }, el("h4", { className: "um-section-title" }, title), ...children);

    // v2.10: full txt export of every stored message (both sides). Owner-level
    // transcript permission; the server writes an audit-log entry per export.
    async function exportMessages() {
      if (busy) return;
      setBusy(true);
      try {
        const res = await fetch(`/api/admin/v1/users/${encodeURIComponent(userId)}/messages-export`, {
          credentials: "same-origin",
          headers: { Accept: "text/plain" },
        });
        if (!res.ok) {
          let detail = "خطا در دریافت فایل؛ دوباره تلاش کنید.";
          try {
            const j = await res.json();
            if (typeof j?.detail === "string") detail = j.detail;
          } catch {}
          throw new Error(detail);
        }
        const blob = await res.blob();
        const m = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") || "");
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = m ? m[1] : `hamchat-messages-${x?.publicId || userId}.txt`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        notice.success(`فایل پیام‌ها دریافت شد — ${num(Number(res.headers.get("X-Export-Messages") || 0))} پیام در ${num(Number(res.headers.get("X-Export-Chats") || 0))} گفتگو`);
      } catch (e) {
        notice.error("دریافت پیام‌ها انجام نشد", e.message);
      } finally {
        setBusy(false);
      }
    }
    const exportBtn = () =>
      perms.exportMessages &&
      u.jsx(Ae, { size: "xs", variant: "outline", loading: busy, disabled: busy, onClick: exportMessages, "data-testid": "um-export-messages", children: "📥 دریافت پیام‌ها (txt)" });

    async function loadTranscript(chatId) {
      setTranscript((t) => ({ ...t, [chatId]: { loading: true } }));
      try {
        const r = await Te(`/chats/${chatId}/messages`, { query: { limit: 150 } });
        setTranscript((t) => ({ ...t, [chatId]: { messages: r.messages } }));
      } catch (e) {
        setTranscript((t) => ({ ...t, [chatId]: { error: e.message } }));
      }
    }

    let body;
    if (error) body = el("p", { role: "alert", className: "um-error" }, error, " ", u.jsx(Ae, { size: "xs", onClick: load, children: "تلاش مجدد" }));
    else if (!data) body = el("div", { className: "um-loading", role: "status" }, "در حال بارگذاری پرونده کاربر…");
    else {
      const ac = data.activeChat;
      const overview = el(
        "div",
        { className: "um-stack" },
        el(
          "div",
          { className: "um-stat-grid" },
          stat("موجودی سکه", num(x.coinBalance), "amber"),
          stat("کل گفتگوها", num(x.totalChats)),
          stat("کل پیام‌ها", num(x.totalMessages)),
          stat("گزارش دریافتی", num(x.reportsReceived), x.reportsReceived ? "rose" : ""),
          stat("گزارش ارسالی", num(x.reportsSent)),
          stat("تخلف کلامی / تماس", `${num(x.profanityCount)} / ${num(x.contactViolationCount)}`, x.profanityCount + x.contactViolationCount ? "amber" : ""),
          stat("دعوت موفق", num(x.referralCount)),
          data.refWallet && stat("با لینک آمده / ثبت‌نام کامل", `${num(data.refWallet.came)} / ${num(data.refWallet.registered)}`),
          data.refWallet && stat("درآمد دعوت: مانده / کل (ت)", `${num(data.refWallet.balance)} / ${num(data.refWallet.earned)}`, data.refWallet.balance > 0 ? "amber" : ""),
          stat("دوستان / بلاک‌ها", `${num(data.social.friends)} / ${num(data.social.blocksMade)}`),
        ),
        section(
          "گفتگوی فعال",
          ac
            ? el(
                "div",
                { className: "um-live-chat" },
                el(
                  "p",
                  null,
                  "در حال گفتگو با ",
                  el(
                    "button",
                    { type: "button", className: "um-link", onClick: () => ac.partner && openUser(ac.partner.id) },
                    ac.partner?.displayName || "؟",
                  ),
                  ac.partner ? ` (${ac.partner.publicId} · ${ac.partner.age} ساله · ${genderFa(ac.partner.gender)})` : "",
                ),
                el(
                  "p",
                  { className: "um-muted" },
                  `شروع: ${ago(ac.startedAt)} · ${num(ac.messageCount)} پیام · آخرین فعالیت ${ago(ac.lastActivityAt)}`,
                  ac.crossPlatform ? " · بین‌پلتفرمی" : "",
                ),
                el(
                  "div",
                  { className: "um-row-actions" },
                  perms.moderate &&
                    u.jsx(ConfirmButton, {
                      disabled: busy,
                      onConfirm: () =>
                        act(
                          () => Te(`/users/${x.id}/session-reset`, { method: "POST", body: { actions: ["end_chat"], reason: "پایان گفتگو از پرونده کاربر" } }),
                          "گفتگو پایان یافت و به هر دو طرف اطلاع داده شد",
                        ),
                      children: "🚪 پایان دادن به این گفتگو",
                    }),
                  ac.partner && u.jsx(Ae, { size: "sm", variant: "outline", onClick: () => openUser(ac.partner.id), children: "👤 پرونده هم‌چت" }),
                ),
              )
            : el("p", { className: "um-muted" }, data.queue ? `در صف جستجو از ${ago(data.queue.since)}` : "در حال حاضر در گفتگو یا صف نیست."),
        ),
        section(
          "شناسه‌ها و اطلاعات حساب",
          el(
            "dl",
            { className: "um-id-list" },
            idRow("شناسه داخلی", x.id),
            idRow("شناسه عمومی", x.publicId),
            idRow("آیدی پلتفرم", x.platformUserId),
            idRow("نام کاربری", x.username ? "@" + x.username : ""),
            idRow("کد معرفی", x.referralCode),
          ),
          el(
            "p",
            { className: "um-muted" },
            `ثبت‌نام: ${when(x.registeredAt)} · آخرین بازدید: ${ago(x.lastSeenAt)} · زبان: ${x.language} · شهر: ${x.city || "—"}`,
          ),
          x.bio && el("p", { className: "um-bio" }, "📝 ", x.bio),
          x.botStep && el("p", { className: "um-muted" }, "مرحله فعلی ربات: ", el("code", { dir: "ltr" }, x.botStep)),
        ),
        data.grants.length > 0 &&
          section(
            "اشتراک‌ها و امکانات",
            el(
              "ul",
              { className: "um-list" },
              ...data.grants.slice(0, 10).map((g, i) =>
                el("li", { key: i }, u.jsx(fe, { tone: g.active ? "mint" : "neutral", children: g.sku }), " ", g.expiresAt ? `تا ${when(g.expiresAt)}` : "دائمی", g.active ? "" : " (منقضی)"),
              ),
            ),
          ),
      );

      const actions = el(
        "div",
        { className: "um-stack" },
        perms.coins &&
          section(
            "تغییر سکه",
            el(
              "div",
              { className: "um-chip-row", role: "group", "aria-label": "مقادیر آماده" },
              ...COIN_PRESETS.map((n) =>
                el(
                  "button",
                  {
                    key: n,
                    type: "button",
                    dir: "ltr",
                    className: "um-chip" + (String(n) === coins.amount ? " is-on" : ""),
                    "aria-pressed": String(n) === coins.amount,
                    onClick: () => setCoins({ ...coins, amount: String(n), reason: n < 0 ? "کسر بابت تخلف" : coins.reason }),
                  },
                  (n > 0 ? "+" : "") + num(n),
                ),
              ),
            ),
            el(
              "form",
              {
                className: "um-form-grid",
                onSubmit: (e) => {
                  e.preventDefault();
                  const amount = parseInt(String(coins.amount).replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)), 10);
                  if (!amount) return notice.error("مقدار نامعتبر است");
                  act(() => Te(`/users/${x.id}/coins`, { method: "POST", body: { amount, reason: coins.reason } }), amount > 0 ? "سکه اضافه شد" : "سکه کسر شد");
                },
              },
              u.jsx(Ke, { label: "مقدار (منفی برای کسر)", inputMode: "numeric", value: coins.amount, onChange: (e) => setCoins({ ...coins, amount: e.target.value }), required: true }),
              u.jsx(Ke, { label: "دلیل (در پیام کاربر نمایش داده می‌شود)", list: "um-coin-reasons", value: coins.reason, onChange: (e) => setCoins({ ...coins, reason: e.target.value }), required: true }),
              el("datalist", { id: "um-coin-reasons" }, ...COIN_REASONS.map((r) => el("option", { key: r, value: r }))),
              u.jsx(Ae, { type: "submit", variant: "primary", size: "sm", loading: busy, children: "ثبت تغییر سکه" }),
            ),
          ),
        perms.ban &&
          section(
            x.status === "temp_banned" || x.status === "perm_banned" ? "رفع یا تمدید مسدودیت" : "مسدودسازی",
            (x.status === "temp_banned" || x.status === "perm_banned") &&
              el(
                "div",
                { className: "um-row-actions" },
                u.jsx(Ae, {
                  variant: "success",
                  size: "sm",
                  loading: busy,
                  onClick: () => act(() => Te(`/users/${x.id}/ban`, { method: "POST", body: { action: "unban", reason: "رفع از پرونده کاربر" } }), "مسدودیت برداشته شد"),
                  children: "✅ رفع مسدودیت",
                }),
              ),
            el(
              "div",
              { className: "um-chip-row", role: "group", "aria-label": "مدت مسدودیت" },
              ...BAN_PRESETS.map((p) => {
                const on = ban.type === p.type && (p.type === "permanent" || ban.hours === p.hours);
                return el(
                  "button",
                  { key: p.label, type: "button", className: "um-chip" + (on ? " is-on" : ""), "aria-pressed": on, onClick: () => setBan({ ...ban, type: p.type, hours: p.hours }) },
                  p.label,
                );
              }),
            ),
            el(
              "div",
              { className: "um-chip-row", role: "group", "aria-label": "دلیل‌های آماده" },
              ...BAN_REASONS.map((r) =>
                el("button", { key: r, type: "button", className: "um-chip" + (ban.reason === r ? " is-on" : ""), "aria-pressed": ban.reason === r, onClick: () => setBan({ ...ban, reason: r }) }, r),
              ),
            ),
            u.jsx(Ke, { label: "دلیل مسدودیت", value: ban.reason, onChange: (e) => setBan({ ...ban, reason: e.target.value }) }),
            u.jsx(ConfirmButton, {
              disabled: busy || !ban.reason.trim(),
              onConfirm: () =>
                act(
                  () => Te(`/users/${x.id}/ban`, { method: "POST", body: { action: "ban", type: ban.type, hours: ban.hours || 24, reason: ban.reason } }),
                  "کاربر مسدود شد",
                ),
              children: ban.type === "permanent" ? "⛔ مسدودسازی دائم" : `⛔ مسدودسازی ${num(ban.hours)} ساعته`,
            }),
          ),
        perms.message &&
          section(
            "پیام مستقیم به پیوی کاربر",
            el(
              "div",
              { className: "um-chip-row", role: "group", "aria-label": "متن‌های آماده" },
              ...MSG_TEMPLATES.map((t, i) => el("button", { key: i, type: "button", className: "um-chip", onClick: () => setMsg(t) }, t.slice(0, 28) + "…")),
            ),
            u.jsx(Ms, { label: "متن پیام (با عنوان «پیام از طرف مدیریت» ارسال می‌شود)", rows: 3, maxLength: 2000, value: msg, onChange: (e) => setMsg(e.target.value) }),
            u.jsx(Ae, {
              variant: "primary",
              size: "sm",
              loading: busy,
              disabled: !msg.trim(),
              onClick: async () => {
                const r = await act(() => Te(`/users/${x.id}/message`, { method: "POST", body: { text: msg } }), "درخواست ارسال انجام شد");
                if (r && r.delivered === false) notice.warning("پیام تحویل نشد", "احتمالاً کاربر ربات را بلاک کرده است.");
                if (r?.delivered) setMsg("");
              },
              children: "📩 ارسال پیام",
            }),
          ),
        perms.coins &&
          section(
            "اشتراک VIP و پاس پیام",
            el(
              "div",
              { className: "um-row-actions" },
              u.jsx(Ae, { size: "sm", variant: "secondary", loading: busy, onClick: () => act(() => Te(`/users/${x.id}/entitlements`, { method: "POST", body: { sku: "vip30", action: "grant", days: 30 } }), "VIP سی‌روزه فعال شد"), children: "⭐ VIP ۳۰ روزه" }),
              u.jsx(Ae, { size: "sm", variant: "secondary", loading: busy, onClick: () => act(() => Te(`/users/${x.id}/entitlements`, { method: "POST", body: { sku: "vip30", action: "grant", days: 7 } }), "VIP هفت‌روزه فعال شد"), children: "⭐ VIP ۷ روزه" }),
              u.jsx(Ae, { size: "sm", variant: "secondary", loading: busy, onClick: () => act(() => Te(`/users/${x.id}/entitlements`, { method: "POST", body: { sku: "pass60", action: "grant", minutes: 60 } }), "پاس پیام فعال شد"), children: "🎫 پاس ۶۰ دقیقه" }),
              x.vipActive && u.jsx(ConfirmButton, { disabled: busy, onConfirm: () => act(() => Te(`/users/${x.id}/entitlements`, { method: "POST", body: { sku: "vip30", action: "revoke" } }), "VIP لغو شد"), children: "لغو VIP" }),
              x.passActive && u.jsx(ConfirmButton, { disabled: busy, onConfirm: () => act(() => Te(`/users/${x.id}/entitlements`, { method: "POST", body: { sku: "pass60", action: "revoke" } }), "پاس لغو شد"), children: "لغو پاس" }),
            ),
          ),
        perms.edit &&
          section(
            "بازنشانی وضعیت ربات و نشست",
            el("p", { className: "um-muted" }, "برای کاربری که در یک مرحله ربات «گیر کرده» یا پروفایل نامناسب دارد."),
            el(
              "fieldset",
              { className: "um-checks" },
              el("legend", { className: "a11y-sr-only" }, "موارد بازنشانی"),
              ...[
                ["reset_state", "پاک کردن مرحله فعلی ربات (خروج از حالت گیرکرده)"],
                ["leave_queue", "خارج کردن از صف جستجو"],
                ["end_chat", "پایان دادن به گفتگوی فعال" + (perms.moderate ? "" : " (نیازمند مجوز مدیریت محتوا)")],
                ["clear_bio", "پاک کردن بیو"],
                ["clear_photo", "پاک کردن عکس پروفایل"],
              ].map(([k, label]) =>
                el(
                  "label",
                  { key: k, className: "um-check" },
                  el("input", { type: "checkbox", checked: !!reset[k], disabled: k === "end_chat" && !perms.moderate, onChange: (e) => setReset({ ...reset, [k]: e.target.checked }) }),
                  " ",
                  label,
                ),
              ),
            ),
            u.jsx(ConfirmButton, {
              variant: "secondary",
              disabled: busy || !Object.values(reset).some(Boolean),
              onConfirm: () =>
                act(
                  () => Te(`/users/${x.id}/session-reset`, { method: "POST", body: { actions: Object.keys(reset).filter((k) => reset[k]), reason: "از پرونده کاربر" } }),
                  "بازنشانی انجام شد",
                ),
              children: "♻️ اجرای بازنشانی",
            }),
          ),
        perms.delete &&
          section(
            "حذف حساب",
            el("p", { className: "um-muted" }, "حذف حساب برگشت‌ناپذیر است و در گزارش ممیزی ثبت می‌شود."),
            u.jsx(ConfirmButton, {
              disabled: busy,
              confirmLabel: "حذف قطعی؟ دوباره بزنید",
              onConfirm: async () => {
                await act(() => Te(`/users/${x.id}`, { method: "DELETE", body: { reason: "حذف از پرونده کاربر" } }), "حساب حذف شد");
              },
              children: "🗑 حذف حساب کاربر",
            }),
          ),
        !perms.coins && !perms.ban && !perms.message && !perms.edit &&
          el("p", { className: "um-muted" }, "نقش شما فقط اجازه مشاهده دارد."),
      );

      const chats = el(
        "div",
        { className: "um-stack" },
        el(
          "p",
          { className: "um-muted" },
          perms.chatsScope === "all"
            ? "دسترسی کامل به متن گفتگوها (مالک) — هر مشاهده در ممیزی ثبت می‌شود."
            : perms.chatsScope === "reported_only"
              ? "فقط متن گفتگوهای گزارش‌شده قابل مشاهده است (حریم خصوصی)."
              : "مجوز مشاهده متن گفتگو ندارید؛ فقط اطلاعات کلی نمایش داده می‌شود.",
        ),
        perms.exportMessages && el("div", { className: "um-row-actions" }, exportBtn()),
        data.chats.length === 0 && el("p", { className: "um-muted" }, "هنوز گفتگویی ثبت نشده است."),
        ...data.chats.map((c) => {
          const tr_ = transcript[c.id];
          return el(
            "article",
            { key: c.id, className: "um-chat-card" },
            el(
              "div",
              { className: "um-chat-head" },
              el(
                "span",
                null,
                el("strong", null, "#" + c.id),
                " با ",
                el("button", { type: "button", className: "um-link", onClick: () => openUser(c.partnerId) }, c.partnerName),
                ` · ${num(c.messageCount)} پیام · ${when(c.startedAt)}`,
              ),
              el(
                "span",
                { className: "um-badges" },
                u.jsx(fe, { tone: c.status === "active" ? "sky" : c.status === "terminated" ? "rose" : "neutral", children: c.status === "active" ? "فعال" : c.status === "terminated" ? "خاتمه توسط سیستم/مدیر" : "پایان‌یافته" }),
                c.hasReport && u.jsx(fe, { tone: "rose", children: "گزارش‌شده" }),
              ),
            ),
            c.canViewMessages &&
              el(
                "div",
                { className: "um-row-actions" },
                u.jsx(Ae, {
                  size: "xs",
                  variant: "outline",
                  "aria-expanded": !!tr_?.messages,
                  onClick: () => (tr_?.messages ? setTranscript((t) => ({ ...t, [c.id]: undefined })) : loadTranscript(c.id)),
                  loading: tr_?.loading,
                  children: tr_?.messages ? "بستن متن گفتگو" : "نمایش متن گفتگو",
                }),
              ),
            tr_?.error && el("p", { role: "alert", className: "um-error" }, tr_.error),
            tr_?.messages &&
              el(
                "ol",
                { className: "um-transcript", "aria-label": `متن گفتگو ${c.id}` },
                tr_.messages.length === 0 && el("li", { className: "um-muted" }, "پیامی ذخیره نشده است."),
                ...tr_.messages.map((m) =>
                  el(
                    "li",
                    { key: m.id, className: "um-msg" + (m.senderId === x.id ? " is-me" : "") + (m.flagged ? " is-flagged" : "") },
                    el("span", { className: "um-msg-who" }, m.senderId === x.id ? x.displayName : c.partnerName),
                    el("span", { className: "um-msg-text" }, m.type === "text" ? m.text : `[${m.type}] ${m.text || ""}`),
                    el("time", { className: "um-msg-time", dateTime: m.sentAt }, when(m.sentAt), m.flagged ? ` · ⚑ ${m.flagReason}` : ""),
                  ),
                ),
              ),
          );
        }),
      );

      const wallet = el(
        "div",
        { className: "um-table-wrap" },
        data.transactions.length === 0
          ? el("p", { className: "um-muted" }, "تراکنشی ثبت نشده است.")
          : el(
              "table",
              { className: "um-mini-table" },
              el("caption", { className: "a11y-sr-only" }, "۱۰۰ تراکنش اخیر کاربر"),
              el(
                "thead",
                null,
                el("tr", null, ...["زمان", "نوع", "مقدار", "مانده", "توضیح"].map((h) => el("th", { key: h, scope: "col" }, h))),
              ),
              el(
                "tbody",
                null,
                ...data.transactions.map((t) =>
                  el(
                    "tr",
                    { key: t.id },
                    el("td", null, when(t.createdAt)),
                    el("td", null, TX_LABEL[t.type] || t.type),
                    el("td", { className: t.amount >= 0 ? "um-pos" : "um-neg", dir: "ltr" }, (t.amount > 0 ? "+" : "") + num(t.amount)),
                    el("td", null, num(t.balanceAfter)),
                    el("td", null, t.description),
                  ),
                ),
              ),
            ),
      );

      const safety = el(
        "div",
        { className: "um-stack" },
        section(
          "مسدودیت‌ها",
          data.bans.length === 0
            ? el("p", { className: "um-muted" }, "سابقه مسدودیت ندارد.")
            : el(
                "ul",
                { className: "um-list" },
                ...data.bans.map((bn) =>
                  el(
                    "li",
                    { key: bn.id },
                    u.jsx(fe, { tone: bn.status === "active" ? "rose" : "neutral", children: bn.type === "permanent" ? "دائم" : "موقت" }),
                    ` ${bn.reason || "—"} · ${when(bn.issuedAt)}${bn.expiresAt ? " تا " + when(bn.expiresAt) : ""} · ${bn.status} · ${bn.issuedBy}`,
                  ),
                ),
              ),
        ),
        data.appeals.length > 0 &&
          section("اعتراض‌ها", el("ul", { className: "um-list" }, ...data.appeals.map((a) => el("li", { key: a.id }, u.jsx(fe, { tone: a.status === "pending" ? "amber" : "neutral", children: a.status }), " ", a.message, " · ", when(a.submittedAt))))),
        u.jsx(NotesTags, { userId: x.id }),
        perms.viewReports &&
          section(
            "گزارش‌ها",
            data.reports.length === 0
              ? el("p", { className: "um-muted" }, "گزارشی ثبت نشده است.")
              : el(
                  "ul",
                  { className: "um-list" },
                  ...data.reports.map((r) =>
                    el(
                      "li",
                      { key: r.id },
                      u.jsx(fe, { tone: r.direction === "received" ? "rose" : "sky", children: r.direction === "received" ? "دریافتی" : "ارسالی" }),
                      " ",
                      r.direction === "received" ? "از " : "علیه ",
                      el("button", { type: "button", className: "um-link", onClick: () => openUser(r.otherUserId) }, r.otherName),
                      ` · ${r.reason} · ${r.status} · ${when(r.createdAt)}`,
                    ),
                  ),
                ),
          ),
        section(
          "تخلف‌های ثبت‌شده توسط فیلتر",
          data.violations.length === 0
            ? el("p", { className: "um-muted" }, "تخلفی ثبت نشده است.")
            : el("ul", { className: "um-list" }, ...data.violations.map((v) => el("li", { key: v.id }, u.jsx(fe, { tone: "amber", children: v.rule }), ` ${v.action} · ${when(v.createdAt)} · `, el("q", null, v.snippet)))),
        ),
      );

      const profileForm =
        profile &&
        el(
          "form",
          {
            className: "um-form-grid",
            onSubmit: (e) => {
              e.preventDefault();
              act(() => Te(`/users/${x.id}`, { method: "PATCH", body: { ...profile, age: Number(profile.age) } }), "پروفایل ذخیره شد");
            },
          },
          u.jsx(Ke, { label: "نام نمایشی", maxLength: 20, value: profile.displayName, onChange: (e) => setProfile({ ...profile, displayName: e.target.value }) }),
          u.jsx(Ke, { label: "شهر", maxLength: 40, value: profile.city, onChange: (e) => setProfile({ ...profile, city: e.target.value }) }),
          u.jsx(Ke, { label: "سن", type: "number", min: 13, max: 60, value: profile.age, onChange: (e) => setProfile({ ...profile, age: e.target.value }) }),
          u.jsxs(Xt, {
            label: "جنسیت",
            value: profile.gender,
            onChange: (e) => setProfile({ ...profile, gender: e.target.value }),
            children: [el("option", { key: "m", value: "male" }, "پسر"), el("option", { key: "f", value: "female" }, "دختر")],
          }),
          u.jsxs(Xt, {
            label: "زبان ربات",
            value: profile.language,
            onChange: (e) => setProfile({ ...profile, language: e.target.value }),
            children: [el("option", { key: "fa", value: "fa" }, "فارسی"), el("option", { key: "en", value: "en" }, "English"), el("option", { key: "ru", value: "ru" }, "Русский")],
          }),
          u.jsx(Ms, { label: "بیو (حداکثر ۱۲۰ نویسه — خالی = حذف)", rows: 2, maxLength: 120, value: profile.bio, onChange: (e) => setProfile({ ...profile, bio: e.target.value }) }),
          u.jsx(Ae, { type: "submit", variant: "primary", size: "sm", loading: busy, children: "ذخیره پروفایل" }),
        );

      body = el(
        "div",
        { className: "um-dossier" },
        el(
          "div",
          { className: "um-dossier-head" },
          el(
            "div",
            { className: "um-dossier-who" },
            el("span", { className: "um-avatar", "aria-hidden": true }, (x.displayName || "؟").slice(0, 1)),
            el(
              "div",
              null,
              el("p", { className: "um-dossier-meta" }, u.jsx(sr, { platform: x.platform }), ` ${x.age || "؟"} ساله · ${genderFa(x.gender)} · ${x.publicId}`),
              u.jsx(StatusBadges, { user: x }),
            ),
          ),
          el(
            "div",
            { className: "um-row-actions" },
            u.jsx(Ae, {
              size: "xs", variant: "outline",
              onClick: () => Te(`/users/${x.id}/pin`, { method: "POST", body: { reason: "" } })
                .then((r) => { notice.success(r.pinned ? "کاربر سنجاق شد" : "سنجاق برداشته شد"); onChanged && onChanged(); })
                .catch((e) => notice.error("تغییر سنجاق ناموفق", e.message)),
              children: "📌 سنجاق",
            }),
            exportBtn(),
            u.jsx(Ae, { size: "xs", variant: "outline", disabled: !hasPrev, onClick: onPrev, "aria-keyshortcuts": "Alt+ArrowUp", children: "→ کاربر قبلی" }),
            u.jsx(Ae, { size: "xs", variant: "outline", disabled: !hasNext, onClick: onNext, "aria-keyshortcuts": "Alt+ArrowDown", children: "کاربر بعدی ←" }),
          ),
        ),
        u.jsx(Sr, { tabs, value: tab, onChange: setTab, label: "بخش‌های پرونده کاربر", idPrefix: "um-tab" }),
        el(
          "div",
          { role: "tabpanel", id: `um-tab-panel-${tab}`, "aria-labelledby": `um-tab-${tab}`, tabIndex: 0, className: "um-tabpanel" },
          tab === "overview" ? overview : tab === "actions" ? actions : tab === "chats" ? chats : tab === "wallet" ? wallet : tab === "safety" ? safety : profileForm,
        ),
      );
    }
    return u.jsx(xr, {
      open: true,
      onClose,
      size: "xl",
      title: x ? `پرونده کاربر: ${x.displayName}` : "پرونده کاربر",
      description: x ? `${x.platform === "telegram" ? "تلگرام" : "بله"} · عضو از ${when(x.registeredAt)}` : undefined,
      children: body,
    });
  }

  // -------------------------------------------------------- bulk dialog ----
  function BulkDialog({ open, action, ids, onClose, onDone }) {
    const notice = ln();
    const [amount, setAmount] = b.useState("50");
    const [reason, setReason] = b.useState("");
    const [text, setText] = b.useState("");
    const [hours, setHours] = b.useState(24);
    const [type, setType] = b.useState("temporary");
    const [busy, setBusy] = b.useState(false);
    const [result, setResult] = b.useState(null);
    b.useEffect(() => {
      if (open) {
        setResult(null);
        setReason(action === "ban" ? BAN_REASONS[0] : action === "coins" ? COIN_REASONS[0] : action === "unban" ? "رفع گروهی" : "");
        setAmount(action === "coins_minus" ? "-50" : "50");
      }
    }, [open, action]);
    const titles = {
      coins: "افزودن یا کسر سکه گروهی",
      coins_minus: "کسر سکه گروهی",
      ban: "مسدودسازی گروهی",
      unban: "رفع مسدودیت گروهی",
      message: "ارسال پیام گروهی به پیوی",
      reset_state: "بازنشانی وضعیت ربات (گروهی)",
    };
    async function run() {
      setBusy(true);
      try {
        const real = action === "coins_minus" ? "coins" : action;
        const body = { ids, action: real, reason, text, hours, type };
        if (real === "coins") body.amount = parseInt(amount, 10);
        const r = await Te("/users/bulk", { method: "POST", body });
        setResult(r);
        if (r.failed.length) notice.warning(`${num(r.ok.length)} موفق، ${num(r.failed.length)} ناموفق`);
        else notice.success(`عملیات برای ${num(r.ok.length)} کاربر انجام شد`);
        onDone();
      } catch (e) {
        notice.error("عملیات گروهی انجام نشد", e.message);
      } finally {
        setBusy(false);
      }
    }
    return u.jsx(xr, {
      open,
      onClose,
      size: "md",
      title: titles[action] || "عملیات گروهی",
      description: `${num(ids.length)} کاربر انتخاب شده است. هر کاربر جداگانه پردازش می‌شود.`,
      footer: u.jsxs(u.Fragment, {
        children: [
          u.jsx(Ae, { variant: "ghost", onClick: onClose, children: result ? "بستن" : "انصراف" }),
          !result && u.jsx(Ae, { variant: action === "ban" || action === "coins_minus" ? "danger" : "primary", loading: busy, onClick: run, children: "اجرا برای همه" }),
        ],
      }),
      children: result
        ? el(
            "div",
            { className: "um-stack", role: "status" },
            el("p", null, `✅ موفق: ${num(result.ok.length)}`),
            result.failed.length > 0 &&
              el("ul", { className: "um-list" }, ...result.failed.map((f) => el("li", { key: f.id }, `❌ ${f.id}: ${f.detail}`))),
          )
        : el(
            "div",
            { className: "um-stack" },
            (action === "coins" || action === "coins_minus") &&
              u.jsx(Ke, { label: "مقدار سکه (منفی = کسر)", inputMode: "numeric", value: amount, onChange: (e) => setAmount(e.target.value) }),
            action === "ban" &&
              el(
                "div",
                { className: "um-chip-row", role: "group", "aria-label": "مدت" },
                ...BAN_PRESETS.map((p) => {
                  const on = type === p.type && (p.type === "permanent" || hours === p.hours);
                  return el("button", { key: p.label, type: "button", className: "um-chip" + (on ? " is-on" : ""), "aria-pressed": on, onClick: () => { setType(p.type); setHours(p.hours || 24); } }, p.label);
                }),
              ),
            action === "message"
              ? u.jsx(Ms, { label: "متن پیام", rows: 4, maxLength: 2000, value: text, onChange: (e) => setText(e.target.value) })
              : action !== "reset_state" &&
                  u.jsx(Ke, { label: "دلیل (در ممیزی و پیام کاربر)", value: reason, onChange: (e) => setReason(e.target.value) }),
            action === "reset_state" && el("p", { className: "um-muted" }, "مرحله فعلی ربات پاک و کاربر از صف جستجو خارج می‌شود."),
          ),
    });
  }

  // ------------------------------------------------------------ screen ----
  return function UsersManagerScreen() {
    const { hasPermission } = Bt();
    const notice = ln();
    const location = Ma();
    const navigate = Yl();
    const initial = b.useMemo(() => new URLSearchParams(location.search), []);
    const [q, setQ] = b.useState(initial.get("q") || "");
    const [platform, setPlatform] = b.useState(["telegram", "bale"].includes(initial.get("platform")) ? initial.get("platform") : "all");
    const [status, setStatus] = b.useState(initial.get("status") || "all");
    const [ageGroup, setAgeGroup] = b.useState("all");
    const [gender, setGender] = b.useState("all");
    const [sort, setSort] = b.useState("id:desc");
    const [page, setPage] = b.useState(1);
    const [pageSize, setPageSize] = b.useState(50);
    const [rows, setRows] = b.useState([]);
    const [total, setTotal] = b.useState(0);
    const [busy, setBusy] = b.useState(true);
    const [error, setError] = b.useState("");
    const [summary, setSummary] = b.useState(null);
    const [selected, setSelected] = b.useState(() => new Set());
    const [openId, setOpenId] = b.useState(initial.get("focus") || null);
    const [bulk, setBulk] = b.useState(null);
    const [reloadKey, setReloadKey] = b.useState(0);
    const [quickBusy, setQuickBusy] = b.useState(null);
    const searchRef = b.useRef(null);
    const tableRef = b.useRef(null);
    const [sortBy, sortDir] = sort.split(":");
    const canView = hasPermission("users.view");

    // react to command-palette navigations (/users?focus=… / ?status=…)
    b.useEffect(() => {
      const p = new URLSearchParams(location.search);
      if (p.get("focus")) setOpenId(p.get("focus"));
      if (p.get("status")) setStatus(STATUS_OPTIONS.some(([v]) => v === p.get("status")) ? p.get("status") : "all");
      if (["telegram", "bale", "all"].includes(p.get("platform"))) setPlatform(p.get("platform"));
    }, [location.search]);

    const refresh = b.useCallback(() => setReloadKey((k) => k + 1), []);
    b.useEffect(() => {
      if (!canView) return;
      Te("/users/summary").then(setSummary).catch(() => {});
    }, [reloadKey, canView]);
    b.useEffect(() => setPage(1), [q, platform, status, ageGroup, gender, sort, pageSize]);
    b.useEffect(() => {
      if (!canView) return;
      const ctl = new AbortController();
      setBusy(true);
      setError("");
      const t = setTimeout(() => {
        Te("/users", {
          query: { q, platform, status, ageGroup, gender, sortBy, sortDir, page, pageSize },
          signal: ctl.signal,
        })
          .then((data) => {
            setRows(data);
            setTotal(data.total ?? data.length);
          })
          .catch((e) => {
            if (e.name !== "AbortError") setError(e.message);
          })
          .finally(() => {
            if (!ctl.signal.aborted) setBusy(false);
          });
      }, 300);
      return () => {
        clearTimeout(t);
        ctl.abort();
      };
    }, [q, platform, status, ageGroup, gender, sortBy, sortDir, page, pageSize, reloadKey, canView]);

    // "/" focuses the search box
    b.useEffect(() => {
      function onKey(e) {
        if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return;
        if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
      document.addEventListener("keydown", onKey);
      return () => document.removeEventListener("keydown", onKey);
    }, []);

    const closeDossier = b.useCallback(() => {
      setOpenId(null);
      const p = new URLSearchParams(window.location.search);
      if (p.has("focus")) {
        p.delete("focus");
        navigate({ pathname: "/users", search: p.toString() ? "?" + p.toString() : "" }, { replace: true });
      }
    }, []);
    const idx = rows.findIndex((r) => String(r.id) === String(openId));

    function toggle(id) {
      setSelected((s) => {
        const n = new Set(s);
        n.has(id) ? n.delete(id) : n.add(id);
        return n;
      });
    }
    const allOnPage = rows.length > 0 && rows.every((r) => selected.has(r.id));
    function toggleAll() {
      setSelected((s) => {
        const n = new Set(s);
        if (allOnPage) rows.forEach((r) => n.delete(r.id));
        else rows.forEach((r) => n.add(r.id));
        return n;
      });
    }

    async function quick(user, kind) {
      setQuickBusy(user.id + kind);
      try {
        if (kind === "coins") {
          await Te(`/users/${user.id}/coins`, { method: "POST", body: { amount: 50, reason: "هدیه سریع پشتیبانی" } });
          notice.success(`۵۰ سکه به ${user.displayName} اضافه شد`);
        } else if (kind === "unban") {
          await Te(`/users/${user.id}/ban`, { method: "POST", body: { action: "unban", reason: "رفع سریع از فهرست" } });
          notice.success(`مسدودیت ${user.displayName} برداشته شد`);
        } else if (kind === "ban") {
          await Te(`/users/${user.id}/ban`, { method: "POST", body: { action: "ban", type: "temporary", hours: 24, reason: "مسدودسازی سریع ۲۴ ساعته" } });
          notice.success(`${user.displayName} برای ۲۴ ساعت مسدود شد`);
        } else if (kind === "reset") {
          await Te(`/users/${user.id}/session-reset`, { method: "POST", body: { actions: ["reset_state"], reason: "بازنشانی سریع" } });
          notice.success(`وضعیت ربات ${user.displayName} بازنشانی شد`);
        }
        refresh();
      } catch (e) {
        notice.error("عملیات انجام نشد", e.message);
      } finally {
        setQuickBusy(null);
      }
    }

    async function exportCsv() {
      try {
        notice.info("در حال آماده‌سازی خروجی…");
        const all = [];
        for (let p = 1; p <= 20; p++) {
          const chunk = await Te("/users", { query: { q, platform, status, ageGroup, gender, sortBy, sortDir, page: p, pageSize: 100 } });
          all.push(...chunk);
          if (chunk.length < 100) break;
        }
        const cols = ["id", "publicId", "displayName", "username", "platform", "platformUserId", "gender", "age", "status", "coinBalance", "totalChats", "totalMessages", "reportsReceived", "inChat", "vipActive", "registeredAt", "lastSeenAt"];
        const esc = (v) => {
          const s = v === null || v === undefined ? "" : String(v);
          const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s; // CSV formula-injection guard
          return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
        };
        const csv = "\ufeff" + [cols.join(","), ...all.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
        const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = `hamchat-users-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        notice.success(`${num(all.length)} کاربر خروجی گرفته شد`);
      } catch (e) {
        notice.error("خروجی ناموفق بود", e.message);
      }
    }

    function onRowKey(e, r, i) {
      if (e.target !== e.currentTarget) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        setOpenId(r.id);
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const next = tableRef.current?.querySelectorAll("tbody tr")[i + (e.key === "ArrowDown" ? 1 : -1)];
        next?.focus();
      } else if (e.key.toLowerCase() === "x" || e.key === "ط") {
        e.preventDefault();
        toggle(r.id);
      }
    }

    if (!canView) return el("p", { role: "alert", className: "um-error" }, "دسترسی مشاهده کاربران لازم است.");

    const pages = Math.max(1, Math.ceil(total / pageSize));
    const ids = [...selected];
    const filtersActive = q || platform !== "all" || status !== "all" || ageGroup !== "all" || gender !== "all";
    const select = (label, value, onChange, opts) =>
      u.jsx(Xt, {
        label,
        value,
        onChange: (e) => onChange(e.target.value),
        children: opts.map(([v, l]) => el("option", { key: v, value: v }, l)),
      });

    return el(
      "div",
      { className: "um-root" },
      el(
        "div",
        { className: "um-header" },
        el(
          "div",
          null,
          el("h1", { className: "um-title" }, "مدیریت کاربران"),
          el("p", { className: "um-subtitle" }, "جستجو، فیلتر و اقدام سریع روی کاربران تلگرام و بله. کلید ", el("kbd", { className: "a11y-kbd" }, "/"), " برای جستجو و ", el("kbd", { className: "a11y-kbd" }, "?"), " برای راهنمای میانبرها."),
        ),
        el(
          "div",
          { className: "um-row-actions" },
          u.jsx(Ae, { size: "sm", variant: "secondary", onClick: refresh, loading: busy, children: "↻ به‌روزرسانی" }),
          u.jsx(Ae, { size: "sm", variant: "outline", onClick: exportCsv, children: "⬇ خروجی CSV" }),
        ),
      ),
      // segment cards
      el(
        "div",
        { className: "um-segments", role: "group", "aria-label": "دسته‌بندی سریع کاربران" },
        ...SEGMENTS.map((s) =>
          el(
            "button",
            {
              key: s.value,
              type: "button",
              className: `um-seg tone-${s.tone}` + (status === s.value ? " is-on" : ""),
              "aria-pressed": status === s.value,
              onClick: () => setStatus(status === s.value && s.value !== "all" ? "all" : s.value),
            },
            el("span", { className: "um-seg-value" }, summary ? num(summary[s.key]) : "…"),
            el("span", { className: "um-seg-label" }, s.label),
          ),
        ),
      ),
      // filters
      el(
        "form",
        { className: "um-filters", role: "search", "aria-label": "فیلتر کاربران", onSubmit: (e) => e.preventDefault() },
        el(
          "div",
          { className: "um-search" },
          el("label", { htmlFor: "um-search-input", className: "um-search-label" }, "جستجو"),
          el("input", {
            id: "um-search-input",
            ref: searchRef,
            type: "search",
            role: "searchbox",
            "aria-label": "جستجوی کاربران",
            "aria-describedby": "um-search-hint",
            "aria-keyshortcuts": "/",
            autoComplete: "off",
            className: "um-search-input",
            placeholder: "نام، @نام‌کاربری، شناسه عمومی، آیدی عددی، شهر یا بیو…",
            value: q,
            onChange: (e) => setQ(e.target.value),
            onKeyDown: (e) => {
              if (e.key === "Escape" && q) {
                e.preventDefault();
                e.stopPropagation();
                setQ("");
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                tableRef.current?.querySelector("tbody tr")?.focus();
              }
            },
          }),
          el("span", { id: "um-search-hint", className: "a11y-sr-only" }, "اعداد فارسی پشتیبانی می‌شوند. با فلش پایین به نتایج بروید."),
        ),
        select("پلتفرم", platform, setPlatform, [["all", "همه"], ["telegram", "تلگرام"], ["bale", "بله"]]),
        select("وضعیت", status, setStatus, STATUS_OPTIONS),
        select("رده سنی", ageGroup, setAgeGroup, [["all", "همه"], ["13-17", "۱۳ تا ۱۷"], ["18-60", "۱۸ به بالا"], ["incomplete", "ثبت‌نام ناقص"]]),
        select("جنسیت", gender, setGender, [["all", "همه"], ["male", "پسر"], ["female", "دختر"]]),
        select("مرتب‌سازی", sort, setSort, SORT_OPTIONS),
        filtersActive &&
          u.jsx(Ae, {
            size: "sm",
            variant: "ghost",
            className: "um-reset",
            onClick: () => {
              setQ("");
              setPlatform("all");
              setStatus("all");
              setAgeGroup("all");
              setGender("all");
            },
            children: "✕ پاک کردن فیلترها",
          }),
      ),
      el(
        "p",
        { className: "um-count", role: "status", "aria-live": "polite" },
        busy ? "در حال جستجو…" : `${num(total)} کاربر یافت شد` + (pages > 1 ? ` · صفحه ${num(page)} از ${num(pages)}` : ""),
      ),
      error && el("p", { role: "alert", className: "um-error" }, error, " ", u.jsx(Ae, { size: "xs", onClick: refresh, children: "تلاش مجدد" })),
      // bulk toolbar
      ids.length > 0 &&
        el(
          "div",
          { className: "um-bulkbar", role: "toolbar", "aria-label": "عملیات گروهی" },
          el("strong", null, `${num(ids.length)} کاربر انتخاب شده`),
          hasPermission("users.coins") && u.jsx(Ae, { size: "xs", variant: "secondary", onClick: () => setBulk("coins"), children: "🪙 افزودن سکه" }),
          hasPermission("users.coins") && u.jsx(Ae, { size: "xs", variant: "secondary", onClick: () => setBulk("coins_minus"), children: "➖ کسر سکه" }),
          (hasPermission("users.edit") || hasPermission("support.reply")) && u.jsx(Ae, { size: "xs", variant: "secondary", onClick: () => setBulk("message"), children: "📩 پیام" }),
          hasPermission("users.edit") && u.jsx(Ae, { size: "xs", variant: "secondary", onClick: () => setBulk("reset_state"), children: "♻️ بازنشانی ربات" }),
          hasPermission("users.ban") && u.jsx(Ae, { size: "xs", variant: "danger", onClick: () => setBulk("ban"), children: "⛔ مسدودسازی" }),
          hasPermission("users.ban") && u.jsx(Ae, { size: "xs", variant: "success", onClick: () => setBulk("unban"), children: "✅ رفع مسدودیت" }),
          u.jsx(Ae, { size: "xs", variant: "ghost", onClick: () => setSelected(new Set()), children: "لغو انتخاب" }),
        ),
      // table
      !busy && rows.length === 0 && !error
        ? el("div", { className: "um-empty" }, el("p", null, "کاربری با این فیلترها پیدا نشد."), filtersActive && el("p", { className: "um-muted" }, "فیلترها را تغییر دهید یا پاک کنید."))
        : el(
            "div",
            { className: "um-table-wrap", ref: tableRef },
            el(
              "table",
              { className: "um-table", "aria-busy": busy, "aria-rowcount": total },
              el("caption", { className: "a11y-sr-only" }, "فهرست کاربران. برای باز کردن پرونده روی ردیف Enter بزنید؛ کلید X ردیف را انتخاب می‌کند."),
              el(
                "thead",
                null,
                el(
                  "tr",
                  null,
                  el(
                    "th",
                    { scope: "col", className: "um-col-check" },
                    el("input", { type: "checkbox", checked: allOnPage, onChange: toggleAll, "aria-label": "انتخاب همه کاربران این صفحه" }),
                  ),
                  el("th", { scope: "col", "aria-sort": sortBy === "name" ? "ascending" : "none" }, "کاربر"),
                  el("th", { scope: "col" }, "وضعیت"),
                  el("th", { scope: "col", className: "um-hide-sm" }, "سن / جنسیت"),
                  el("th", { scope: "col", className: "um-hide-sm", "aria-sort": sortBy === "coins" ? (sortDir === "asc" ? "ascending" : "descending") : "none" }, "سکه"),
                  el("th", { scope: "col", className: "um-hide-md", "aria-sort": sortBy === "chats" ? "descending" : "none" }, "گفتگو / پیام"),
                  el("th", { scope: "col", className: "um-hide-md", "aria-sort": sortBy === "lastSeen" ? "descending" : "none" }, "آخرین فعالیت"),
                  el("th", { scope: "col", className: "um-col-actions" }, el("span", { className: "a11y-sr-only" }, "اقدامات سریع"), el("span", { "aria-hidden": true }, "اقدام")),
                ),
              ),
              el(
                "tbody",
                null,
                ...rows.map((r, i) =>
                  el(
                    "tr",
                    {
                      key: r.id,
                      tabIndex: 0,
                      "aria-selected": selected.has(r.id),
                      className: "um-row" + (selected.has(r.id) ? " is-selected" : "") + (String(openId) === String(r.id) ? " is-open" : ""),
                      onClick: () => setOpenId(r.id),
                      onKeyDown: (e) => onRowKey(e, r, i),
                    },
                    el(
                      "td",
                      { className: "um-col-check", onClick: (e) => e.stopPropagation() },
                      el("input", { type: "checkbox", checked: selected.has(r.id), onChange: () => toggle(r.id), "aria-label": `انتخاب ${r.displayName}` }),
                    ),
                    el(
                      "td",
                      { className: "um-col-user" },
                      el(
                        "div",
                        { className: "um-user-cell" },
                        el("span", { className: "um-avatar sm", "aria-hidden": true }, (r.displayName || "؟").slice(0, 1)),
                        el(
                          "div",
                          { className: "um-user-text" },
                          el("span", { className: "um-name" }, r.displayName),
                          el("span", { className: "um-sub", dir: "ltr" }, r.publicId + (r.username ? " · @" + r.username : "")),
                        ),
                      ),
                    ),
                    el("td", null, el("span", { className: "um-platform" }, u.jsx(sr, { platform: r.platform })), u.jsx(StatusBadges, { user: r, compact: true })),
                    el("td", { className: "um-hide-sm" }, r.ageGroup === "incomplete" ? "—" : `${num(r.age)} · ${genderFa(r.gender)}`),
                    el("td", { className: "um-hide-sm um-num" }, num(r.coinBalance)),
                    el("td", { className: "um-hide-md um-num" }, `${num(r.totalChats)} / ${num(r.totalMessages)}`),
                    el("td", { className: "um-hide-md" }, ago(r.lastSeenAt)),
                    el(
                      "td",
                      { className: "um-col-actions", onClick: (e) => e.stopPropagation() },
                      el(
                        "div",
                        { className: "um-quick" },
                        el("button", { type: "button", className: "um-qbtn", onClick: () => setOpenId(r.id), "aria-label": `پرونده کامل ${r.displayName}`, title: "پرونده کامل" }, ico("open", "👁")),
                        hasPermission("users.coins") &&
                          el("button", { type: "button", className: "um-qbtn", disabled: quickBusy === r.id + "coins", onClick: () => quick(r, "coins"), "aria-label": `افزودن ۵۰ سکه به ${r.displayName}`, title: "+۵۰ سکه" }, ico("coins", "🪙")),
                        hasPermission("users.edit") && r.botStep &&
                          el("button", { type: "button", className: "um-qbtn", disabled: quickBusy === r.id + "reset", onClick: () => quick(r, "reset"), "aria-label": `بازنشانی وضعیت ربات ${r.displayName}`, title: "بازنشانی مرحله ربات" }, ico("reset", "↺")),
                        hasPermission("users.ban") &&
                          (r.status === "temp_banned" || r.status === "perm_banned"
                            ? el("button", { type: "button", className: "um-qbtn", disabled: quickBusy === r.id + "unban", onClick: () => quick(r, "unban"), "aria-label": `رفع مسدودیت ${r.displayName}`, title: "رفع مسدودیت" }, ico("check", "✓"))
                            : el("button", { type: "button", className: "um-qbtn danger", disabled: quickBusy === r.id + "ban", onClick: () => quick(r, "ban"), "aria-label": `مسدودسازی ۲۴ ساعته ${r.displayName}`, title: "مسدودسازی ۲۴ ساعته" }, ico("ban", "⛔"))),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
      // pagination
      (pages > 1 || total > 25) &&
        el(
          "nav",
          { className: "um-pager", "aria-label": "صفحه‌بندی کاربران" },
          u.jsx(Ae, { size: "xs", variant: "secondary", disabled: page <= 1, onClick: () => setPage(1), "aria-label": "صفحه اول", children: "«" }),
          u.jsx(Ae, { size: "xs", variant: "secondary", disabled: page <= 1, onClick: () => setPage((p) => p - 1), children: "قبلی" }),
          el("span", { className: "um-pager-text", "aria-current": "page" }, `صفحه ${num(page)} از ${num(pages)}`),
          u.jsx(Ae, { size: "xs", variant: "secondary", disabled: page >= pages, onClick: () => setPage((p) => p + 1), children: "بعدی" }),
          u.jsx(Ae, { size: "xs", variant: "secondary", disabled: page >= pages, onClick: () => setPage(pages), "aria-label": "صفحه آخر", children: "»" }),
          el(
            "label",
            { className: "um-pager-size" },
            el("span", { "aria-hidden": true }, "تعداد در صفحه "),
            el(
              "select",
              { value: pageSize, "aria-label": "تعداد کاربر در هر صفحه", onChange: (e) => setPageSize(Number(e.target.value)) },
              ...[25, 50, 100].map((n) => el("option", { key: n, value: n }, num(n))),
            ),
          ),
        ),
      openId &&
        u.jsx(Dossier, {
          key: "dossier",
          userId: openId,
          onClose: closeDossier,
          hasPrev: idx > 0,
          hasNext: idx >= 0 && idx < rows.length - 1,
          onPrev: () => idx > 0 && setOpenId(rows[idx - 1].id),
          onNext: () => idx >= 0 && idx < rows.length - 1 && setOpenId(rows[idx + 1].id),
          onChanged: refresh,
          openUser: (id) => setOpenId(String(id)),
        }),
      u.jsx(BulkDialog, {
        open: !!bulk,
        action: bulk,
        ids,
        onClose: () => setBulk(null),
        onDone: () => {
          refresh();
        },
      }),
    );
  };
}
