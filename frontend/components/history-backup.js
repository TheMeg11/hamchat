export function createHistoryBackupCard({ b, u, Te, Bt }) {
  const el = (tag, props, ...children) =>
    u.jsx(tag, {
      ...props,
      ...(children.length
        ? { children: children.length === 1 ? children[0] : children }
        : {}),
    });
  return function HistoryBackupCard() {
    const { isOwner } = Bt();
    const [data, setData] = b.useState(null),
      [error, setError] = b.useState(""),
      [busy, setBusy] = b.useState(false);
    const load = () =>
      Te("/backups/history/status")
        .then(setData)
        .catch((e) => setError(e.message));
    b.useEffect(() => {
      if (!isOwner) return;
      load();
      const timer = setInterval(load, 10000);
      return () => clearInterval(timer);
    }, [isOwner]);
    if (!isOwner) return null;
    async function run() {
      setBusy(true);
      setError("");
      try {
        await Te("/backups/history/manual", { method: "POST", body: {} });
        await load();
      } catch (e) {
        setError(e.message);
      } finally {
        setBusy(false);
      }
    }
    return el(
      "section",
      { className: "um-section", dir: "rtl" },
      el(
        "h2",
        { className: "um-section-title" },
        "🗂 آرشیو مستقل تاریخچه (HTML بدون رمز)",
      ),
      el(
        "p",
        { className: "um-muted" },
        "بکاپ عملیاتی روزانه بدون محتوای پیام‌ها؛ آرشیو کامل تاریخچه موجود هر ۱۰ روز و تغییرات روزانه ساعت تنظیم‌شده (پیش‌فرض ۳ تهران). تلاش تکمیلی هنگام خاموشی عادی؛ قطع ناگهانی قابل تضمین نیست.",
      ),
      el(
        "p",
        { className: "um-muted" },
        "فایل‌ها آفلاین باز می‌شوند؛ فقط متن و شناسه رسانه‌ها. نگهداری عملیاتی همچنان تابع سیاست حریم خصوصی است. آرشیوهای ارسال‌شده در تلگرام خودکار حذف نمی‌شوند.",
      ),
      data &&
        el(
          "div",
          null,
          el(
            "p",
            null,
            "آخرین آرشیو کامل: " + (data.lastFullAt || "هنوز ارسال نشده"),
          ),
          el("p", null, "آخرین ارسال موفق: " + (data.lastSuccessAt || "—")),
          data.lastError && el("p", { role: "alert" }, data.lastError),
        ),
      error && el("p", { role: "alert" }, error),
      el(
        "button",
        { disabled: busy || data?.inProgress, onClick: run },
        busy || data?.inProgress
          ? "در حال ارسال…"
          : "ارسال آرشیو کامل به تلگرام",
      ),
      el(
        "p",
        { className: "um-muted" },
        "بازیابی: ابتدا بکاپ عملیاتی، سپس همه بخش‌های یک آرشیو کامل HTML، سپس آرشیوهای تغییرات بعدی به ترتیب زمان. ادغام تاریخچه تکراری رکورد جدید تولید نمی‌کند. SHA-256 فقط بررسی یکپارچگی است، نه رمزنگاری یا امضای دیجیتال.",
      ),
    );
  };
}
