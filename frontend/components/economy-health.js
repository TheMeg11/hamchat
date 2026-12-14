// Owner-only, read-only audit surface. All totals come from the full dataset.
export function createEconomyHealthScreen({ b, u, Te, Bt }) {
  const el = (tag, props, ...children) =>
    u.jsx(tag, {
      ...props,
      ...(children.length
        ? { children: children.length === 1 ? children[0] : children }
        : {}),
    });
  const num = (n) => new Intl.NumberFormat("fa-IR").format(n ?? 0);
  return function EconomyHealthScreen() {
    const { isOwner } = Bt();
    const [filters, setFilters] = b.useState({
      dateFrom: "",
      dateTo: "",
      platform: "",
      kind: "",
      userId: "",
    });
    const [page, setPage] = b.useState(1),
      [data, setData] = b.useState(null),
      [error, setError] = b.useState(""),
      [busy, setBusy] = b.useState(false),
      [reload, setReload] = b.useState(0);
    b.useEffect(() => {
      if (!isOwner) return;
      let active = true;
      setBusy(true);
      const query = {
        page,
        pageSize: 50,
        ...Object.fromEntries(
          Object.entries(filters).filter(([, v]) => v !== ""),
        ),
      };
      const timer = setTimeout(
        () =>
          Te("/economy/health", { query })
            .then((d) => {
              if (active) {
                setData(d);
                setError("");
              }
            })
            .catch((e) => {
              if (active) setError(e.message);
            })
            .finally(() => {
              if (active) setBusy(false);
            }),
        300,
      );
      return () => {
        active = false;
        clearTimeout(timer);
      };
    }, [isOwner, filters, page, reload]);
    if (!isOwner) return el("p", null, "این بخش مخصوص سوپرادمین است.");
    const table = (title, rows, cols) =>
      el(
        "section",
        { className: "um-section" },
        el("h2", { className: "um-section-title" }, title),
        el(
          "div",
          { style: { overflowX: "auto" } },
          el(
            "table",
            { className: "um-table" },
            el(
              "thead",
              null,
              el(
                "tr",
                null,
                ...cols.map(([k, label]) =>
                  el("th", { key: k, scope: "col" }, label),
                ),
              ),
            ),
            el(
              "tbody",
              null,
              ...rows.map((r, i) =>
                el(
                  "tr",
                  { key: i },
                  ...cols.map(([k]) =>
                    el(
                      "td",
                      { key: k },
                      typeof r[k] === "number"
                        ? num(r[k])
                        : String(r[k] ?? "—"),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    const field = (key, label, type = "text", options = null) =>
      el(
        "label",
        null,
        label,
        options
          ? el(
              "select",
              {
                value: filters[key],
                onChange: (e) => {
                  setFilters({ ...filters, [key]: e.target.value });
                  setPage(1);
                },
                className: "um-input",
              },
              ...options.map(([v, l]) => el("option", { key: v, value: v }, l)),
            )
          : el("input", {
              type,
              value: filters[key],
              className: "um-input",
              onChange: (e) => {
                setFilters({ ...filters, [key]: e.target.value });
                setPage(1);
              },
            }),
      );
    function csv() {
      const rows = data.transactions;
      const keys = [
        "id",
        "userId",
        "type",
        "amount",
        "balanceAfter",
        "reference",
        "createdAt",
      ];
      const escape = (x) =>
        '"' +
        String(x ?? "")
          .replace(/^[=+@-]/, "' $&")
          .replaceAll('"', '""') +
        '"';
      const blob = new Blob(
        [
          "\ufeff" +
            [keys, ...rows.map((r) => keys.map((k) => r[k]))]
              .map((r) => r.map(escape).join(","))
              .join("\r\n"),
        ],
        { type: "text/csv;charset=utf-8" },
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "economy-ledger-page.csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    return el(
      "div",
      { className: "um-stack", dir: "rtl" },
      el("h1", { className: "um-section-title" }, "📊 سلامت اقتصادی ربات"),
      el(
        "p",
        { className: "um-muted" },
        "حسابرسی فقط‌خواندنی؛ هشدارها نشانه بررسی‌اند، نه اثبات نشتی. مبالغ سکه و پول واقعی جدا هستند.",
      ),
      el(
        "div",
        { className: "um-toolbar" },
        field("dateFrom", "از تاریخ (UTC)", "date"),
        field("dateTo", "تا تاریخ (UTC)", "date"),
        field("platform", "پلتفرم", "text", [
          ["", "همه"],
          ["telegram", "تلگرام"],
          ["bale", "بله"],
        ]),
        field("kind", "نوع تراکنش (کد)"),
        field("userId", "شناسه داخلی کاربر", "number"),
        el(
          "button",
          { onClick: () => setReload(reload + 1), disabled: busy },
          busy ? "در حال بررسی…" : "به‌روزرسانی",
        ),
      ),
      error && el("p", { role: "alert" }, error),
      data &&
        el(
          "div",
          { className: "um-stack" },
          el(
            "div",
            { className: "um-toolbar" },
            ...[
              ["walletCoins", "کل سکه کیف پول‌ها (اکنون)"],
              ["inflow", "ورودی دوره"],
              ["outflow", "خروجی دوره"],
              ["net", "خالص دوره"],
              ["transactions", "تعداد تراکنش"],
              ["activeUsers", "کاربران دارای تراکنش"],
            ].map(([k, label]) =>
              el(
                "section",
                { key: k, className: "um-section" },
                el("h3", null, label),
                el("strong", null, num(data.totals[k])),
              ),
            ),
          ),
          el(
            "section",
            { className: "um-section" },
            el(
              "h2",
              { className: "um-section-title" },
              "🔎 کنترل‌های تمام‌زمان",
            ),
            ...Object.entries({
              negativeWallets: "کیف پول منفی",
              walletMismatches: "مغایرت موجودی با آخرین سند",
              ledgerChainBreaks: "شکست زنجیره موجودی",
              unverifiedOpeningBalances: "موجودی بدون سابقه قابل راستی‌آزمایی",
            }).map(([k, label]) =>
              el(
                "p",
                {
                  key: k,
                  style: { color: data.checks[k] ? "#f1c27a" : "#86dcb8" },
                },
                label + ": " + num(data.checks[k]),
              ),
            ),
            el(
              "p",
              { className: "um-muted" },
              data.checks.walletMismatches
                ? "پیشنهاد: پیش از افزایش پاداش‌ها، مغایرت‌های زیر را بررسی کنید."
                : "مغایرتی در آخرین سند کیف پول پیدا نشد؛ این به‌تنهایی تضمین نبود سوءاستفاده نیست.",
            ),
          ),
          table("تفکیک قابلیت‌ها و انواع تراکنش", data.groups, [
            ["type", "نوع"],
            ["count", "تعداد"],
            ["inflow", "ورودی سکه"],
            ["outflow", "خروجی سکه"],
            ["net", "خالص"],
          ]),
          table("روند روزانه", data.daily, [
            ["day", "روز UTC"],
            ["count", "تعداد"],
            ["inflow", "ورودی"],
            ["outflow", "خروجی"],
          ]),
          table(
            "پرداخت‌ها — مبالغ ذخیره‌شده؛ IRR ریال، XTR استارز",
            data.payments,
            [
              ["currency", "ارز"],
              ["status", "وضعیت"],
              ["count", "تعداد"],
              ["amount", "مبلغ (واحد همان ارز)"],
            ],
          ),
          table("۲۰ کاربر با بیشترین ورودی سکه", data.topUsers, [
            ["userId", "شناسه داخلی"],
            ["count", "تراکنش"],
            ["inflow", "ورودی"],
            ["outflow", "خروجی"],
          ]),
          table("مغایرت کیف پول (حداکثر ۱۰۰ مورد)", data.checks.mismatches, [
            ["userId", "کاربر"],
            ["name", "نام"],
            ["wallet", "کیف پول"],
            ["ledgerBalance", "آخرین سند"],
          ]),
          table("شکست زنجیره — ۱۰۰ مورد اخیر", data.checks.chainBreakDetails, [
            ["transactionId", "سند"],
            ["userId", "کاربر"],
            ["previous", "مانده قبلی"],
            ["amount", "تغییر"],
            ["balanceAfter", "مانده بعد"],
          ]),
          table(
            "مراجع تکراری — حداکثر ۱۰۰ گروه؛ ممکن است مشروع باشند",
            data.checks.repeatedReferences,
            [
              ["userId", "کاربر"],
              ["type", "نوع"],
              ["reference", "مرجع"],
              ["count", "تعداد"],
            ],
          ),
          el(
            "a",
            {
              href:
                "/api/admin/v1/economy/ledger.csv?" +
                new URLSearchParams(
                  Object.fromEntries(
                    Object.entries(filters).filter(([, v]) => v !== ""),
                  ),
                ),
              download: true,
            },
            "⬇ دریافت CSV همه تراکنش‌های این فیلتر",
          ),
          table("دفتر تراکنش‌ها", data.transactions, [
            ["id", "سند"],
            ["userId", "کاربر"],
            ["type", "نوع"],
            ["amount", "سکه"],
            ["balanceAfter", "مانده"],
            ["reference", "مرجع"],
            ["createdAt", "زمان UTC"],
          ]),
          el(
            "div",
            { className: "um-toolbar" },
            el(
              "button",
              { disabled: page <= 1 || busy, onClick: () => setPage(page - 1) },
              "قبلی",
            ),
            el(
              "span",
              null,
              `صفحه ${num(page)} از ${num(Math.max(1, Math.ceil(data.total / 50)))}`,
            ),
            el(
              "button",
              {
                disabled: page * 50 >= data.total || busy,
                onClick: () => setPage(page + 1),
              },
              "بعدی",
            ),
            el("button", { onClick: csv, disabled: busy }, "CSV صفحه فعلی"),
          ),
          el(
            "section",
            { className: "um-section" },
            el("h2", null, "تنظیمات فعلی اقتصاد"),
            el(
              "pre",
              { dir: "ltr", style: { whiteSpace: "pre-wrap" } },
              JSON.stringify(data.config, null, 2),
            ),
            el("a", { href: "/economy" }, "تغییر تنظیمات اقتصاد"),
            " · ",
            el("a", { href: "/finance-report" }, "گزارش مالی"),
            " · ",
            el("a", { href: "/monetization" }, "قیمت امکانات"),
          ),
          ...data.notes.map((n, i) =>
            el("p", { key: i, className: "um-muted" }, n),
          ),
        ),
    );
  };
}
