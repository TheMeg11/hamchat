// View stack, sheets, forms and list building blocks.
import { esc, haptic, html, icon, newOpId, num, parseNumber, raw, session, tg, touch, PanelError } from './core.js';

const $ = (selector, root = document) => root.querySelector(selector);
const stackEl = () => $('#stack');

// ---------------------------------------------------------------- toast ----
let toastTimer = null;
export function toast(message, tone = 'good') {
  const el = $('#toast');
  el.className = `toast toast-${tone}`;
  el.innerHTML = html`${icon(tone === 'bad' ? 'alert' : 'checkCircle')}<span>${message}</span>`.value;
  el.hidden = false;
  haptic(tone === 'bad' ? 'error' : 'success');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, tone === 'bad' ? 4500 : 2600);
}

// ----------------------------------------------------------- view stack ----
const views = [];
const pages = new Map();
export const definePage = (name, page) => pages.set(name, page);
export const currentView = () => views.at(-1);

function syncBackButton() {
  const native = tg?.BackButton && tg.isVersionAtLeast?.('6.1');
  const deep = views.length > 1 || sheets.length > 0;
  if (native) { if (deep) tg.BackButton.show(); else tg.BackButton.hide(); }
  document.body.classList.toggle('native-back', Boolean(native));
}

function createView(name, params) {
  const page = pages.get(name);
  const el = document.createElement('section');
  el.className = 'view';
  const view = {
    name, params, el, page, actions: {}, revision: session.revision, scroll: 0,
    set(content) { if (view.alive) $('.view-body', el).innerHTML = content.value; },
    title(text) { $('.view-title', el).textContent = text; },
    get alive() { return el.isConnected; },
    async reload({ quiet = false } = {}) {
      view.revision = session.revision;
      if (!quiet) view.set(skeleton());
      try {
        await page.render(view, params);
      } catch (error) {
        if (!(error instanceof PanelError)) console.error(error);
        view.set(errorState(error));
        view.actions.retry = () => view.reload();
      }
    },
  };
  el.innerHTML = html`
    <header class="view-head">
      <button class="back-btn" data-act="nav-back" aria-label="بازگشت">${icon('right')}</button>
      <h1 class="view-title">${typeof page.title === 'function' ? page.title(params) : page.title}</h1>
      <div class="view-tools"></div>
    </header>
    <div class="view-body"></div>`.value;
  return view;
}

export function open(name, params = {}) {
  const top = currentView();
  if (top) { top.scroll = window.scrollY; top.el.hidden = true; }
  const view = createView(name, params);
  views.push(view);
  stackEl().append(view.el);
  view.el.classList.toggle('is-root', views.length === 1);
  window.scrollTo(0, 0);
  syncBackButton();
  view.reload();
  return view;
}

export function openRoot(name) {
  while (sheets.length) closeSheet();
  while (views.length) views.pop();
  stackEl().replaceChildren();
  open(name);
  document.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-current', b.dataset.tab === name ? 'page' : 'false'));
}

export function back() {
  if (sheets.length) { closeSheet(); return; }
  if (views.length < 2) return;
  views.pop().el.remove();
  const top = currentView();
  top.el.hidden = false;
  window.scrollTo(0, top.scroll);
  syncBackButton();
  if (top.revision !== session.revision) top.reload({ quiet: true });
}

// A mutation refreshes the visible view now and marks the rest as stale.
export async function changed(message) {
  touch();
  if (message) toast(message);
  document.dispatchEvent(new CustomEvent('panel:changed'));
  await currentView()?.reload({ quiet: true });
}

// --------------------------------------------------------------- sheets ----
const sheets = [];

