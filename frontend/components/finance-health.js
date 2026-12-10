// Overhaul 2026-12-09 (spec §36): financial reporting and health dashboard.
// Real API data only. Stars and Toman/IRR are ALWAYS shown separately — the
// panel never combines currencies and never treats coin rates as FX.

export function createFinanceReportScreen({ b, u, Te, Ke, Ae, ln, Bt, fe, ve }) {
  const el = (type, props, ...children) =>
    u.jsx(type, {
      ...props,
      ...(children.length ? { children: children.length === 1 ? children[0] : children } : {}),
    });
  const num = (n) => ve(Number(n || 0));

  return function FinanceReportScreen() {
    const { hasPermission } = Bt();
    const notice = ln();
    const [dateFrom, setDateFrom] = b.useState("");
    const [dateTo, setDateTo] = b.useState("");
    const [category, setCategory] = b.useState("");
    const [data, setData] = b.useState(null);
    const [error, setError] = b.useState("");
    const [busy, setBusy] = b.useState(false);

    async function load() {
      setBusy(true);
      try {
        const q = {};
        if (dateFrom) q.dateFrom = dateFrom;
        if (dateTo) q.dateTo = dateTo;
        if (category) q.category = category;
        setData(await Te("/finance/report", { query: q }));
        setError("");
      } catch (e) {
        setError(e.message);
      } finally {
        setBusy(false);
      }
    }
    b.useEffect(() => {
      if (hasPermission("payments.view")) load();
    }, []);

    const groups = (data && data.groups) || [];
    const stars = groups.filter((g) => g.currency === "XTR");
    const toman = groups.filter((g) => g.currency === "IRR");

    function table(rows, title, unit) {
      return el(
        "section",
        { className: "um-stack" },
        el("h3", { className: "um-section-title" }, title),
        rows.length === 0
          ? el("p", { className: "um-muted" }, "در این بازه پرداختی ثبت نشده است.")
          : el(
              "table",
              { className: "um-table" },
              el(
                "thead",
                null,
                el(
                  "tr",
                  null,
                  el("th", { scope: "col" }, "دسته"),
                  el("th", { scope: "col" }, `پرداخت‌شده (${unit})`),
                  el("th", { scope: "col" }, `استردادشده (${unit})`),
                  el("th", { scope: "col" }, `خالص (${unit})`),
                  el("th", { scope: "col" }, "تعداد"),
                ),
              ),
              el(
                "tbody",
                null,
                ...rows.map((g) =>
                  el(
                    "tr",
                    { key: g.category },
                    el("td", null, g.category),
                    el("td", null, g.display.paid),
                    el("td", null, g.refundedAmount ? g.display.unit === "Stars" ? `⭐ ${num(g.refundedAmount)}` : `${num(g.refundedAmount / 10)} Toman` : "—"),
                    el("td", null, g.display.net),
                    el("td", null, num(g.count), g.refundedCount ? ` (${num(g.refundedCount)} مسترد)` : ""),
                  ),
                ),
              ),
            ),
      );
    }

    return el(
      "div",
      { className: "um-stack" },
      el("h2", null, "گزارش مالی"),
      el(
        "p",
        { className: "um-muted" },
        "مبالغ استارز و تومان/ریال هرگز با هم جمع نمی‌شوند؛ نرخ‌های سکه نرخ ارز نیستند. پرداخت‌های pending/failed حذف شده‌اند. مبالغ تومانی نمایشی هستند (ریال ذخیره‌شده ÷ ۱۰).",
      ),
      el(
        "div",
        { className: "um-inline-form" },
        u.jsx(Ke, { label: "از تاریخ", type: "date", value: dateFrom, onChange: (e) => setDateFrom(e.target.value) }),
        u.jsx(Ke, { label: "تا تاریخ", type: "date", value: dateTo, onChange: (e) => setDateTo(e.target.value) }),
        u.jsx(Ke, { label: "دسته (اختیاری)", value: category, onChange: (e) => setCategory(e.target.value) }),
        u.jsx(Ae, { variant: "primary", loading: busy, onClick: load, children: "اعمال فیلتر" }),
      ),
      error && el("p", { role: "alert", className: "um-error" }, error),
      table(stars, "⭐ درآمد استارز (تلگرام)", "Stars"),
      table(toman, "💳 درآمد تومانی (بله — ذخیره به ریال)", "Toman"),
      data &&
        el(
          "p",
          { className: "um-muted" },
          `وضعیت‌های حذف‌شده از جمع: ${data.excludedStatuses.join("، ")}`,
        ),
    );
  };
}

