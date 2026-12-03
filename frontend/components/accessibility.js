// Accessibility layer for the HamChat admin shell (v2.6).
// - persistent display preferences (font scale, high contrast, density, motion)
// - skip link, keyboard shortcut help, global "g + key" navigation
// - smart command palette (modules + live user search, full keyboard support)
// - mobile bottom quick-navigation
// Only explicit CSS classes (a11y-*, cmdk-*, mqn-*) defined in panel.css are
// used for new UI, because the Tailwind compiler does not run at build time.

const PREF_KEY = "hamchat.a11y.v1";
const DEFAULT_PREFS = {
  scale: 100,
  contrast: false,
  density: "comfortable",
  reduceMotion: false,
  underlineLinks: false,
};
const SCALES = [100, 112, 125];

function readPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(PREF_KEY) || "{}");
    return {
      ...DEFAULT_PREFS,
      ...raw,
      scale: SCALES.includes(raw.scale) ? raw.scale : 100,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function applyPrefs(p) {
  if (typeof document === "undefined") return;
  const html = document.documentElement;
  if (p.scale && p.scale !== 100) {
    html.style.fontSize = `${p.scale}%`;
    html.setAttribute("data-font-scale", String(p.scale));
  } else {
    html.style.fontSize = "";
    html.removeAttribute("data-font-scale");
  }
  html.classList.toggle("hc-mode", !!p.contrast);
  html.classList.toggle("density-compact", p.density === "compact");
  html.classList.toggle("reduce-motion", !!p.reduceMotion);
  html.classList.toggle("a11y-underline", !!p.underlineLinks);
}

// apply as early as possible so there is no flash of the default theme
if (typeof window !== "undefined") applyPrefs(readPrefs());

export function isTypingTarget(el) {
  if (!el) return false;
  const tag = (el.tagName || "").toLowerCase();
  return (
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    el.isContentEditable === true
  );
}

const faDigits = (s) =>
  String(s).replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]);

export const SHORTCUTS = [
  { keys: ["Ctrl", "K"], label: "باز کردن جستجوی هوشمند (بخش‌ها و کاربران)" },
  { keys: ["?"], label: "نمایش راهنمای میانبرهای صفحه‌کلید" },
  { keys: ["/"], label: "رفتن به کادر جستجوی صفحه کاربران" },
  { keys: ["g", "d"], label: "رفتن به نمای کلی" },
  { keys: ["g", "u"], label: "رفتن به مدیریت کاربران" },
  { keys: ["g", "c"], label: "رفتن به چت‌ها" },
  { keys: ["g", "r"], label: "رفتن به گزارش‌ها" },
  { keys: ["g", "b"], label: "رفتن به مسدودیت‌ها" },
  { keys: ["g", "s"], label: "رفتن به پشتیبانی" },
  { keys: ["Alt", "Shift", "H"], label: "روشن/خاموش کردن کنتراست بالا" },
  { keys: ["Alt", "Shift", "+"], label: "بزرگ‌تر کردن متن" },
  { keys: ["Alt", "Shift", "-"], label: "کوچک‌تر کردن متن" },
  { keys: ["↑", "↓"], label: "جابه‌جایی در نتایج جستجو و ردیف‌های جدول" },
  { keys: ["Enter"], label: "باز کردن مورد انتخاب‌شده / پرونده کاربر" },
  { keys: ["Alt", "↓ / ↑"], label: "کاربر بعدی / قبلی در پرونده کاربر" },
  { keys: ["Esc"], label: "بستن پنجره، منو یا پاپ‌آپ باز" },
];

const GOTO = { d: "/", u: "/users", c: "/chats", r: "/reports", b: "/bans", s: "/support" };