export function sheet({ title, body, foot = null, actions = {}, onOpen, tall = false }) {
  const el = document.createElement('div');
  el.className = 'sheet-wrap';
  const id = `sheet-${Date.now()}-${sheets.length}`;
  el.innerHTML = html`
    <div class="sheet-backdrop" data-act="sheet-close"></div>
    <div class="sheet ${tall ? 'sheet-tall' : ''}" role="dialog" aria-modal="true" aria-labelledby="${id}" tabindex="-1">
      <div class="sheet-head">
        <h2 id="${id}">${title}</h2>
        <button class="icon-btn" data-act="sheet-close" aria-label="بستن">${icon('x')}</button>
      </div>
      <div class="sheet-body">${body}</div>
      <div class="sheet-foot">${foot}</div>
    </div>`.value;
  const handle = {
    el, actions, busy: false, returnFocus: document.activeElement,
    body(content) { $('.sheet-body', el).innerHTML = content.value; },
    foot(content) { $('.sheet-foot', el).innerHTML = content.value; },
    title(text) { $('.sheet-head h2', el).textContent = text; },
    close() { closeSheet(handle); },
    error(message) {
      let box = $('.form-error', el);
      if (!box) { box = document.createElement('div'); box.className = 'form-error'; box.setAttribute('role', 'alert'); $('.sheet-foot', el).prepend(box); }
      box.textContent = message;
      haptic('error');
    },
  };
  sheets.push(handle);
  document.body.append(el);
  document.body.classList.add('has-sheet');
  requestAnimationFrame(() => { el.classList.add('is-open'); $('.sheet', el).focus({ preventScroll: true }); });
  syncBackButton();
  onOpen?.(handle);
  return handle;
}

export function closeSheet(handle = sheets.at(-1)) {
  const index = sheets.indexOf(handle);
  if (index < 0 || handle.busy) return;
  sheets.splice(index, 1);
  handle.el.classList.remove('is-open');
  setTimeout(() => handle.el.remove(), 220);
  if (!sheets.length) document.body.classList.remove('has-sheet');
  handle.returnFocus?.focus?.({ preventScroll: true });
  syncBackButton();
}

export function menu(title, items) {
  const visible = items.filter(Boolean);
  const s = sheet({
    title,
    body: section(null, visible.map((item, i) => cell({ icon: item.icon, tone: item.tone, title: item.label, sub: item.sub, act: 'pick', data: { i }, chevron: false, danger: item.danger }))),
    actions: { pick: (d) => { closeSheet(s); visible[Number(d.i)].run(); } },
  });
}

// ---------------------------------------------------------------- forms ----
function control(field, value) {
  const v = value ?? field.value ?? '';
  const id = `f-${field.name}`;
  const common = raw(`id="${id}" name="${esc(field.name)}"${field.required ? ' required' : ''}${field.dir ? ` dir="${field.dir}"` : ''}${field.max ? ` maxlength="${field.max}"` : ''}`);
  if (field.type === 'textarea') return html`<textarea ${common} rows="${field.rows ?? 4}" placeholder="${field.placeholder ?? ''}">${v}</textarea>`;
  if (field.type === 'select') return html`<select ${common}>${field.options.map(([key, label]) => html`<option value="${key}" ${String(key) === String(v) ? raw('selected') : ''}>${label}</option>`)}</select>`;
  if (field.type === 'date') return html`<input ${common} type="date" value="${v}">`;
  if (field.type === 'datetime') return html`<input ${common} type="datetime-local" value="${v}">`;
  if (field.type === 'number') return html`<input ${common} type="text" inputmode="${field.signed ? 'text' : 'numeric'}" dir="ltr" value="${v}" placeholder="${field.placeholder ?? ''}">`;
  return html`<input ${common} type="text" value="${v}" placeholder="${field.placeholder ?? ''}">`;
}

