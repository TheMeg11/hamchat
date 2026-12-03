// v2.10: referral earnings & cash-out requests («درآمد دعوت و برداشت‌ها»).
// Real API data only. Full card/IBAN is revealed on demand (audited server-side).
export function createReferralEarningsScreen({ b, u, Te, Ke, Ae, ln, Bt, fe, xr, Ms, ve }) {
  const el = (type, props, ...children) =>
    u.jsx(type, {
      ...props,
      ...(children.length ? { children: children.length === 1 ? children[0] : children } : {}),
    });
  const num = (n) => ve(Number(n || 0));
  const STATUS = {
    pending: ["در انتظار بررسی", "amber"],
    paid: ["پرداخت شد", "mint"],
    rejected: ["رد شد", "rose"],
    cancelled: ["لغو کاربر", "neutral"],
  };
  const FILTERS = [
    ["pending", "در انتظار"],
    ["paid", "پرداخت‌شده"],
    ["rejected", "ردشده"],
    ["cancelled", "لغوشده"],
    ["all", "همه"],
  ];
  const when = (iso) => (iso ? new Date(iso).toLocaleString("fa-IR", { dateStyle: "medium", timeStyle: "short" }) : "—");

  return function ReferralEarningsScreen() {
    const { hasPermission } = Bt(),
      notice = ln();
    const [filter, setFilter] = b.useState("pending");
    const [data, setData] = b.useState(null);
    const [error, setError] = b.useState("");
    const [busy, setBusy] = b.useState(false);
    const [dialog, setDialog] = b.useState(null); // {req, status}
    const [note, setNote] = b.useState("");
    const [tracking, setTracking] = b.useState("");
    const [revealed, setRevealed] = b.useState({});

    async function load(f = filter) {
      try {
        setData(await Te("/referral-earnings", { query: { status: f } }));
        setError("");
      } catch (e) {
        setError(e.message);
      }
    }
    b.useEffect(() => {
      if (hasPermission("withdrawals.manage")) load(filter);
    }, [hasPermission, filter]);

    async function reveal(r) {
      try {
        const d = await Te(`/withdrawals/${r.id}/destination`);
        setRevealed((x) => ({ ...x, [r.id]: d.destination }));
      } catch (e) {
        notice.error("نمایش شماره انجام نشد", e.message);
      }
    }
    async function copy(text) {
      try {
        await navigator.clipboard.writeText(text);
        notice.success("کپی شد");
      } catch {
        notice.error("کپی انجام نشد");
      }
    }
    async function decide() {
      if (!dialog || busy) return;
      if (dialog.status === "rejected" && !note.trim()) {
        notice.warning("دلیل رد را بنویسید (برای کاربر ارسال می‌شود)");
        return;
      }
      setBusy(true);
      try {
        await Te(`/withdrawals/${dialog.req.id}/decide`, {
          method: "POST",
          body: { status: dialog.status, note: note.trim(), trackingCode: tracking.trim() },
        });
        notice.success(dialog.status === "paid" ? "به‌عنوان پرداخت‌شده ثبت شد و به کاربر خبر داده شد" : "درخواست رد شد و مبلغ به کیف کاربر برگشت");
        setDialog(null);
        await load();
      } catch (e) {
        notice.error("ثبت نتیجه انجام نشد", e.message);
      } finally {
        setBusy(false);
      }
    }

    if (!hasPermission("withdrawals.manage"))
      return el("p", { role: "alert", className: "um-muted" }, "دسترسی «بررسی و پرداخت برداشت‌های درآمد دعوت» لازم است.");

    const sm = data?.summary;
    const stat = (label, value, tone) =>
      el("div", { className: "um-stat" + (tone ? " tone-" + tone : "") }, el("span", { className: "um-stat-label" }, label), el("span", { className: "um-stat-value" }, value));

    return el(
      "div",
      { className: "um-stack rw-screen" },
      el("h1", { className: "text-xl font-bold" }, "درآمد دعوت و درخواست‌های برداشت"),
      el(
        "p",
        { className: "um-muted" },
        sm
          ? `هر کاربر ${num(sm.percent)}٪ از خریدهای واقعی (تومان بله / استارز تلگرام) دوستانی که دعوت کرده را برای همیشه دریافت می‌کند. حداقل برداشت ${num(sm.minWithdraw)} تومان است (قابل تغییر در «اقتصاد و کیف‌پول‌ها»). واریز را دستی انجام دهید و سپس «پرداخت شد» را بزنید؛ با «رد»، مبلغ به درآمد کاربر برمی‌گردد.`
          : "در حال بارگذاری…",
      ),
      error && el("p", { role: "alert", className: "rw-error" }, error),
      sm &&
        el(
          "div",
          { className: "um-stat-grid" },
          stat("در انتظار پرداخت", `${num(sm.pending.count)} مورد · ${num(sm.pending.amount)} ت`, sm.pending.count ? "amber" : ""),
          stat("پرداخت‌شده", `${num(sm.paid.count)} مورد · ${num(sm.paid.amount)} ت`),
          stat("کل پورسانت ثبت‌شده", `${num(sm.commissionTotal)} ت`),
          stat("کسر به‌خاطر استرداد", `${num(sm.reversalTotal)} ت`, sm.reversalTotal ? "rose" : ""),
          stat("تبدیل‌شده به سکه", `${num(sm.convertedTotal)} ت`),
          stat("مانده قابل برداشت کاربران", `${num(sm.outstanding)} ت`),
        ),
      el(
        "div",
        { className: "um-chip-row", role: "group", "aria-label": "فیلتر وضعیت" },
        ...FILTERS.map(([v, label]) =>
          el("button", { key: v, type: "button", className: "um-chip" + (filter === v ? " is-on" : ""), "aria-pressed": filter === v, onClick: () => setFilter(v) }, label),
        ),
      ),
      data &&
        (data.requests.length === 0
          ? el("p", { className: "um-muted" }, "درخواستی با این وضعیت وجود ندارد.")
          : el(
              "div",
              { className: "um-table-wrap" },
              el(
                "table",
                { className: "um-table" },
                el(
                  "thead",
                  null,
                  el("tr", null, ...["#", "کاربر", "مبلغ (تومان)", "مقصد", "صاحب حساب", "وضعیت", "تاریخ", "اقدام"].map((h) => el("th", { key: h, scope: "col" }, h))),
                ),
                el(
                  "tbody",
                  null,
                  ...data.requests.map((r) =>
                    el(
                      "tr",
                      { key: r.id, "data-testid": "rw-row" },
                      el("td", null, num(r.id)),
                      el("td", null, `${r.userName} `, el("code", { dir: "ltr" }, r.userPublicId)),
                      el("td", { className: "rw-amount" }, num(r.amount)),
                      el(
                        "td",
                        null,
                        el("span", { className: "rw-method" }, r.method === "card" ? "کارت" : "شبا"),
                        " ",
                        el("code", { dir: "ltr" }, revealed[r.id] || r.destinationMask),
                        " ",
                        revealed[r.id]
                          ? el("button", { type: "button", className: "um-link", onClick: () => copy(revealed[r.id]) }, "کپی")
                          : el("button", { type: "button", className: "um-link", onClick: () => reveal(r) }, "نمایش کامل"),
                      ),
                      el("td", null, r.holderName),
                      el(
                        "td",
                        null,
                        u.jsx(fe, { tone: (STATUS[r.status] || [])[1] || "neutral", children: (STATUS[r.status] || [r.status])[0] }),
                        r.trackingCode && el("div", { className: "um-muted" }, "پیگیری: ", el("code", { dir: "ltr" }, r.trackingCode)),
                        r.adminNote && el("div", { className: "um-muted" }, r.adminNote),
                      ),
                      el("td", null, when(r.createdAt), r.decidedAt && el("div", { className: "um-muted" }, `بررسی: ${when(r.decidedAt)} · ${r.decidedBy}`)),
                      el(
                        "td",
                        null,
                        r.status === "pending" &&
                          el(
                            "div",
                            { className: "um-row-actions" },
                            u.jsx(Ae, { size: "xs", variant: "primary", disabled: busy, onClick: () => { setNote(""); setTracking(""); setDialog({ req: r, status: "paid" }); }, children: "پرداخت شد" }),
                            u.jsx(Ae, { size: "xs", variant: "outline", disabled: busy, onClick: () => { setNote(""); setTracking(""); setDialog({ req: r, status: "rejected" }); }, children: "رد" }),
                          ),
                      ),
                    ),
                  ),
                ),
              ),
            )),
      data?.topEarners?.length > 0 &&
        el(
          "section",
          { className: "um-section", "aria-label": "پردرآمدترین دعوت‌کننده‌ها" },
          el("h4", { className: "um-section-title" }, "پردرآمدترین دعوت‌کننده‌ها"),
          ...data.topEarners.map((t, i) =>
            el("p", { key: t.id, className: "rw-top" }, `${num(i + 1)}. ${t.name} (${t.publicId}) — مجموع ${num(t.earned)} ت · مانده ${num(t.balance)} ت · ${num(t.referrals)} دعوت موفق`),
          ),
        ),
      dialog &&
        u.jsx(xr, {
          open: true,
          onClose: () => setDialog(null),
          size: "sm",
          title: dialog.status === "paid" ? "ثبت پرداخت برداشت" : "رد درخواست برداشت",
          description: `${dialog.req.userName} · ${num(dialog.req.amount)} تومان · ${dialog.req.destinationMask}`,
          footer: u.jsxs(u.Fragment, {
            children: [
              u.jsx(Ae, { variant: "ghost", onClick: () => setDialog(null), children: "انصراف" }),
              u.jsx(Ae, { variant: dialog.status === "paid" ? "primary" : "danger", loading: busy, onClick: decide, children: dialog.status === "paid" ? "تأیید پرداخت" : "رد و برگشت مبلغ" }),
            ],
          }),
          children: el(
            "div",
            { className: "um-stack" },
            dialog.status === "paid" &&
              u.jsx(Ke, { label: "کد پیگیری واریز (اختیاری)", value: tracking, maxLength: 64, onChange: (e) => setTracking(e.target.value) }),
            u.jsx(Ms, {
              label: dialog.status === "paid" ? "یادداشت (اختیاری)" : "دلیل رد (برای کاربر ارسال می‌شود)",
              rows: 3,
              maxLength: 300,
              value: note,
              onChange: (e) => setNote(e.target.value),
            }),
          ),
        }),
    );
  };
}