export function createAccessibility({ b, u, Te, xr, icons = {} }) {
  const el = (type, props, ...children) =>
    u.jsx(type, {
      ...(props || {}),
      ...(children.length
        ? { children: children.length === 1 ? children[0] : children }
        : {}),
    });

  // ------------------------------------------------------- preferences ----
  const listeners = new Set();
  let current = readPrefs();
  function setPrefs(patch) {
    current = { ...current, ...(typeof patch === "function" ? patch(current) : patch) };
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify(current));
    } catch {}
    applyPrefs(current);
    listeners.forEach((fn) => fn(current));
  }
  function useA11yPrefs() {
    const [p, setP] = b.useState(current);
    b.useEffect(() => {
      listeners.add(setP);
      return () => listeners.delete(setP);
    }, []);
    return [p, setPrefs];
  }
  function stepScale(dir) {
    const i = SCALES.indexOf(current.scale);
    const next = SCALES[Math.min(SCALES.length - 1, Math.max(0, i + dir))];
    setPrefs({ scale: next });
    return next;
  }

  // ----------------------------------------------- popover helper hook ----
  function useDismiss(open, setOpen, ref) {
    b.useEffect(() => {
      if (!open) return;
      const onKey = (e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          setOpen(false);
          ref.current?.querySelector("[data-popover-trigger]")?.focus();
        }
      };
      const onDown = (e) => {
        if (ref.current && !ref.current.contains(e.target)) setOpen(false);
      };
      document.addEventListener("keydown", onKey);
      document.addEventListener("mousedown", onDown);
      document.addEventListener("touchstart", onDown, { passive: true });
      return () => {
        document.removeEventListener("keydown", onKey);
        document.removeEventListener("mousedown", onDown);
        document.removeEventListener("touchstart", onDown);
      };
    }, [open]);
  }

  // ----------------------------------------------------- skip link ----
  function SkipLink() {
    return el(
      "a",
      {
        href: "#main-content",
        className: "a11y-skip-link",
        onClick: (e) => {
          e.preventDefault();
          const main = document.getElementById("main-content");
          if (main) {
            main.focus();
            main.scrollIntoView({ block: "start" });
          }
        },
      },
      "پرش به محتوای اصلی",
    );
  }

  // -------------------------------------------- display settings menu ----
  function A11yMenu() {
    const [open, setOpen] = b.useState(false);
    const [p, set] = useA11yPrefs();
    const ref = b.useRef(null);
    const panelId = b.useId();
    useDismiss(open, setOpen, ref);
    const toggleRow = (label, checked, onChange, hint) =>
      el(
        "label",
        { className: "a11y-toggle-row" },
        el(
          "span",
          { className: "a11y-toggle-text" },
          el("span", { className: "a11y-toggle-label" }, label),
          hint && el("span", { className: "a11y-toggle-hint" }, hint),
        ),
        el("input", {
          type: "checkbox",
          role: "switch",
          className: "a11y-switch",
          checked,
          "aria-checked": checked,
          onChange: (e) => onChange(e.target.checked),
        }),
      );
    return el(
      "div",
      { className: "a11y-popover-wrap", ref },
      el(
        "button",
        {
          type: "button",
          "data-popover-trigger": true,
          className: "a11y-icon-btn",
          "aria-haspopup": "dialog",
          "aria-expanded": open,
          "aria-controls": panelId,
          "aria-label": "تنظیمات نمایش و دسترس‌پذیری",
          title: "تنظیمات نمایش و دسترس‌پذیری",
          onClick: () => setOpen((v) => !v),
        },
        el("span", { "aria-hidden": true, className: "a11y-icon-glyph" }, "Aa"),
      ),
      open &&
        el(
          "div",
          {
            id: panelId,
            role: "dialog",
            "aria-modal": false,
            "aria-label": "تنظیمات نمایش",
            className: "a11y-popover",
          },
          el("p", { className: "a11y-popover-title" }, "تنظیمات نمایش و دسترس‌پذیری"),
          el(
            "div",
            { role: "radiogroup", "aria-label": "اندازه متن", className: "a11y-seg" },
            ...SCALES.map((s) =>
              el(
                "button",
                {
                  key: s,
                  type: "button",
                  role: "radio",
                  "aria-checked": p.scale === s,
                  className: "a11y-seg-btn" + (p.scale === s ? " is-active" : ""),
                  onClick: () => set({ scale: s }),
                  onKeyDown: (e) => {
                    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                      e.preventDefault();
                      // RTL: left = next
                      const dir = e.key === "ArrowLeft" ? 1 : -1;
                      const n = stepScale(dir);
                      requestAnimationFrame(() =>
                        e.currentTarget?.parentElement
                          ?.querySelector(`[data-scale="${n}"]`)
                          ?.focus(),
                      );
                    }
                  },
                  "data-scale": s,
                  tabIndex: p.scale === s ? 0 : -1,
                },
                s === 100 ? "عادی" : s === 112 ? "بزرگ" : "خیلی بزرگ",
                el("span", { className: "a11y-seg-sub" }, faDigits(s) + "٪"),
              ),
            ),
          ),
          toggleRow("کنتراست بالا", p.contrast, (v) => set({ contrast: v }), "متن روشن‌تر، حاشیه‌ها و فوکوس پررنگ"),
          toggleRow(
            "جدول فشرده",
            p.density === "compact",
            (v) => set({ density: v ? "compact" : "comfortable" }),
            "ردیف‌های بیشتر در یک صفحه",
          ),
          toggleRow("کاهش انیمیشن", p.reduceMotion, (v) => set({ reduceMotion: v })),
          toggleRow("زیرخط برای پیوندها", p.underlineLinks, (v) => set({ underlineLinks: v })),
          el(
            "button",
            {
              type: "button",
              className: "a11y-link-btn",
              onClick: () => set({ ...DEFAULT_PREFS }),
            },
            "بازگردانی به حالت پیش‌فرض",
          ),
        ),
    );
  }

  // ------------------------------------------------ shortcuts dialog ----
  function ShortcutsDialog({ open, onClose }) {
    return u.jsx(xr, {
      open,
      onClose,
      size: "lg",
      title: "میانبرهای صفحه‌کلید",
      description: "برای کار سریع‌تر بدون ماوس. در حال تایپ در فرم‌ها، میانبرهای تک‌حرفی غیرفعال هستند.",
      children: el(
        "table",
        { className: "a11y-kbd-table" },
        el(
          "thead",
          null,
          el("tr", null, el("th", { scope: "col" }, "کلید"), el("th", { scope: "col" }, "عملکرد")),
        ),
        el(
          "tbody",
          null,
          ...SHORTCUTS.map((s, i) =>
            el(
              "tr",
              { key: i },
              el(
                "td",
                { dir: "ltr" },
                ...s.keys.flatMap((k, j) => [
                  j > 0 ? el("span", { key: "p" + j, className: "a11y-kbd-plus" }, "+") : null,
                  el("kbd", { key: "k" + j, className: "a11y-kbd" }, k),
                ]).filter(Boolean),
              ),
              el("td", null, s.label),
            ),
          ),
        ),
      ),
    });
  }

  // ------------------------------------------------ global shortcuts ----
  function useGlobalShortcuts({ navigate, openPalette, openShortcuts, notify }) {
    const pending = b.useRef(null);
    b.useEffect(() => {
      function onKey(e) {
        if (e.defaultPrevented) return;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
          e.preventDefault();
          openPalette();
          return;
        }
        if (e.altKey && e.shiftKey) {
          const k = e.code;
          if (k === "KeyH") {
            e.preventDefault();
            setPrefs((p) => ({ contrast: !p.contrast }));
            notify?.(current.contrast ? "کنتراست بالا فعال شد" : "کنتراست بالا غیرفعال شد");
            return;
          }
          if (k === "Equal" || k === "NumpadAdd") {
            e.preventDefault();
            notify?.(`اندازه متن: ${faDigits(stepScale(1))}٪`);
            return;
          }
          if (k === "Minus" || k === "NumpadSubtract") {
            e.preventDefault();
            notify?.(`اندازه متن: ${faDigits(stepScale(-1))}٪`);
            return;
          }
        }
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (isTypingTarget(e.target)) return;
        if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
        if (e.key === "?" || (e.shiftKey && e.code === "Slash")) {
          e.preventDefault();
          openShortcuts();
          return;
        }
        const key = e.key.toLowerCase();
        if (pending.current && GOTO[key] && Date.now() - pending.current < 1200) {
          e.preventDefault();
          pending.current = null;
          navigate(GOTO[key]);
          return;
        }
        pending.current = key === "g" || e.code === "KeyG" ? Date.now() : null;
      }
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
    }, [navigate, openPalette, openShortcuts]);
  }

  // ----------------------------------------------- live announcer ----
  function useAnnouncer() {
    const [msg, setMsg] = b.useState("");
    const announce = b.useCallback((m) => {
      setMsg("");
      requestAnimationFrame(() => setMsg(m));
    }, []);
    const region = el(
      "div",
      { className: "a11y-sr-only", role: "status", "aria-live": "polite", "aria-atomic": true },
      msg,
    );
    return [announce, region];
  }

  // ------------------------------------------ smart command palette ----
  function SmartCommandPalette({ open, onClose, routes, navigate, hasPermission, onShortcuts }) {
    const [q, setQ] = b.useState("");
    const [users, setUsers] = b.useState([]);
    const [loading, setLoading] = b.useState(false);
    const [err, setErr] = b.useState("");
    const [active, setActive] = b.useState(0);
    const listId = b.useId();
    const inputRef = b.useRef(null);
    const canUsers = hasPermission("users.view");

    b.useEffect(() => {
      if (!open) {
        setQ("");
        setUsers([]);
        setErr("");
        setActive(0);
      }
    }, [open]);

    b.useEffect(() => {
      const term = q.trim();
      if (!open || !canUsers || term.length < 2) {
        setUsers([]);
        setLoading(false);
        return;
      }
      const ctl = new AbortController();
      setLoading(true);
      const t = setTimeout(() => {
        Te("/users", { query: { q: term, pageSize: 6 }, signal: ctl.signal })
          .then((rows) => {
            setUsers(Array.isArray(rows) ? rows : []);
            setErr("");
          })
          .catch((e) => {
            if (e.name !== "AbortError") setErr(e.message || "خطا در جستجو");
          })
          .finally(() => {
            if (!ctl.signal.aborted) setLoading(false);
          });
      }, 250);
      return () => {
        clearTimeout(t);
        ctl.abort();
      };
    }, [q, open, canUsers]);

    const term = q.trim().toLowerCase();
    const modules = b.useMemo(() => {
      const list = routes.filter((r) => hasPermission(r.permission));
      return (term
        ? list.filter(
            (r) =>
              r.label.toLowerCase().includes(term) ||
              r.group.toLowerCase().includes(term) ||
              r.path.toLowerCase().includes(term),
          )
        : list.slice(0, 7)
      ).slice(0, 8);
    }, [term, routes, hasPermission]);

    const commands = b.useMemo(() => {
      const base = [
        {
          id: "cmd-contrast",
          label: current.contrast ? "خاموش کردن کنتراست بالا" : "روشن کردن کنتراست بالا",
          hint: "Alt+Shift+H",
          run: () => setPrefs((p) => ({ contrast: !p.contrast })),
        },
        { id: "cmd-bigger", label: "بزرگ‌تر کردن متن پنل", hint: "Alt+Shift++", run: () => stepScale(1) },
        { id: "cmd-smaller", label: "کوچک‌تر کردن متن پنل", hint: "Alt+Shift+-", run: () => stepScale(-1) },
        { id: "cmd-keys", label: "راهنمای میانبرهای صفحه‌کلید", hint: "?", run: () => onShortcuts?.() },
      ];
      if (hasPermission("users.view")) {
        base.unshift(
          { id: "cmd-online", label: "کاربران آنلاین", hint: "فیلتر", run: () => navigate("/users?status=online") },
          { id: "cmd-inchat", label: "کاربران در حال گفتگو", hint: "فیلتر", run: () => navigate("/users?status=in_chat") },
          { id: "cmd-reported", label: "کاربران گزارش‌شده", hint: "فیلتر", run: () => navigate("/users?status=reported") },
        );
      }
      return term ? base.filter((c) => c.label.toLowerCase().includes(term)) : base.slice(0, 4);
    }, [term, hasPermission]);

    const items = [
      ...users.map((x) => ({
        kind: "user",
        id: "u-" + x.id,
        label: x.displayName,
        hint: `${x.publicId} · ${x.platform === "telegram" ? "تلگرام" : "بله"}${x.inChat ? " · در گفتگو" : x.online ? " · آنلاین" : ""}`,
        run: () => navigate(`/users?focus=${encodeURIComponent(x.id)}`),
      })),
      ...modules.map((r) => ({
        kind: "module",
        id: "m-" + r.path,
        label: r.label,
        hint: r.group,
        icon: r.icon,
        run: () => navigate(r.path),
      })),
      ...commands.map((c) => ({ kind: "command", ...c })),
    ];
    const safeActive = Math.min(active, Math.max(0, items.length - 1));

    b.useEffect(() => setActive(0), [q, users.length]);
    b.useEffect(() => {
      document.getElementById(`${listId}-opt-${safeActive}`)?.scrollIntoView({ block: "nearest" });
    }, [safeActive]);

    function choose(it) {
      if (!it) return;
      onClose();
      it.run();
    }
    function onKeyDown(e) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActive((i) => (items.length ? (i + 1) % items.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActive((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
      } else if (e.key === "Home") {
        e.preventDefault();
        setActive(0);
      } else if (e.key === "End") {
        e.preventDefault();
        setActive(items.length - 1);
      } else if (e.key === "Enter") {
        e.preventDefault();
        choose(items[safeActive]);
      }
    }
    const groupLabel = { user: "کاربران", module: "بخش‌های پنل", command: "دستورها و فیلترهای سریع" };
    let lastKind = null;
    return u.jsx(xr, {
      open,
      onClose,
      size: "lg",
      title: "جستجوی هوشمند پنل هم‌چت",
      description: "نام کاربر، شناسه عمومی، آیدی پلتفرم یا نام بخش را بنویسید. با ↑ ↓ جابه‌جا شوید و Enter بزنید.",
      children: el(
        "div",
        { className: "cmdk" },
        el(
          "div",
          { className: "cmdk-input-wrap" },
          el("input", {
            ref: inputRef,
            autoFocus: true,
            type: "text",
            role: "combobox",
            "aria-expanded": items.length > 0,
            "aria-controls": listId,
            "aria-autocomplete": "list",
            "aria-activedescendant": items.length ? `${listId}-opt-${safeActive}` : undefined,
            "aria-label": "جستجوی بخش‌ها و کاربران",
            className: "cmdk-input",
            value: q,
            placeholder: "مثلاً: علی، K7X2…، گزارش‌ها، پشتیبان‌گیری",
            onChange: (e) => setQ(e.target.value),
            onKeyDown,
          }),
          loading && el("span", { className: "cmdk-spinner", "aria-hidden": true }),
        ),
        el(
          "div",
          { className: "a11y-sr-only", role: "status", "aria-live": "polite" },
          loading ? "در حال جستجو…" : `${faDigits(items.length)} نتیجه`,
        ),
        err && el("p", { className: "cmdk-error", role: "alert" }, err),
        el(
          "ul",
          { id: listId, role: "listbox", "aria-label": "نتایج جستجو", className: "cmdk-list" },
          items.length === 0 &&
            el("li", { className: "cmdk-empty", role: "presentation" }, "نتیجه‌ای پیدا نشد."),
          ...items.flatMap((it, i) => {
            const out = [];
            if (it.kind !== lastKind) {
              lastKind = it.kind;
              out.push(
                el("li", { key: "g-" + it.kind, role: "presentation", className: "cmdk-group" }, groupLabel[it.kind]),
              );
            }
            const Icon = it.icon;
            out.push(
              el(
                "li",
                {
                  key: it.id,
                  id: `${listId}-opt-${i}`,
                  role: "option",
                  "aria-selected": i === safeActive,
                  className: "cmdk-item" + (i === safeActive ? " is-active" : ""),
                  onMouseMove: () => i !== safeActive && setActive(i),
                  onMouseDown: (e) => e.preventDefault(),
                  onClick: () => choose(it),
                },
                el(
                  "span",
                  { className: "cmdk-item-main" },
                  el(
                    "span",
                    { className: "cmdk-item-icon", "aria-hidden": true },
                    (() => {
                      const I2 = Icon || (it.kind === "user" ? icons.user : icons.bolt);
                      return I2 ? u.jsx(I2, { className: "cmdk-svg" }) : it.kind === "user" ? "👤" : "⚡";
                    })(),
                  ),
                  el("span", { className: "cmdk-item-label" }, it.label),
                ),
                el("span", { className: "cmdk-item-hint" }, it.hint),
              ),
            );
            return out;
          }),
        ),
        el(
          "p",
          { className: "cmdk-footer" },
          el("kbd", { className: "a11y-kbd" }, "↑↓"),
          " جابه‌جایی  ",
          el("kbd", { className: "a11y-kbd" }, "Enter"),
          " باز کردن  ",
          el("kbd", { className: "a11y-kbd" }, "Esc"),
          " بستن",
        ),
      ),
    });
  }

  // ------------------------------------------------- mobile quick nav ----
  function MobileQuickNav({ items, pathname, navigate, onMenu, onSearch }) {
    return el(
      "nav",
      { className: "mqn", "aria-label": "دسترسی سریع موبایل" },
      ...items.map((it) => {
        const Icon = it.icon;
        const active = pathname === it.path;
        return el(
          "button",
          {
            key: it.path,
            type: "button",
            className: "mqn-btn" + (active ? " is-active" : ""),
            "aria-current": active ? "page" : undefined,
            onClick: () => navigate(it.path),
          },
          Icon && u.jsx(Icon, { className: "mqn-svg", "aria-hidden": true }),
          el("span", { className: "mqn-label" }, it.short || it.label),
        );
      }),
      el(
        "button",
        { type: "button", className: "mqn-btn", onClick: onSearch, "aria-label": "جستجوی هوشمند" },
        icons.search ? u.jsx(icons.search, { className: "mqn-svg", "aria-hidden": true }) : el("span", { className: "mqn-glyph", "aria-hidden": true }, "⌕"),
        el("span", { className: "mqn-label" }, "جستجو"),
      ),
      el(
        "button",
        { type: "button", className: "mqn-btn", onClick: onMenu, "aria-label": "منوی کامل" },
        icons.menu ? u.jsx(icons.menu, { className: "mqn-svg", "aria-hidden": true }) : el("span", { className: "mqn-glyph", "aria-hidden": true }, "☰"),
        el("span", { className: "mqn-label" }, "منو"),
      ),
    );
  }

  return {
    useA11yPrefs,
    setPrefs,
    SkipLink,
    A11yMenu,
    ShortcutsDialog,
    useGlobalShortcuts,
    useAnnouncer,
    useDismiss,
    SmartCommandPalette,
    MobileQuickNav,
  };
}