export function fieldBlock(field, value) {
  if (field.type === 'choice') {
    const v = String(value ?? field.value ?? field.options[0][0]);
    return html`<fieldset class="field"><legend>${field.label}</legend><div class="choices">${field.options.map(([key, label]) => html`
      <label class="choice"><input type="radio" name="${field.name}" value="${key}" ${String(key) === v ? raw('checked') : ''}><span>${label}</span></label>`)}</div>
      ${field.hint ? html`<p class="hint">${field.hint}</p>` : ''}</fieldset>`;
  }
  if (field.type === 'toggle') {
    return html`<label class="cell cell-toggle"><span class="cell-main"><span class="cell-title">${field.label}</span>${field.hint ? html`<span class="cell-sub">${field.hint}</span>` : ''}</span>
      ${switchInput(field.name, value ?? field.value)}</label>`;
  }
  return html`<div class="field"><label for="f-${field.name}">${field.label}</label>${control(field, value)}${field.hint ? html`<p class="hint">${field.hint}</p>` : ''}</div>`;
}

export const switchInput = (name, checked, extra = '') => html`<span class="switch"><input type="checkbox" role="switch" name="${name}" ${checked ? raw('checked') : ''} ${raw(extra)}><span aria-hidden="true"></span></span>`;

// Reads and validates a form; throws PanelError with a readable message.
export function readForm(root, fields) {
  const values = {};
  for (const field of fields) {
    if (field.type === 'toggle') { values[field.name] = $(`[name="${field.name}"]`, root).checked; continue; }
    const el = field.type === 'choice' ? $(`[name="${field.name}"]:checked`, root) : $(`[name="${field.name}"]`, root);
    const text = String(el?.value ?? '').trim();
    if (field.required && !text) { el?.focus(); throw new PanelError(null, `«${field.label}» را وارد کنید.`); }
    if (field.type === 'number' && text) {
      const n = parseNumber(text);
      if (!Number.isFinite(n) || (field.min !== undefined && n < field.min) || (field.maxValue !== undefined && n > field.maxValue)) {
        el.focus();
        const range = field.min !== undefined && field.maxValue !== undefined ? ` (${num(field.min)} تا ${num(field.maxValue)})` : '';
        throw new PanelError(null, `«${field.label}» باید عدد معتبر باشد${range}.`);
      }
      values[field.name] = n;
    } else values[field.name] = field.type === 'number' ? null : text;
    if (field.minLength && text.length < field.minLength) { el?.focus(); throw new PanelError(null, `«${field.label}» باید حداقل ${num(field.minLength)} حرف باشد.`); }
  }
  return values;
}

export async function run(button, fn) {
  if (button?.disabled) return;
  if (button) { button.disabled = true; button.classList.add('is-busy'); }
  try { await fn(); } finally { if (button) { button.disabled = false; button.classList.remove('is-busy'); } }
}

export function formSheet({ title, intro = '', fields, submit = 'ذخیره', danger = false, onSubmit }) {
  const s = sheet({
    title,
    body: html`${intro}<form class="form" data-submit="save">${fields.map((f) => fieldBlock(f))}</form>`,
    foot: html`<button class="btn ${danger ? 'btn-danger' : ''}" data-act="save">${submit}</button>`,
    actions: {
      save: (_d, button) => run(button ?? $('.sheet-foot .btn', s.el), async () => {
        try {
          const values = readForm(s.el, fields);
          s.busy = true;
          await onSubmit(values, s);
          s.busy = false;
          s.close();
        } catch (error) { s.busy = false; s.error(error.message); }
      }),
    },
  });
  return s;
}

export function confirmSheet({ title, message, submit = 'تأیید', danger = false, onConfirm }) {
  return formSheet({ title, intro: html`<p class="lead">${message}</p>`, fields: [], submit, danger, onSubmit: onConfirm });
}

const REASON_FIELD = { name: 'reason', label: 'دلیل (در گزارش عملیات ثبت می‌شود)', type: 'textarea', rows: 2, required: true, minLength: 3, max: 300 };