export function createHealthScreen({ b, u, Te, Ae, ln, Bt, ve }) {
  const el = (type, props, ...children) =>
    u.jsx(type, {
      ...props,
      ...(children.length ? { children: children.length === 1 ? children[0] : children } : {}),
    });
  const num = (n) => ve(Number(n || 0));
  const when = (iso) => (iso ? new Date(iso).toLocaleString("fa-IR", { dateStyle: "medium", timeStyle: "short" }) : "—");

  return function HealthScreen() {
    const { hasPermission } = Bt();
    const [data, setData] = b.useState(null);
    const [error, setError] = b.useState("");
    const [busy, setBusy] = b.useState(false);

    async function load() {
      setBusy(true);
      try {
        setData(await Te("/health"));
        setError("");
      } catch (e) {
        setError(e.message);
      } finally {
        setBusy(false);
      }
    }
    b.useEffect(() => {
      if (hasPermission("monitoring.view")) load();
    }, []);

    function field(label, value, suffix = "") {
      // §36: unknown values stay visibly unknown — never zero-filled.
      const unknown = value === null || value === undefined;
      return el(
        "div",
        { className: "um-stat" },
        el("span", { className: "um-muted" }, label),
        el("strong", null, unknown ? "نامشخص" : `${typeof value === "boolean" ? (value ? "✅ بله" : "❌ خیر") : num(value)}${suffix}`),
      );
    }

    return el(
      "div",
      { className: "um-stack" },
      el("h2", null, "داشبورد سلامت سامانه"),
      el("p", { className: "um-muted" }, "فقط مقادیر واقعی نمایش داده می‌شوند؛ هر مقدار نامعلوم «نامشخص» است و صفر نمایش داده نمی‌شود."),
      el(
        "div",
        { className: "um-inline-form" },
        u.jsx(Ae, { variant: "outline", loading: busy, onClick: load, children: "🔄 بروزرسانی" }),
      ),
      error && el("p", { role: "alert", className: "um-error" }, error),
      data &&
        el(
          "div",
          { className: "um-stack" },
          el(
            "div",
            { className: "um-chip-row" },
            field("پایگاه‌داده", data.dbReachable),
            field("کل کاربران", data.usersTotal),
            field("گفتگوهای فعال", data.activeChats),
            field("صف جستجو", data.queueDepth),
            field("قدیمی‌ترین ورودی صف (ثانیه)", data.oldestQueueEntryAgeSec),
            field("حجم فایل لاگ فعال (بایت)", data.activeLogSizeBytes),
            field("مدت نگهداری لاگ (روز)", data.logRetentionDays),
            field("ابر-ادمین لاگ تنظیم شده", data.logSuperadminConfigured),
          ),
          el(
            "section",
            { className: "um-stack" },
            el("h3", { className: "um-section-title" }, "پشتیبان‌گیری"),
            el("p", null, `آخرین پشتیبان: ${when(data.lastBackupAt)} — وضعیت: ${data.lastBackupStatus || "نامشخص"}`),
          ),
          el(
            "section",
            { className: "um-stack" },
            el("h3", { className: "um-section-title" }, "خروجی لاگ (export)"),
            (data.logExports || []).length === 0
              ? el("p", { className: "um-muted" }, "هنوز خروجی‌ای ثبت نشده است.")
              : el(
                  "table",
                  { className: "um-table" },
                  el(
                    "thead",
                    null,
                    el("tr", null,
                      el("th", { scope: "col" }, "فایل"),
                      el("th", { scope: "col" }, "وضعیت"),
                      el("th", { scope: "col" }, "تلاش‌ها"),
                      el("th", { scope: "col" }, "حجم"),
                      el("th", { scope: "col" }, "زمان"),
                      el("th", { scope: "col" }, "خطا")),
                  ),
                  el("tbody", null, ...(data.logExports || []).map((x) =>
                    el("tr", { key: x.id },
                      el("td", null, x.filename),
                      el("td", null, x.status),
                      el("td", null, num(x.attempts)),
                      el("td", null, num(x.sizeBytes)),
                      el("td", null, when(x.createdAt)),
                      el("td", null, x.error || "—")))),
                ),
          ),
          (data.unknown || []).length > 0 &&
            el("p", { className: "um-muted" }, `مقادیر نامعلوم: ${data.unknown.join("، ")}`),
        ),
    );
  };
}