// Money operations: details + mandatory reason, then a server-computed summary
// and a final confirmation. `call(values, extra)` must preview unless confirm is set.
export function moneySheet({ title, intro = '', fields = [], call, summary, finalLabel, danger = true, done }) {
  const all = [...fields, REASON_FIELD];
  // Retrying the same values reuses the id, so an uncertain response never applies twice.
  const opIds = new Map();
  let values = {};
  const stepOne = () => {
    s.title(title);
    s.body(html`<ol class="steps" aria-label="مرحله ۱ از ۲"><li class="on">جزئیات و دلیل</li><li>تأیید نهایی</li></ol>${intro}<form class="form" data-submit="next">${all.map((f) => fieldBlock(f, values[f.name]))}</form>`);
    s.foot(html`<button class="btn" data-act="next">ادامه و بررسی</button>`);
  };
  const s = sheet({
    title, body: '',
    actions: {
      next: (_d, button) => run(button ?? $('.sheet-foot .btn', s.el), async () => {
        try {
          values = readForm(s.el, all);
          const preview = await call(values, {});
          s.body(html`<ol class="steps" aria-label="مرحله ۲ از ۲"><li class="done">جزئیات و دلیل</li><li class="on">تأیید نهایی</li></ol>${summary(preview, values)}${section('دلیل', [html`<div class="cell"><span class="cell-main prewrap">${values.reason}</span></div>`])}`);
          s.foot(html`<div class="btn-row"><button class="btn btn-soft" data-act="edit">ویرایش</button><button class="btn ${danger ? 'btn-danger' : ''}" data-act="commit">${finalLabel}</button></div>`);
          haptic('warning');
        } catch (error) { s.error(error.message); }
      }),
      edit: stepOne,
      commit: (_d, button) => run(button, async () => {
        const key = JSON.stringify(values);
        if (!opIds.has(key)) opIds.set(key, newOpId());
        s.busy = true;
        try {
          const result = await call(values, { confirm: true, opId: opIds.get(key) });
          s.busy = false;
          s.close();
          await changed(done?.(result, values) ?? 'انجام شد');
        } catch (error) { s.busy = false; s.error(error.message); }
      }),
    },
  });
  stepOne();
  return s;
}

// --------------------------------------------------------------- pieces ----
export const badge = ([label, tone] = ['—', 'mute']) => html`<span class="badge badge-${tone}">${label}</span>`;

export function section(title, rows, { foot = null, tool = null } = {}) {
  const list = (Array.isArray(rows) ? rows : [rows]).filter(Boolean);
  return html`<div class="group">${title || tool ? html`<div class="group-head"><h3>${title}</h3>${tool}</div>` : ''}<div class="card">${list}</div>${foot ? html`<p class="group-foot">${foot}</p>` : ''}</div>`;
}

const dataAttrs = (data = {}) => raw(Object.entries(data).map(([k, v]) => ` data-${k}="${esc(v)}"`).join(''));

// Keeps Latin ids and names from reordering the Persian text around them.
const isolate = (text) => (typeof text === 'string' ? text.split(' · ').map((x) => `\u2068${x}\u2069`).join(' · ') : text);

export function cell({ icon: name, tone = 'blue', avatar: av, title, sub, value, badge: b, act, data, chevron = true, danger = false, lines = 1 }) {
  const inner = html`
    ${av ?? (name ? html`<span class="tile tile-${tone}">${icon(name)}</span>` : '')}
    <span class="cell-main"><span class="cell-title">${isolate(title)}</span>${sub ? html`<span class="cell-sub ${lines > 1 ? 'lines' : ''}">${isolate(sub)}</span>` : ''}</span>
    ${value !== undefined && value !== null ? html`<span class="cell-value">${value}</span>` : ''}${b ? badge(b) : ''}
    ${act && chevron ? html`<span class="chev">${icon('left')}</span>` : ''}`;
  return act
    ? html`<button class="cell ${danger ? 'cell-danger' : ''}" data-act="${act}"${dataAttrs(data)}>${inner}</button>`
    : html`<div class="cell">${inner}</div>`;
}

export const kv = (label, value, { ltr = false, copy = null } = {}) => html`<div class="cell"><span class="cell-label">${label}</span><span class="cell-value strong" ${ltr ? raw('dir="ltr"') : ''}>${value}</span>${copy !== null ? html`<button class="icon-btn sm" data-act="copy" data-text="${copy}" aria-label="کپی ${label}">${icon('copy')}</button>` : ''}</div>`;

export const avatar = (id, name, big = false) => {
  const letter = Array.from(String(name ?? '').trim())[0] ?? '؟';
  return html`<span class="avatar av-${Number(id ?? 0) % 7} ${big ? 'avatar-lg' : ''}" aria-hidden="true">${letter}</span>`;
};

export const segmented = (items, active, act = 'segment') => html`<div class="segmented" role="tablist">${items.filter(Boolean).map(([key, label, count]) => html`
  <button role="tab" aria-selected="${String(key === active)}" data-act="${act}" data-key="${key}">${label}${count ? html`<i>${num(count)}</i>` : ''}</button>`)}</div>`;

export const chips = (items, active, act = 'chip') => html`<div class="chips">${items.map(([key, label]) => html`<button class="chip" aria-pressed="${String(key === active)}" data-act="${act}" data-key="${key}">${label}</button>`)}</div>`;

// Bot labels start with an emoji; the panel uses its own icons.
export const plain = (label) => String(label ?? '').replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u, '');
export const group = (title, rows) => (rows.filter(Boolean).length ? section(title, rows) : '');

export const empty = (name, title, text = '') => html`<div class="empty">${icon(name)}<b>${title}</b>${text ? html`<p>${text}</p>` : ''}</div>`;
export const skeleton = (n = 5) => html`<div class="card skeleton" aria-busy="true" aria-label="در حال بارگذاری">${Array.from({ length: n }, () => html`<div><i></i><span></span></div>`)}</div>`;
export const errorState = (error) => html`<div class="empty">${icon('alert')}<b>بارگذاری نشد</b><p>${error instanceof PanelError ? error.message : 'خطای پیش‌بینی‌نشده رخ داد.'}</p><button class="btn btn-soft btn-inline" data-act="retry">تلاش دوباره</button></div>`;

export const progress = (value, total) => {
  const pct = total > 0 ? Math.min(100, (value / total) * 100) : 0;
  return html`<span class="progress" role="progressbar" aria-valuenow="${Math.round(pct)}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct.toFixed(1)}%"></i></span>`;
};

export const stat = (label, value, sub) => html`<div class="stat"><span>${label}</span><b>${value}</b>${sub ? html`<small>${sub}</small>` : ''}</div>`;

export function barChart(values, labels, format = num) {
  const max = Math.max(1, ...values);
  return html`<div class="chart" dir="ltr">${values.map((v, i) => html`
    <button class="bar" data-act="chart-tip" data-i="${i}" aria-label="${labels[i]}: ${format(v)}"><i style="height:${Math.max(v > 0 ? 4 : 1.5, (v / max) * 100).toFixed(1)}%" class="${v > 0 ? '' : 'zero'}"></i></button>`)}</div>
    <div class="chart-axis" dir="ltr"><span>${labels[0]}</span><span>${labels[Math.floor(labels.length / 2)]}</span><span>${labels.at(-1)}</span></div>`;
}

// ---------------------------------------------------------------- lists ----
// Paged list with optional segments, search and filter chips. Filter state
// lives on the view so it survives reloads and returning from a detail page.
export async function listPage(view, { top = '', segments, search, filters = [], fetch, row, blank, after = '', actions = {} }) {
  const st = view.list ??= { page: 1, q: view.params.q ?? '', segment: view.params.segment ?? segments?.[0]?.[0], filters: Object.fromEntries(filters.map((f) => [f.key, view.params[f.key] ?? f.options[0][0]])) };
  for (const f of filters) if (!(f.key in st.filters)) st.filters[f.key] = f.options[0][0];
  let items = [];
  const query = (page) => ({ page, q: st.q, segment: st.segment, ...st.filters });

  const paint = (data) => {
    const target = $('.list-target', view.el);
    if (!target) return;
    const more = items.length < data.total;
    target.innerHTML = html`${items.length ? html`<div class="card">${items.map((it, i) => row(it, i))}</div>` : blank(st)}
      ${more ? html`<button class="btn btn-soft" data-act="more">نمایش بیشتر <small>${num(items.length)} از ${num(data.total)}</small></button>` : items.length > 5 ? html`<p class="count">${num(data.total)} مورد</p>` : ''}`.value;
  };
  const load = async (page) => {
    const mine = view.token = {};
    const target = $('.list-target', view.el);
    if (page === 1 && target) target.classList.add('is-loading');
    try {
      const data = await fetch(query(page));
      if (view.token !== mine) return;
      items = page === 1 ? data.items : [...items, ...data.items];
      st.page = page;
      view.items = items;
      view.data = data;
      paint(data);
    } catch (error) {
      if (view.token !== mine) return;
      if (page > 1) toast(error.message, 'bad');
      else if (target) target.innerHTML = errorState(error).value;
    } finally { target?.classList.remove('is-loading'); }
  };
  const frame = () => {
    view.set(html`${top}${segments ? segmented(segments, st.segment) : ''}
      ${search ? html`<label class="search">${icon('search')}<input type="search" name="q" value="${st.q}" placeholder="${search}" enterkeyhint="search" autocomplete="off" aria-label="${search}"></label>` : ''}
      ${filters.filter((f) => !f.when || f.when(st)).map((f) => chips(f.options, st.filters[f.key], `chip-${f.key}`))}
      ${typeof after === 'function' ? after(st) : after}
      <div class="list-target">${skeleton()}</div>`);
  };
  Object.assign(view.actions, actions, {
    segment: (d) => { st.segment = d.key; frame(); load(1); },
    more: (_d, button) => run(button, () => load(st.page + 1)),
    retry: () => load(1),
    ...Object.fromEntries(filters.map((f) => [`chip-${f.key}`, (d) => { st.filters[f.key] = d.key; frame(); load(1); }])),
  });
  let timer;
  view.onInput = (el) => {
    if (el.name !== 'q') return;
    clearTimeout(timer);
    timer = setTimeout(() => { st.q = el.value.trim(); load(1); }, 350);
  };
  // Keep the visible list while refreshing it in the background.
  if (!$('.list-target', view.el)) frame();
  await load(1);
}

// ------------------------------------------------------ event delegation ----
const GLOBAL = {
  'nav-back': () => back(),
  'sheet-close': () => closeSheet(),
  open: (d) => { const { act: _a, page, ...params } = d; open(page, params); },
  copy: async (d) => {
    try { await navigator.clipboard.writeText(d.text); toast('کپی شد'); } catch { toast('کپی در این دستگاه ممکن نیست', 'bad'); }
  },
};

function resolve(act) {
  const s = sheets.at(-1);
  return s?.actions[act] ?? GLOBAL[act] ?? (s ? null : currentView()?.actions[act]);
}

async function dispatch(act, data, el) {
  const fn = resolve(act);
  if (!fn) return;
  try { await fn(data, el); } catch (error) {
    if (!(error instanceof PanelError)) console.error(error);
    toast(error instanceof PanelError ? error.message : 'خطای پیش‌بینی‌نشده رخ داد.', 'bad');
  }
}

export function startUi() {
  document.addEventListener('click', (event) => {
    const el = event.target.closest('[data-act]');
    if (!el || el.disabled) return;
    haptic('select');
    dispatch(el.dataset.act, { ...el.dataset }, el);
  });
  document.addEventListener('submit', (event) => {
    event.preventDefault();
    if (event.target.dataset.submit) dispatch(event.target.dataset.submit, {}, null);
  });
  for (const type of ['input', 'change']) {
    document.addEventListener(type, (event) => {
      const inSheet = event.target.closest('.sheet-wrap');
      const owner = inSheet ? sheets.at(-1) : currentView();
      inSheet?.querySelector('.form-error')?.remove();
      (type === 'input' ? owner?.onInput : owner?.onChange)?.(event.target);
    });
  }
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') back(); });
  if (tg?.BackButton && tg.isVersionAtLeast?.('6.1')) tg.BackButton.onClick(back);
}
