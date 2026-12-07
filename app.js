/* Race Training Plan — UI. Depends on plan-engine.js (window.PlanEngine). */
(function () {
  'use strict';

  const E = window.PlanEngine;
  const STORAGE_KEY = 'race-training-plan:v1';
  const APP_ID = 'race-training-plan';
  const TYPE_ORDER = ['long', 'speed', 'hills', 'easy', 'cross', 'rest', 'race'];
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const DOW_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MON_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  // Default target times (seconds) per distance, by level, used until the user edits the time.
  const DEFAULT_TIMES = {
    '5k': [33 * 60, 26 * 60, 21 * 60],
    '10k': [68 * 60, 54 * 60, 44 * 60],
    half: [2 * 3600 + 30 * 60, 1 * 3600 + 58 * 60, 1 * 3600 + 38 * 60],
    marathon: [5 * 3600 + 15 * 60, 4 * 3600 + 10 * 60, 3 * 3600 + 25 * 60],
    '50k': [6 * 3600 + 30 * 60, 5 * 3600 + 15 * 60, 4 * 3600 + 20 * 60],
  };
  const DEFAULT_WEEKS = { '5k': 8, '10k': 10, half: 12, marathon: 16, '50k': 18 };

  const ICON = {
    check: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 6.2 5 8.6l4.5-5"/></svg>',
    close: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5 5l10 10M15 5 5 15"/></svg>',
  };

  // ------------------------------------------------------------- helpers
  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => Array.from(el.querySelectorAll(sel));
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const sum = a => a.reduce((x, y) => x + (+y || 0), 0);
  const clamp = E.clamp;

  // "Today" can be overridden with ?today=YYYY-MM-DD to preview a plan at another date.
  const TODAY = (() => {
    const q = new URLSearchParams(location.search).get('today');
    return q && E.isValidISO(q) ? q : E.todayISO();
  })();

  function dateObj(iso) { return new Date(E.parseISO(iso)); }
  function fmtShort(iso) { const d = dateObj(iso); return `${DOW[d.getUTCDay()]}, ${MON[d.getUTCMonth()]} ${d.getUTCDate()}`; }
  function fmtLong(iso) { const d = dateObj(iso); return `${DOW_LONG[d.getUTCDay()]}, ${MON_LONG[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`; }
  function fmtMD(iso) { const d = dateObj(iso); return `${MON[d.getUTCMonth()]} ${d.getUTCDate()}`; }
  function relDay(iso) {
    const n = E.diffDays(TODAY, iso);
    if (n === 0) return 'Today';
    if (n === 1) return 'Tomorrow';
    if (n === -1) return 'Yesterday';
    return fmtShort(iso);
  }
  function fmtMinutes(min) {
    min = Math.max(5, Math.round(min / 5) * 5);
    if (min < 60) return `~${min} min`;
    const h = Math.floor(min / 60), m = min % 60;
    return `~${h} h${m ? ` ${m} min` : ''}`;
  }
  function localISO(ts) {
    const d = new Date(ts);
    return isNaN(d) ? null : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'race'; }

  // ------------------------------------------------------------- state
  let state = null; // { app, version, settings, workouts, createdAt, updatedAt }
  let dv = null; // derived data (profile, paces, weeks) for state.settings
  let showPast = false;
  let storageOK = true;

  const units = () => state.settings.units;
  const fD = km => E.fmtDist(km, units());
  const fE = m => E.fmtElev(m, units());
  const T = str => E.renderText(str, { units: units(), zones: dv.zones, pacing: dv.pacing, settings: dv.s });
  const byId = id => state.workouts.find(w => w.id === id);
  const onDate = date => state.workouts.filter(w => w.date === date);
  const countable = w => w.type !== 'rest';
  const weekIndexOf = date => Math.floor(E.diffDays(dv.start, date) / 7);
  const inWeek = wk => state.workouts.filter(w => w.date >= wk.start && w.date <= wk.end);
  const sortWorkouts = () => state.workouts.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  // Workouts dated before the plan was created are never "missed".
  const trackFrom = () => (state.trackFrom && state.trackFrom > dv.start ? state.trackFrom : dv.start);

  function statusOf(w) {
    if (w.done) return 'done';
    if (w.type === 'rest') return 'rest';
    if (w.date < TODAY) return w.date >= trackFrom() ? 'missed' : 'skipped';
    return w.date === TODAY ? 'today' : 'upcoming';
  }

  function loadState() {
    let raw = null;
    try { raw = localStorage.getItem(STORAGE_KEY); } catch (e) { storageOK = false; return null; }
    if (!raw) return null;
    try { return sanitizePlan(JSON.parse(raw)); } catch (e) { console.warn('Saved plan could not be read:', e); return null; }
  }

  function saveState() {
    if (!state) return;
    state.updatedAt = new Date().toISOString();
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); storageOK = true; }
    catch (e) { storageOK = false; }
    $('#storage-banner').hidden = storageOK;
  }

  // Validates and cleans a plan from storage or an imported file.
  function sanitizePlan(obj) {
    if (!obj || typeof obj !== 'object') throw new Error('This is not a training plan file.');
    if (!obj.settings || !Array.isArray(obj.workouts)) throw new Error('The file has no plan settings or workouts.');
    const settings = E.normalizeSettings(obj.settings);
    const v = E.validateSettings(settings);
    if (v.errors.length) throw new Error(`The plan settings are invalid: ${v.errors[0].msg}`);
    const start = E.addDays(settings.raceDate, -(settings.weeks * 7 - 1));
    const seen = new Set();
    const workouts = [];
    obj.workouts.forEach(w => {
      if (!w || typeof w !== 'object' || !E.TYPE_INFO[w.type] || !E.isValidISO(w.date)) return;
      if (w.date < start || w.date > settings.raceDate) return;
      const id = String(w.id || `w-${w.date}`).slice(0, 64);
      if (seen.has(id)) return;
      seen.add(id);
      workouts.push({
        id,
        date: w.date,
        origDate: E.isValidISO(w.origDate) ? w.origDate : w.date,
        week: Number.isFinite(+w.week) ? +w.week : 0,
        phase: E.PHASE_INFO[w.phase] ? w.phase : 'base',
        type: w.type,
        title: String(w.title || E.TYPE_INFO[w.type].label).slice(0, 120),
        km: Math.max(0, +w.km || 0),
        elev: Math.max(0, +w.elev || 0),
        dur: Math.max(0, +w.dur || 0),
        desc: String(w.desc || '').slice(0, 3000),
        why: String(w.why || '').slice(0, 1000),
        done: !!w.done,
        doneAt: typeof w.doneAt === 'string' ? w.doneAt.slice(0, 40) : null,
        notes: String(w.notes || '').slice(0, 5000),
      });
    });
    if (!workouts.length) throw new Error('The file contains no workouts for this plan.');
    workouts.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    return {
      app: APP_ID, version: 1, settings, workouts,
      trackFrom: E.isValidISO(obj.trackFrom) && obj.trackFrom > start ? obj.trackFrom : start,
      createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : new Date().toISOString(),
      updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : null,
    };
  }

  // ------------------------------------------------------------- mutations
  function setDone(id, done) {
    const w = byId(id);
    if (!w || w.type === 'rest') return;
    w.done = done;
    w.doneAt = done ? new Date().toISOString() : null;
    saveState();
    renderPlan();
    refreshDialog();
    if (done && w.type === 'race') toast('Race complete. Congratulations!');
  }

  // Moves a workout to another date. Anything already on that date swaps into the old date.
  function moveWorkout(id, toDate) {
    const w = byId(id);
    if (!w) return false;
    if (w.type === 'race') { toast('Race day is fixed. To change it, use Edit plan.'); return false; }
    if (!E.isValidISO(toDate) || toDate < dv.start || toDate > dv.s.raceDate) {
      toast(`Pick a date inside the plan (${fmtShort(dv.start)} to ${fmtShort(dv.s.raceDate)}).`);
      return false;
    }
    if (toDate === w.date) return false;
    const others = onDate(toDate).filter(o => o.id !== id);
    if (others.some(o => o.type === 'race')) { toast("Workouts can't be swapped with race day."); return false; }
    const snapshot = state.workouts.map(x => [x.id, x.date]);
    const from = w.date;
    others.forEach(o => { o.date = from; });
    w.date = toDate;
    sortWorkouts();
    saveState();
    renderPlan();
    refreshDialog();
    const swapped = others.length ? `, swapped with ${others.map(o => o.title).join(' and ')}` : '';
    toast(`Moved ${w.title} to ${fmtShort(toDate)}${swapped}.`, () => restoreDates(snapshot, 'Move undone.'));
    return true;
  }

  function restoreDates(snapshot, msg) {
    const m = new Map(snapshot);
    state.workouts.forEach(w => { if (m.has(w.id)) w.date = m.get(w.id); });
    sortWorkouts();
    saveState();
    renderPlan();
    refreshDialog();
    if (msg) toast(msg);
  }

  function resetMoves() {
    const snapshot = state.workouts.map(x => [x.id, x.date]);
    state.workouts.forEach(w => { w.date = w.origDate; });
    sortWorkouts();
    saveState();
    renderPlan();
    toast('Original schedule restored.', () => restoreDates(snapshot, 'Schedule changes restored.'));
  }

  // ------------------------------------------------------------- toast & tooltip
  let toastTimer = null;
  const toastEl = $('#toast');
  const hasPopover = typeof toastEl.showPopover === 'function';
  if (hasPopover) { toastEl.setAttribute('popover', 'manual'); toastEl.hidden = false; }
  // Content outside a modal dialog is inert, so the toast lives inside the dialog while it's open.
  function mountToast() {
    const host = $('#dlg').open ? $('#dlg') : document.body;
    if (toastEl.parentNode === host) return;
    const wasOpen = hasPopover ? toastEl.matches(':popover-open') : !toastEl.hidden;
    host.appendChild(toastEl); // moving a popover closes it
    if (wasOpen && hasPopover) toastEl.showPopover();
  }
  function toast(msg, undoFn) {
    mountToast();
    $('#toast-msg').textContent = msg;
    const ub = $('#toast-undo');
    ub.hidden = !undoFn;
    ub.onclick = undoFn ? () => { hideToast(); undoFn(); } : null;
    if (hasPopover) {
      // Re-open so it lands above anything (like a dialog) opened since.
      if (toastEl.matches(':popover-open')) toastEl.hidePopover();
      toastEl.showPopover();
    } else {
      toastEl.hidden = false;
    }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, undoFn ? 8000 : 4000);
  }
  function hideToast() {
    if (hasPopover) { if (toastEl.matches(':popover-open')) toastEl.hidePopover(); }
    else toastEl.hidden = true;
  }

  const tip = $('#tooltip');
  function showTip(html, x, y) {
    tip.innerHTML = html;
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    const left = clamp(x, r.width / 2 + 8, window.innerWidth - r.width / 2 - 8);
    tip.style.left = `${left}px`;
    if (y - r.height - 16 < 4) { tip.style.top = `${y + 16}px`; tip.style.transform = 'translate(-50%, 0)'; }
    else { tip.style.top = `${y}px`; tip.style.transform = ''; }
  }
  function hideTip() { tip.hidden = true; }

  // ------------------------------------------------------------- charts
  function niceTicks(min, max, count) {
    if (!(max > min)) max = min + 1;
    const raw = (max - min) / Math.max(1, count);
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / mag;
    const step = (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
    const out = [];
    for (let v = Math.floor(min / step) * step; v <= Math.ceil(max / step) * step + step * 1e-6; v += step) out.push(+v.toFixed(10));
    return out;
  }
  const tickFmt = v => E.fmtNum(v, Math.abs(v) < 10 && v % 1 ? 1 : 0);

  function roundedTop(x, y, w, h, r) {
    if (h <= 0) return '';
    r = Math.min(r, h, w / 2);
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
  }

  // Elevation profile: one series (area wash + 2px line) with a crosshair tooltip.
  function drawProfile(host, profile, u, opts = {}) {
    const W = Math.max(240, Math.round(host.clientWidth || 600));
    const H = opts.height || 180;
    const m = { l: 46, r: 12, t: 12, b: 24 };
    const pts = profile.samples;
    const xs = pts.map(p => E.distValue(p.d, u));
    const ys = pts.map(p => E.elevValue(p.e, u));
    const xMax = xs[xs.length - 1] || 1;
    let lo = Math.min(...ys), hi = Math.max(...ys);
    if (hi - lo < 30) hi = lo + 30;
    const yt = niceTicks(lo, hi, opts.compact ? 3 : 4);
    const y0 = yt[0], y1 = yt[yt.length - 1];
    const xt = niceTicks(0, xMax, Math.max(3, Math.floor((W - m.l) / 70))).filter(v => v <= xMax + 1e-9);
    const X = v => m.l + (v / xMax) * (W - m.l - m.r);
    const Y = v => m.t + (1 - (v - y0) / (y1 - y0)) * (H - m.t - m.b);
    const du = u === 'imperial' ? 'mi' : 'km', eu = u === 'imperial' ? 'ft' : 'm';
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${X(xs[i]).toFixed(1)},${Y(ys[i]).toFixed(1)}`).join('');
    const area = `${line}L${X(xMax).toFixed(1)},${Y(y0).toFixed(1)}L${X(0).toFixed(1)},${Y(y0).toFixed(1)}Z`;
    let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Elevation profile: ${esc(E.fmtElev(profile.gain, u))} of climbing over ${esc(E.fmtDist(pts[pts.length - 1].d, u))}">`;
    yt.forEach((v, i) => {
      const y = Y(v).toFixed(1);
      if (i > 0) svg += `<line class="gridline" x1="${m.l}" x2="${W - m.r}" y1="${y}" y2="${y}"/>`;
      svg += `<text x="${m.l - 8}" y="${y}" dy="0.32em" text-anchor="end">${tickFmt(v)}${i === yt.length - 1 ? ` ${eu}` : ''}</text>`;
    });
    xt.forEach((v, i) => {
      svg += `<text x="${X(v).toFixed(1)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : 'middle'}">${tickFmt(v)}${i === xt.length - 1 ? ` ${du}` : ''}</text>`;
    });
    svg += `<path d="${area}" style="fill:var(--c-hills);opacity:.12"/>`;
    svg += `<path d="${line}" fill="none" style="stroke:var(--c-hills)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    svg += `<line class="baseline" x1="${m.l}" x2="${W - m.r}" y1="${Y(y0).toFixed(1)}" y2="${Y(y0).toFixed(1)}"/>`;
    svg += `<line class="xhair" y1="${m.t}" y2="${H - m.b}" x1="-10" x2="-10" visibility="hidden"/>`;
    svg += `<circle class="dot" r="4" cx="-10" cy="-10" style="fill:var(--c-hills);stroke:var(--surface)" stroke-width="2" visibility="hidden"/>`;
    svg += `<rect class="hover" x="${m.l}" y="0" width="${W - m.l - m.r}" height="${H - m.b}" fill="transparent"/>`;
    svg += '</svg>';
    host.innerHTML = svg;

    const s = $('svg', host), hair = $('.xhair', host), dot = $('.dot', host), hit = $('.hover', host);
    const move = ev => {
      const rect = s.getBoundingClientRect();
      const px = (ev.clientX - rect.left) * (W / rect.width);
      const v = clamp(((px - m.l) / (W - m.l - m.r)) * xMax, 0, xMax);
      const i = clamp(Math.round((v / xMax) * (pts.length - 1)), 0, pts.length - 1);
      const a = pts[Math.max(0, i - 3)], b = pts[Math.min(pts.length - 1, i + 3)];
      const grade = b.d > a.d ? ((b.e - a.e) / ((b.d - a.d) * 1000)) * 100 : 0;
      const x = X(xs[i]), y = Y(ys[i]);
      hair.setAttribute('x1', x); hair.setAttribute('x2', x); hair.setAttribute('visibility', 'visible');
      dot.setAttribute('cx', x); dot.setAttribute('cy', y); dot.setAttribute('visibility', 'visible');
      showTip(
        `<div class="tv">${esc(E.fmtElev(pts[i].e, u))}</div><div class="tl">at ${esc(E.fmtDist(pts[i].d, u))} · ${grade >= 0 ? '+' : ''}${grade.toFixed(1)}% grade</div>`,
        rect.left + (x * rect.width) / W, rect.top + (y * rect.height) / H
      );
    };
    const leave = () => { hair.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); hideTip(); };
    hit.addEventListener('pointermove', move);
    hit.addEventListener('pointerdown', move);
    hit.addEventListener('pointerleave', leave);
  }

  // Weekly columns: completed (solid) stacked under still-to-do (light), with an optional reference line.
  function drawColumns(host, rows, opts) {
    const W = Math.max(240, Math.round(host.clientWidth || 500));
    const H = opts.height || 180;
    const m = { l: 44, r: 8, t: 16, b: 24 };
    const maxV = Math.max(1, ...rows.map(r => r.total), opts.ref ? opts.ref.value * 1.05 : 0);
    const yt = niceTicks(0, maxV, 4);
    const y1 = yt[yt.length - 1];
    const n = rows.length;
    const pw = W - m.l - m.r;
    const band = pw / n;
    const bw = Math.min(24, Math.max(3, band * 0.66));
    const Y = v => m.t + (1 - v / y1) * (H - m.t - m.b);
    const base = Y(0);
    const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(pw / 26))));
    const solid = `var(${opts.color})`;
    const light = `color-mix(in srgb, var(${opts.color}) 32%, var(--surface))`;
    let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opts.label)}">`;
    yt.forEach((v, i) => {
      const y = Y(v).toFixed(1);
      if (i > 0) svg += `<line class="gridline" x1="${m.l}" x2="${W - m.r}" y1="${y}" y2="${y}"/>`;
      svg += `<text x="${m.l - 8}" y="${y}" dy="0.32em" text-anchor="end">${tickFmt(v)}${i === yt.length - 1 ? ` ${opts.unit}` : ''}</text>`;
    });
    rows.forEach((r, i) => {
      const cx = m.l + band * (i + 0.5);
      const x = cx - bw / 2;
      const yTot = Y(r.total), yDone = Y(r.done);
      const remaining = r.total - r.done;
      let marks = '';
      if (r.done > 0) {
        marks += remaining > y1 * 0.004
          ? `<path d="M${x},${base}V${yDone}H${x + bw}V${base}Z" style="fill:${solid}"/>`
          : `<path d="${roundedTop(x, yTot, bw, base - yTot, 4)}" style="fill:${solid}"/>`;
      }
      if (remaining > y1 * 0.004) {
        const bottom = r.done > 0 ? yDone - 2 : base;
        if (bottom - yTot >= 1) marks += `<path d="${roundedTop(x, yTot, bw, bottom - yTot, 4)}" style="fill:${light}"/>`;
      }
      svg += `<g class="col" tabindex="0" data-i="${i}" aria-label="${esc(r.aria)}"><rect class="hit" x="${(cx - band / 2).toFixed(1)}" y="${m.t}" width="${band.toFixed(1)}" height="${(H - m.t - m.b).toFixed(1)}" fill="transparent" rx="4"/>${marks}</g>`;
      if (r.current || i % every === 0) {
        svg += `<text x="${cx.toFixed(1)}" y="${H - 6}" text-anchor="middle"${r.current ? ' class="cur"' : ''}>${r.label}</text>`;
      }
    });
    svg += `<line class="baseline" x1="${m.l}" x2="${W - m.r}" y1="${base}" y2="${base}"/>`;
    if (opts.ref && opts.ref.value > 0) {
      const y = Y(opts.ref.value).toFixed(1);
      svg += `<line class="refline" x1="${m.l}" x2="${W - m.r}" y1="${y}" y2="${y}"/>`;
      svg += `<text class="reflabel" x="${m.l + 4}" y="${y}" dy="-5" text-anchor="start">${esc(opts.ref.label)}</text>`;
    }
    svg += '</svg>';
    host.innerHTML = svg;
    $$('.col', host).forEach(g => {
      const i = +g.dataset.i;
      const show = ev => {
        const rect = g.getBoundingClientRect();
        showTip(opts.tip(rows[i]), ev && ev.clientX ? ev.clientX : rect.left + rect.width / 2, rect.top + 4);
      };
      g.addEventListener('pointerenter', show);
      g.addEventListener('pointermove', show);
      g.addEventListener('pointerleave', hideTip);
      g.addEventListener('focus', () => show());
      g.addEventListener('blur', hideTip);
      g.addEventListener('click', () => jumpToWeek(i));
    });
  }

  // ------------------------------------------------------------- rendering: plan
  function renderPlan() {
    if (!state) return;
    dv = E.derive(state.settings);
    $('#setup').hidden = true;
    $('#plan').hidden = false;
    $$('[data-plan-only]').forEach(el => { el.hidden = false; });
    $$('[data-units]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.units === units())));
    renderHero();
    renderToday();
    renderCourse();
    renderCalendar();
    renderLoad();
    renderPaces();
    renderSplits();
    $('#btn-reset-moves').hidden = !state.workouts.some(w => w.date !== w.origDate);
    $('#storage-banner').hidden = storageOK;
    document.title = `${E.raceTitle(dv.s)} · Training plan`;
    $('#app-foot').textContent = storageOK
      ? 'Your plan and progress are saved in this browser. Use Export JSON to back it up or move it to another device.'
      : 'Local storage is unavailable, so changes last only until you close this page. Use Export JSON to keep a copy.';
  }

  function stat(label, value, note) {
    return `<div class="stat"><div class="stat-label">${esc(label)}</div><div class="stat-value" title="${esc(value)}">${esc(value)}</div>${note ? `<div class="stat-note">${esc(note)}</div>` : ''}</div>`;
  }

  function renderHero() {
    const s = dv.s, N = s.weeks;
    const daysTo = E.diffDays(TODAY, s.raceDate);
    let cd;
    if (daysTo > 1) cd = `<strong class="num">${daysTo}</strong> days to go`;
    else if (daysTo === 1) cd = '<strong>Tomorrow</strong>';
    else if (daysTo === 0) cd = '<strong>Race day!</strong>';
    else cd = `Race was ${-daysTo} day${daysTo === -1 ? '' : 's'} ago`;

    const runs = state.workouts.filter(w => countable(w) && (w.done || w.date >= trackFrom()));
    const done = runs.filter(w => w.done);
    const missed = runs.filter(w => statusOf(w) === 'missed').length;
    const pct = runs.length ? Math.round((done.length / runs.length) * 100) : 0;
    const timeFrac = clamp((E.diffDays(dv.start, TODAY) + 1) / (N * 7), 0, 1);
    let where;
    if (TODAY < dv.start) where = `Starts ${fmtLong(dv.start)}`;
    else if (TODAY > s.raceDate) where = 'Plan complete';
    else {
      const wi = weekIndexOf(TODAY);
      where = `Week ${wi + 1} of ${N} · ${E.PHASE_INFO[dv.weeks[wi].phase].label} · day ${E.diffDays(dv.start, TODAY) + 1} of ${N * 7}`;
    }
    const hilly = dv.pacing.hillCost >= 30;
    $('#hero').innerHTML = `
      <div class="hero-top">
        <div>
          <div class="eyebrow">${esc(E.distanceLabel(s))} · ${esc(E.LEVEL_INFO[s.level].label)} · ${N}-week plan</div>
          <h1>${esc(E.raceTitle(s))}</h1>
          <div class="hero-date">${esc(fmtLong(s.raceDate))}</div>
        </div>
        <div class="countdown">${cd}</div>
      </div>
      <div class="stats">
        ${stat('Goal time', E.fmtClock(s.targetSec), E.distanceLabel(s))}
        ${stat('Course pace', T('{p:course}'), 'average over the course')}
        ${hilly ? stat('Flat-equivalent', E.fmtClock(dv.pacing.flatTime), `${T('{p:goal}')} effort`) : stat('Goal pace', T('{p:goal}'), 'flat course')}
        ${stat('Elevation', `${fE(dv.an.gain)} ↑`, `${fE(dv.an.loss)} ↓ · ${dv.an.terrain.toLowerCase()}`)}
        ${stat('Completed', `${done.length} / ${runs.length}`, `${fD(sum(done.map(w => w.km)))} of ${fD(sum(runs.map(w => w.km)))}`)}
      </div>
      <div class="progress">
        <div class="progress-meta"><span><strong>${esc(where)}</strong></span><span>${pct}% of workouts done${missed ? ` · ${missed} missed` : ''}</span></div>
        <div class="bar" role="progressbar" aria-label="Workouts completed" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
          <span style="width:${pct}%"></span>
          ${TODAY >= dv.start && TODAY <= s.raceDate ? `<i style="left:calc(${(timeFrac * 100).toFixed(2)}% - 1px)" title="Today"></i>` : ''}
        </div>
      </div>`;
  }

  function workoutMeta(w) {
    const parts = [];
    if (w.km > 0) parts.push(`<span><b>${esc(fD(w.km))}</b></span>`);
    if (w.elev > 0) parts.push(`<span><b>${esc(fE(w.elev))}</b> climbing</span>`);
    if (w.type === 'race') parts.push(`<span>goal <b>${esc(E.fmtClock(dv.s.targetSec))}</b></span>`);
    else {
      const mins = E.estimateMinutes(w, dv);
      if (mins) parts.push(`<span>${esc(fmtMinutes(mins))}</span>`);
    }
    return parts.join('');
  }

  function typePill(w) {
    return `<span class="type-pill"><i class="sw"></i>${esc(E.TYPE_INFO[w.type].label)}</span>`;
  }

  function bigWorkout(w) {
    const toggle = w.type === 'rest' ? '' : w.done
      ? `<button class="btn" data-act="toggle" data-id="${esc(w.id)}">${ICON.check} Done · undo</button>`
      : `<button class="btn btn-primary" data-act="toggle" data-id="${esc(w.id)}">Mark complete</button>`;
    return `
      <article class="workout-big t-${w.type}${w.done ? ' is-done' : ''}">
        <div class="wb-top">${typePill(w)}<div class="wb-meta">${workoutMeta(w)}</div></div>
        <h3>${esc(w.title)}</h3>
        <p class="desc">${esc(T(w.desc))}</p>
        <p class="why">${esc(T(w.why))}</p>
        <div class="wb-actions">${toggle}<button class="btn" data-act="open" data-id="${esc(w.id)}">Details &amp; move</button></div>
      </article>`;
  }

  function upNext(fromDate, count, title) {
    const list = state.workouts.filter(w => w.date >= fromDate && w.type !== 'rest').slice(0, count);
    if (!list.length) return '';
    return `<div class="upnext"><h4>${esc(title)}</h4>${list.map(w => `
      <button class="upnext-row t-${w.type}" data-act="open" data-id="${esc(w.id)}">
        <span class="when">${esc(relDay(w.date))}</span>
        <span class="what"><i class="sw"></i><span>${esc(w.title)}</span></span>
        <span class="amt">${w.km ? esc(fD(w.km)) : w.dur ? `${w.dur} min` : ''}</span>
      </button>`).join('')}</div>`;
  }

  function renderToday() {
    const s = dv.s, N = s.weeks;
    let html;
    if (TODAY < dv.start) {
      const n = E.diffDays(TODAY, dv.start);
      html = `<div class="today-head"><div><div class="eyebrow">Today · ${esc(fmtShort(TODAY))}</div><h2>Your plan starts ${n === 1 ? 'tomorrow' : `in ${n} days`}</h2></div><span class="muted">${esc(fmtLong(dv.start))}</span></div>
        <p class="muted">Keep running easily until then. Here's how the plan opens:</p>${upNext(dv.start, 4, 'First up')}`;
    } else if (TODAY > s.raceDate) {
      const race = state.workouts.find(w => w.type === 'race');
      const runs = state.workouts.filter(w => countable(w) && (w.done || w.date >= trackFrom())), done = runs.filter(w => w.done);
      html = `<div class="today-head"><div><div class="eyebrow">Today · ${esc(fmtShort(TODAY))}</div><h2>Plan complete</h2></div><span class="muted">Race day was ${esc(fmtShort(s.raceDate))}</span></div>
        <p>You completed <b>${done.length}</b> of ${runs.length} workouts and ran <b>${esc(fD(sum(done.map(w => w.km))))}</b>.</p>
        ${race && !race.done ? `<div class="nudge"><span>Did you run the race? Mark it complete and add your result in its notes.</span><button class="btn" data-act="open" data-id="${esc(race.id)}">Open race day</button></div>` : ''}
        <div class="wb-actions" style="margin-top:14px"><button class="btn btn-primary" data-act="edit">Plan the next race</button><button class="btn" data-act="export">Export this plan</button></div>`;
    } else {
      const wi = weekIndexOf(TODAY), wk = dv.weeks[wi];
      const todays = onDate(TODAY);
      html = `<div class="today-head"><div><div class="eyebrow">Today · Week ${wi + 1} of ${N} · ${esc(E.PHASE_INFO[wk.phase].label)}${wk.down ? ' (recovery week)' : ''}</div><h2>${esc(fmtLong(TODAY))}</h2></div><span class="muted">Day ${E.diffDays(dv.start, TODAY) + 1} of ${N * 7}</span></div>`;
      html += todays.length ? todays.map(bigWorkout).join('') : '<p class="muted">Nothing is scheduled today.</p>';
      const y = E.addDays(TODAY, -1);
      if (y >= trackFrom()) {
        const missed = onDate(y).filter(w => countable(w) && !w.done);
        missed.forEach(w => {
          html += `<div class="nudge"><span>Yesterday's <b>${esc(w.title)}</b> isn't marked done.</span>
            <span class="wb-actions" style="margin:0"><button class="btn" data-act="toggle" data-id="${esc(w.id)}">Mark done</button><button class="btn" data-act="move-today" data-id="${esc(w.id)}">Move to today</button></span></div>`;
        });
      }
      html += upNext(E.addDays(TODAY, 1), 3, 'Coming up');
    }
    $('#today').innerHTML = html;
  }

  function renderCourse() {
    const an = dv.an, u = units();
    const thirds = an.thirds.map(t => `${Math.round(t * 100)}%`).join(' · ');
    const bc = an.biggestClimb;
    $('#course').innerHTML = `
      <div class="card-head"><h2>Race course profile</h2><span class="card-sub">${esc(an.terrain)} · ${esc(fE(an.gain))} up · ${esc(fE(an.loss))} down${dv.profile.custom ? ' · custom profile' : ''}</span></div>
      <div class="chart" id="profile-chart"></div>
      <div class="profile-stats">
        ${stat('Average climbing', E.fmtGradient(an.gpk, u))}
        ${stat('Steepest stretch', `${(an.steepUp * 100).toFixed(1)}%`, `descent ${(an.steepDown * 100).toFixed(1)}%`)}
        ${stat('Biggest climb', fE(bc.gain), bc.gain > 0 ? `${E.fmtDist(bc.from, u, false)}–${fD(bc.to)}` : '')}
        ${stat('Climbing by third', an.gain > 0 ? thirds : '—', 'early · middle · late')}
      </div>
      <h3 style="font-size:14px;margin-top:18px">How this plan adapts to your course</h3>
      <ul class="adapt">${E.planInsights(dv, state.workouts).map(t => `<li>${esc(T(t))}</li>`).join('')}</ul>`;
    drawProfile($('#profile-chart'), dv.profile, u, { height: 190 });
  }

  function chipHTML(w) {
    const st = statusOf(w);
    const meta = [];
    if (w.km > 0) meta.push(esc(fD(w.km)));
    if (w.elev > 0) meta.push(`↑ ${esc(fE(w.elev))}`);
    if (w.type === 'cross' && w.dur) meta.push(`${w.dur} min`);
    const flags = [];
    if (w.date !== w.origDate) flags.push(`<span title="Originally ${esc(fmtShort(w.origDate))}">↔ moved</span>`);
    if (st === 'missed') flags.push('<span>missed</span>');
    if (w.notes) flags.push('<span>✎ note</span>');
    const label = `${w.title}, ${fmtShort(w.date)}${w.done ? ', done' : ''}`;
    const check = w.type === 'rest' ? '' :
      `<button type="button" class="check" data-act="toggle" data-id="${esc(w.id)}" aria-pressed="${w.done}" aria-label="${w.done ? 'Mark not done' : 'Mark done'}: ${esc(w.title)}" title="${w.done ? 'Done. Click to undo.' : 'Mark done'}">${ICON.check}</button>`;
    return `<div class="chip t-${w.type}${w.done ? ' is-done' : ''}${st === 'missed' ? ' is-missed' : ''}" data-id="${esc(w.id)}" draggable="${w.type !== 'race'}">
      ${check}
      <div class="chip-body" role="button" tabindex="0" data-act="open" data-id="${esc(w.id)}" aria-label="${esc(label)}. Open details.">
        <div class="chip-title">${esc(w.title)}</div>
        ${meta.length ? `<div class="chip-meta">${meta.join(' · ')}</div>` : ''}
        ${flags.length ? `<div class="chip-flags">${flags.join('')}</div>` : ''}
      </div>
    </div>`;
  }

  function weekHTML(wk, isCurrent) {
    const ws = inWeek(wk);
    const runs = ws.filter(countable);
    const km = sum(ws.map(w => w.km)), el = sum(ws.map(w => w.elev));
    const info = E.PHASE_INFO[wk.phase];
    let days = '';
    for (let d = 0; d < 7; d++) {
      const date = E.addDays(wk.start, d);
      const dt = dateObj(date);
      const cls = `day${date < TODAY ? ' is-past' : ''}${date === TODAY ? ' is-today' : ''}`;
      days += `<div class="${cls}" data-date="${date}" id="day-${date}">
        <div class="day-label"><span><b>${DOW[dt.getUTCDay()]}</b> ${MON[dt.getUTCMonth()]} ${dt.getUTCDate()}</span>${date === TODAY ? '<span class="today-tag">Today</span>' : ''}</div>
        ${onDate(date).map(chipHTML).join('')}
      </div>`;
    }
    return `<section class="week${isCurrent ? ' is-current' : ''}" id="week-${wk.index + 1}" aria-label="Week ${wk.index + 1}">
      <div class="week-head">
        <div class="week-title">
          <h3>Week ${wk.index + 1}</h3>
          <span class="phase-tag">${esc(info.label)}${wk.down ? ' · recovery' : ''}</span>
          ${isCurrent ? '<span class="phase-tag">This week</span>' : ''}
          <span class="week-blurb">${esc(wk.down ? 'A lighter week so your body can absorb the training.' : info.blurb)}</span>
        </div>
        <div class="week-stats"><span><b>${esc(fD(km))}</b></span>${el > 0 ? `<span><b>${esc(fE(el))}</b> climbing</span>` : ''}<span><b>${runs.filter(w => w.done).length}/${runs.length}</b> done</span></div>
      </div>
      <div class="days">${days}</div>
    </section>`;
  }

  function currentWeekIndex() {
    return TODAY >= dv.start && TODAY <= dv.s.raceDate ? weekIndexOf(TODAY) : -1;
  }

  function renderCalendar() {
    $('#type-legend').innerHTML = TYPE_ORDER.map(t => `<span class="t-${t}"><i class="sw"></i>${esc(E.TYPE_INFO[t].label)}</span>`).join('');
    const cur = currentWeekIndex();
    const pastCount = Math.max(0, cur);
    let html = '';
    if (pastCount > 0) {
      html += `<button class="btn btn-ghost past-toggle" data-act="toggle-past" aria-expanded="${showPast}">${showPast ? 'Hide' : 'Show'} ${pastCount} earlier week${pastCount === 1 ? '' : 's'}</button>`;
    }
    dv.weeks.forEach((wk, i) => {
      if (!showPast && i < pastCount) return;
      html += weekHTML(wk, i === cur);
    });
    $('#calendar').innerHTML = html;
  }

  function renderLoad() {
    const u = units();
    const cur = currentWeekIndex();
    const rows = dv.weeks.map((wk, i) => {
      const ws = inWeek(wk), done = ws.filter(w => w.done);
      return { wk, i, current: i === cur, km: sum(ws.map(w => w.km)), kmDone: sum(done.map(w => w.km)), el: sum(ws.map(w => w.elev)), elDone: sum(done.map(w => w.elev)) };
    });
    const phase = r => `${E.PHASE_INFO[r.wk.phase].label}${r.wk.down ? ', recovery' : ''}`;
    const du = u === 'imperial' ? 'mi' : 'km', eu = u === 'imperial' ? 'ft' : 'm';
    const legend = color => `<span class="legend" style="display:inline-flex;margin-left:10px;font-weight:400">
      <span><i style="background:var(${color})"></i>Completed</span>
      <span><i style="background:color-mix(in srgb, var(${color}) 32%, var(--surface))"></i>Planned</span></span>`;
    $('#dist-chart-title').innerHTML = `Distance per week ${legend('--c-long')}`;
    $('#elev-chart-title').innerHTML = `Climbing per week ${legend('--c-hills')}`;
    $('#load-legend').innerHTML = '<span class="muted">Hover a week for details; click to jump to it.</span>';
    drawColumns($('#dist-chart'), rows.map(r => ({
      label: r.i + 1, current: r.current,
      total: E.distValue(r.km, u), done: E.distValue(r.kmDone, u),
      aria: `Week ${r.i + 1}: ${fD(r.km)} planned, ${fD(r.kmDone)} done`, r,
    })), {
      color: '--c-long', unit: du, label: 'Distance per week',
      tip: row => `<div class="tv">${esc(fD(row.r.km))}</div><div class="tl">Week ${row.r.i + 1} · ${esc(phase(row.r))}</div><div class="tl">${esc(fD(row.r.kmDone))} completed</div>`,
    });
    drawColumns($('#elev-chart'), rows.map(r => ({
      label: r.i + 1, current: r.current,
      total: E.elevValue(r.el, u), done: E.elevValue(r.elDone, u),
      aria: `Week ${r.i + 1}: ${fE(r.el)} climbing planned, ${fE(r.elDone)} done`, r,
    })), {
      color: '--c-hills', unit: eu, label: 'Climbing per week',
      ref: dv.an.gain >= 20 ? { value: E.elevValue(dv.an.gain, u), label: `Race: ${fE(dv.an.gain)}` } : null,
      tip: row => `<div class="tv">${esc(fE(row.r.el))}</div><div class="tl">Week ${row.r.i + 1} · ${esc(phase(row.r))}</div><div class="tl">${esc(fE(row.r.elDone))} completed</div>`,
    });
  }

  function renderPaces() {
    const hilly = dv.pacing.hillCost >= 30;
    const rows = [
      ['Easy', '{p:easy}', 'Easy runs, warm-ups, recovery'],
      ['Long run', '{p:long}', 'Long runs'],
      ['Goal race pace', '{p:goal}', hilly ? 'Race-pace work on flat ground' : 'Race-pace segments and repeats'],
    ];
    if (hilly) rows.push(['Course average', '{p:course}', 'Your average over the hilly course']);
    if (dv.cat === 'ultra') rows.push(['Marathon', '{p:marathon}', 'Progression-run finishes']);
    rows.push(
      ['Tempo / threshold', '{p:threshold}', 'Tempo runs, cruise intervals'],
      ['10K', '{p:tenK}', 'Fartlek surges'],
      ['5K / interval', '{p:interval}', 'Intervals; effort for hill repeats'],
    );
    $('#paces').innerHTML = `
      <div class="card-head"><h2>Training paces</h2><span class="card-sub">From your goal of ${esc(E.fmtClock(dv.s.targetSec))}</span></div>
      <div class="table-wrap" style="max-height:none"><table>
        <thead><tr><th>Zone</th><th class="r">Pace</th><th>Used for</th></tr></thead>
        <tbody>${rows.map(r => `<tr><td class="zone-name">${esc(r[0])}</td><td class="r">${esc(T(r[1]))}</td><td class="muted">${esc(r[2])}</td></tr>`).join('')}</tbody>
      </table></div>
      <p class="muted" style="font-size:12.5px;margin-top:10px">Paces are estimates based on your goal time${hilly ? ' (adjusted to a flat-course equivalent)' : ''}. On hills, trails, heat or wind, run by effort rather than pace.</p>`;
  }

  function renderSplits() {
    const u = units();
    const splits = E.raceSplits(dv.s, dv.profile, dv.pacing, u);
    const unitKm = u === 'imperial' ? E.KM_PER_MI : 1;
    const label = u === 'imperial' ? 'Mile' : 'Km';
    let at = 0;
    const rows = splits.map(sp => {
      at += sp.lenKm;
      const partial = sp.lenKm < unitKm * 0.98;
      return `<tr><td>${partial ? esc(E.fmtDist(at, u, false)) : sp.idx}</td>
        <td class="r">${E.elevValue(sp.gain, u) >= 2.5 ? '+' + esc(fE(sp.gain)) : '–'}</td>
        <td class="r">${E.elevValue(sp.loss, u) >= 2.5 ? '−' + esc(fE(sp.loss)) : '–'}</td>
        <td class="r"><b>${esc(E.fmtPace(sp.pace, u, false))}</b></td>
        <td class="r">${esc(E.fmtClock(sp.cum))}</td></tr>`;
    }).join('');
    $('#splits').innerHTML = `
      <div class="card-head"><h2 id="splits-title">Race-day pacing plan</h2><span class="card-sub">Even effort, adjusted for grade</span></div>
      <p class="muted" style="font-size:13px;margin-bottom:10px">Each ${label.toLowerCase()} is paced for its climbs and descents, and the splits add up to your goal of ${esc(E.fmtClock(dv.s.targetSec))}. Run the hills by feel and use these as checkpoints.</p>
      <div class="table-wrap"><table>
        <thead><tr><th>${label}</th><th class="r">Climb</th><th class="r">Descent</th><th class="r">Pace /${u === 'imperial' ? 'mi' : 'km'}</th><th class="r">Elapsed</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>`;
  }

  function jumpToWeek(i) {
    const cur = currentWeekIndex();
    if (i < cur && !showPast) { showPast = true; renderCalendar(); }
    const el = document.getElementById(`week-${i + 1}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function jumpToToday() {
    if (!dv) return;
    const target = TODAY < dv.start ? dv.start : TODAY > dv.s.raceDate ? dv.s.raceDate : TODAY;
    if (!document.getElementById(`day-${target}`)) { showPast = true; renderCalendar(); }
    const el = document.getElementById(`day-${target}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
  }

  // ------------------------------------------------------------- dialog
  let dlgId = null;
  let notesTimer = null;
  const dlg = $('#dlg');

  function openDialog(id) {
    dlgId = id;
    renderDialog();
    if (!dlg.open) dlg.showModal();
  }
  function refreshDialog() { if (dlg.open && dlgId) renderDialog(); }

  function renderDialog() {
    const w = byId(dlgId);
    if (!w) { dlg.close(); return; }
    const wi = weekIndexOf(w.date), wk = dv.weeks[wi];
    const moved = w.date !== w.origDate;
    const st = statusOf(w);
    const stats = [];
    if (w.km) stats.push(stat('Distance', fD(w.km)));
    if (w.elev) stats.push(stat('Climbing', fE(w.elev)));
    if (w.type === 'race') stats.push(stat('Goal time', E.fmtClock(dv.s.targetSec)), stat('Course pace', T('{p:course}')));
    else if (w.type === 'cross') stats.push(stat('Duration', `${w.dur} min`));
    else if (w.type !== 'rest') stats.push(stat('Estimated time', fmtMinutes(E.estimateMinutes(w, dv))));
    const prev = E.addDays(w.date, -1), next = E.addDays(w.date, 1);
    const statusTxt = w.done
      ? `Completed${w.doneAt && localISO(w.doneAt) ? ` ${fmtShort(localISO(w.doneAt))}` : ''}`
      : st === 'missed' ? 'Not marked done'
        : st === 'skipped' ? 'Before you started this plan'
          : st === 'rest' ? (w.date < TODAY ? 'Rest day' : E.diffDays(TODAY, w.date) === 0 ? 'Rest day today' : 'Rest day coming up')
            : st === 'today' ? 'Scheduled for today'
              : E.diffDays(TODAY, w.date) === 1 ? 'Coming up tomorrow' : `Coming up in ${E.diffDays(TODAY, w.date)} days`;
    $('#dlg-body').innerHTML = `
      <div class="dlg">
        <div class="dlg-head t-${w.type}">
          <div>
            ${typePill(w)}
            <h2 id="dlg-title">${esc(w.title)}</h2>
            <div class="dlg-date">${esc(fmtLong(w.date))} · Week ${wi + 1} · ${esc(E.PHASE_INFO[wk ? wk.phase : w.phase].label)}${moved ? ` · moved from ${esc(fmtShort(w.origDate))}` : ''}</div>
          </div>
          <button class="dlg-close" data-act="close" aria-label="Close">${ICON.close}</button>
        </div>
        ${stats.length ? `<div class="dlg-stats">${stats.join('')}</div>` : ''}
        <div class="dlg-section"><h4>Workout</h4><p>${esc(T(w.desc))}</p></div>
        <div class="dlg-section"><h4>Why it matters</h4><p class="muted">${esc(T(w.why))}</p></div>
        ${w.type === 'race'
          ? '<div class="dlg-section"><button class="btn" data-act="goto-splits">See the race-day pacing plan</button></div>'
          : `<div class="dlg-section"><h4>Reschedule</h4>
              <div class="move-row">
                <button class="btn" data-act="move" data-date="${prev}" ${prev < dv.start ? 'disabled' : ''}>← Day earlier</button>
                <button class="btn" data-act="move" data-date="${next}" ${next > dv.s.raceDate ? 'disabled' : ''}>Day later →</button>
                <input type="date" id="dlg-date" value="${w.date}" min="${dv.start}" max="${dv.s.raceDate}" aria-label="New date">
                <button class="btn" data-act="move-picked">Move</button>
                ${moved ? '<button class="btn btn-ghost" data-act="restore">Back to original day</button>' : ''}
              </div>
              <p class="muted" style="font-size:12px;margin-top:6px">If the new day already has a workout, the two swap places.</p>
            </div>`}
        <div class="dlg-section"><h4><label for="dlg-notes">Notes</label></h4>
          <textarea class="notes" id="dlg-notes" placeholder="How did it go? Splits, how you felt, the weather…">${esc(w.notes)}</textarea></div>
        <div class="dlg-foot">
          <span class="muted">${esc(statusTxt)}</span>
          ${w.type === 'rest' ? '' : w.done
            ? `<button class="btn" data-act="toggle" data-id="${esc(w.id)}">Mark not done</button>`
            : `<button class="btn btn-primary" data-act="toggle" data-id="${esc(w.id)}">${ICON.check} Mark complete</button>`}
        </div>
      </div>`;
  }

  function flushNotes() {
    clearTimeout(notesTimer);
    const ta = $('#dlg-notes');
    const w = dlgId && byId(dlgId);
    if (ta && w && w.notes !== ta.value) { w.notes = ta.value.slice(0, 5000); saveState(); }
  }

  dlg.addEventListener('click', e => {
    if (e.target === dlg) { dlg.close(); return; }
    const a = e.target.closest('[data-act]');
    if (!a || a.disabled) return;
    const w = byId(dlgId);
    switch (a.dataset.act) {
      case 'close': dlg.close(); break;
      case 'toggle': flushNotes(); setDone(w.id, !w.done); break;
      case 'move': flushNotes(); moveWorkout(w.id, a.dataset.date); break;
      case 'move-picked': flushNotes(); moveWorkout(w.id, $('#dlg-date').value); break;
      case 'restore': flushNotes(); moveWorkout(w.id, w.origDate); break;
      case 'goto-splits': dlg.close(); $('#splits').scrollIntoView({ behavior: 'smooth', block: 'start' }); break;
    }
  });
  dlg.addEventListener('input', e => {
    if (e.target.id !== 'dlg-notes') return;
    clearTimeout(notesTimer);
    notesTimer = setTimeout(flushNotes, 400);
  });
  dlg.addEventListener('close', () => {
    flushNotes();
    mountToast();
    dlgId = null;
    if (state) renderPlan();
  });

  // ------------------------------------------------------------- plan interactions
  function onPlanClick(e) {
    const a = e.target.closest('[data-act]');
    if (!a) return;
    const id = a.dataset.id;
    switch (a.dataset.act) {
      case 'toggle': { const w = byId(id); if (w) setDone(id, !w.done); break; }
      case 'open': openDialog(id); break;
      case 'move-today': moveWorkout(id, TODAY); break;
      case 'toggle-past': showPast = !showPast; renderCalendar(); break;
      case 'edit': showSetup(true); break;
      case 'export': exportJSON(); break;
    }
  }
  ['#today', '#calendar'].forEach(sel => $(sel).addEventListener('click', onPlanClick));
  // The chip body is a div (Firefox won't start a drag from a <button>), so give it button keys.
  $('#calendar').addEventListener('keydown', e => {
    const t = e.target;
    if ((e.key === 'Enter' || e.key === ' ') && t.matches('[role="button"][data-act]')) { e.preventDefault(); t.click(); }
  });

  // Drag and drop between days (swap semantics).
  let dragId = null;
  const cal = $('#calendar');
  const clearDrop = () => $$('.day.drop-ok', cal).forEach(d => d.classList.remove('drop-ok'));
  cal.addEventListener('dragstart', e => {
    const chip = e.target.closest && e.target.closest('.chip[draggable="true"]');
    if (!chip) return;
    dragId = chip.dataset.id;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragId);
    requestAnimationFrame(() => chip.classList.add('dragging'));
  });
  cal.addEventListener('dragend', () => {
    dragId = null;
    clearDrop();
    $$('.chip.dragging', cal).forEach(c => c.classList.remove('dragging'));
  });
  cal.addEventListener('dragover', e => {
    if (!dragId) return;
    const day = e.target.closest('.day');
    if (!day) return;
    const hasRace = onDate(day.dataset.date).some(w => w.type === 'race');
    if (hasRace) return; // not a valid drop target
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (!day.classList.contains('drop-ok')) { clearDrop(); day.classList.add('drop-ok'); }
  });
  cal.addEventListener('dragleave', e => {
    const day = e.target.closest('.day');
    if (day && !day.contains(e.relatedTarget)) day.classList.remove('drop-ok');
  });
  cal.addEventListener('drop', e => {
    const day = e.target.closest('.day');
    if (!day || !dragId) return;
    e.preventDefault();
    const id = dragId;
    dragId = null;
    clearDrop();
    moveWorkout(id, day.dataset.date);
  });

  // ------------------------------------------------------------- import / export
  function exportJSON() {
    if (!state) return;
    const data = {
      app: APP_ID, version: 1, exportedAt: new Date().toISOString(),
      createdAt: state.createdAt, updatedAt: state.updatedAt, trackFrom: state.trackFrom,
      settings: state.settings, workouts: state.workouts,
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `training-plan-${slug(E.raceTitle(state.settings))}-${state.settings.raceDate}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast('Plan exported as JSON.');
  }

  async function importFile(file) {
    let plan;
    try {
      plan = sanitizePlan(JSON.parse(await file.text()));
    } catch (err) {
      alert(`Could not import that file.\n\n${err.message}`);
      return;
    }
    if (state && !confirm(`Replace your current plan with "${E.raceTitle(plan.settings)}" (race on ${fmtLong(plan.settings.raceDate)}) from this file? Export first if you want to keep the current one.`)) return;
    if (dlg.open) dlg.close();
    state = plan;
    showPast = false;
    saveState();
    renderPlan();
    window.scrollTo(0, 0);
    toast(`Imported ${plan.workouts.length} workouts.`);
  }

  // ------------------------------------------------------------- setup form
  let formUnits = 'metric';
  let dirty = { time: false, weeks: false };
  let triedSubmit = false;
  let editingExisting = false;

  function guessUnits() {
    return /^en-us$/i.test(navigator.language || '') ? 'imperial' : 'metric';
  }

  function defaultSettings() {
    const weeks = 12;
    let date = E.addDays(TODAY, weeks * 7);
    while (E.weekday(date) !== 0) date = E.addDays(date, 1);
    return {
      raceName: '', raceDate: date, weeks, level: 'intermediate',
      distanceKey: 'half', distanceKm: 21.0975, targetSec: DEFAULT_TIMES.half[1],
      gainM: 200, shape: 'rolling', customProfile: '', longRunDay: null, units: guessUnits(),
    };
  }

  function buildFormControls() {
    $('#f-distance').innerHTML = E.DISTANCES.map(d => `<option value="${d.key}">${esc(d.label)}</option>`).join('');
    $('#f-shape').innerHTML = Object.entries(E.SHAPES).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
    $('#levels').innerHTML = E.LEVELS.map(l => `
      <label class="level-card"><input type="radio" name="level" value="${l}"><span class="lc"><b>${esc(E.LEVEL_INFO[l].label)}</b><span>${esc(E.LEVEL_INFO[l].blurb)}</span></span></label>`).join('');
    $('#f-longday').innerHTML = `<option value="">Same weekday as the race</option>${DOW_LONG.map((d, i) => `<option value="${i}">${d}</option>`).join('')}`;
  }

  function levelIndex() {
    const r = $('input[name="level"]:checked');
    return Math.max(0, E.LEVELS.indexOf(r ? r.value : 'intermediate'));
  }

  function setTime(sec) {
    sec = Math.max(0, Math.round(sec));
    $('#f-h').value = Math.floor(sec / 3600);
    $('#f-m').value = Math.floor((sec % 3600) / 60);
    $('#f-s').value = sec % 60;
  }

  function fillForm(s) {
    formUnits = s.units;
    $('#f-name').value = s.raceName || '';
    $('#f-date').value = s.raceDate || '';
    $('#f-distance').value = s.distanceKey;
    $('#f-distance-custom').value = s.distanceKey === 'custom' ? +E.distValue(s.distanceKm, s.units).toFixed(2) : '';
    setTime(s.targetSec);
    $('#f-gain').value = Math.round(E.elevValue(s.gainM, s.units));
    $('#f-shape').value = s.shape;
    $('#f-profile').value = s.customProfile || '';
    const lr = $(`input[name="level"][value="${s.level}"]`);
    if (lr) lr.checked = true;
    $('#f-weeks').value = s.weeks;
    $('#f-longday').value = s.longRunDay === null || s.longRunDay === undefined ? '' : String(s.longRunDay);
    syncFormUnits();
  }

  function readForm() {
    const u = formUnits;
    const key = $('#f-distance').value;
    const preset = E.DISTANCES.find(d => d.key === key);
    const distanceKm = preset && preset.km ? preset.km : (+$('#f-distance-custom').value || 0) * (u === 'imperial' ? E.KM_PER_MI : 1);
    const targetSec = (+$('#f-h').value || 0) * 3600 + (+$('#f-m').value || 0) * 60 + (+$('#f-s').value || 0);
    const gainM = (+$('#f-gain').value || 0) / (u === 'imperial' ? E.FT_PER_M : 1);
    return E.normalizeSettings({
      raceName: $('#f-name').value, raceDate: $('#f-date').value, weeks: +$('#f-weeks').value,
      level: E.LEVELS[levelIndex()], distanceKey: key, distanceKm, targetSec, gainM,
      shape: $('#f-shape').value, customProfile: $('#f-profile').value, longRunDay: $('#f-longday').value, units: u,
    });
  }

  function syncFormUnits() {
    const imp = formUnits === 'imperial';
    $$('[data-unit="dist"]').forEach(el => { el.textContent = imp ? 'mi' : 'km'; });
    $$('[data-unit="elev"]').forEach(el => { el.textContent = imp ? 'ft' : 'm'; });
    $('#profile-units').textContent = imp ? '(distance in miles, elevation in feet)' : '(distance in km, elevation in m)';
    $$('[data-funits]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.funits === formUnits)));
  }

  function switchFormUnits(next) {
    if (next === formUnits) return;
    const s = readForm(); // values in the old units, converted to km/m
    const parsed = E.parseCustomProfile($('#f-profile').value, formUnits);
    formUnits = next;
    if (s.distanceKey === 'custom' && s.distanceKm > 0) $('#f-distance-custom').value = +E.distValue(s.distanceKm, next).toFixed(2);
    $('#f-gain').value = Math.round(E.elevValue(s.gainM, next));
    if (parsed.pts.length) {
      $('#f-profile').value = parsed.pts.map(p => `${+E.distValue(p.d, next).toFixed(3)}, ${+E.elevValue(p.e, next).toFixed(1)}`).join('\n');
    }
    syncFormUnits();
    updateFormPreview();
  }

  function applyDefaults() {
    const key = $('#f-distance').value;
    const L = levelIndex();
    if (!dirty.time) {
      if (DEFAULT_TIMES[key]) setTime(DEFAULT_TIMES[key][L]);
      else {
        const km = readForm().distanceKm;
        if (km > 0) setTime(DEFAULT_TIMES.half[L] * Math.pow(km / 21.0975, 1.06));
      }
    }
    if (!dirty.weeks && DEFAULT_WEEKS[key]) $('#f-weeks').value = DEFAULT_WEEKS[key];
  }

  function updateFormPreview() {
    const s = readForm();
    const u = formUnits;
    $('#custom-distance-wrap').hidden = s.distanceKey !== 'custom';
    $('#custom-profile-wrap').hidden = s.shape !== 'custom';
    $('#f-gain').disabled = s.shape === 'custom';
    $('#gain-hint').textContent = s.shape === 'custom' ? 'Calculated from your profile points.' : 'Check the race website or a course GPX file.';

    $('#pace-hint').textContent = s.targetSec > 0 && s.distanceKm > 0 ? `Average pace ${E.fmtPace(s.targetSec / s.distanceKm, u)}` : '';

    if (E.isValidISO(s.raceDate)) {
      const rawWeeks = +$('#f-weeks').value || s.weeks;
      const wks = clamp(Math.round(rawWeeks), E.MIN_WEEKS, E.MAX_WEEKS);
      const start = E.addDays(s.raceDate, -(wks * 7 - 1));
      const n = E.diffDays(TODAY, start);
      const when = n > 1 ? `starts in ${n} days` : n === 1 ? 'starts tomorrow' : n === 0 ? 'starts today' : 'started in the past';
      $('#weeks-hint').textContent = `${fmtShort(start)} → ${fmtShort(s.raceDate)} (${when}). ${s.distanceKm > 0 ? `Recommended: ${E.recommendedWeeks(s.distanceKm)}+ weeks.` : ''}`;
      $('#f-longday').options[0].textContent = `Same weekday as the race (${DOW_LONG[E.weekday(s.raceDate)]})`;
    } else {
      $('#weeks-hint').textContent = 'Pick a race date to see when the plan starts.';
    }

    const host = $('#form-profile-chart');
    if (s.distanceKm > 0) {
      const prof = E.buildProfile(s);
      const an = E.analyzeProfile(prof, s.distanceKm);
      if (s.shape === 'custom' && prof.custom) $('#f-gain').value = Math.round(E.elevValue(prof.gain, u));
      drawProfile(host, prof, u, { height: 140, compact: true });
      $('#form-profile-stats').textContent = s.shape === 'custom' && !prof.custom
        ? 'Add at least two profile points to see your course.'
        : `${an.terrain}: ${E.fmtElev(an.gain, u)} up and ${E.fmtElev(an.loss, u)} down, about ${E.fmtGradient(an.gpk, u)} of climbing on average.`;
    } else {
      host.innerHTML = '';
      $('#form-profile-stats').textContent = 'Choose a distance to preview the course.';
    }
    showFormMessages(s);
  }

  function formErrors(s) {
    const v = E.validateSettings(s, TODAY);
    const rawWeeks = +$('#f-weeks').value;
    if (!(rawWeeks >= E.MIN_WEEKS && rawWeeks <= E.MAX_WEEKS)) v.errors.push({ field: 'weeks', msg: `Choose between ${E.MIN_WEEKS} and ${E.MAX_WEEKS} weeks.` });
    return v;
  }

  function showFormMessages(s) {
    const v = formErrors(s);
    $$('[data-err]').forEach(el => { el.textContent = ''; });
    $$('.input.invalid').forEach(el => el.classList.remove('invalid'));
    const fieldEl = { raceDate: '#f-date', distance: '#f-distance-custom', targetTime: '#f-h', customProfile: '#f-profile', weeks: '#f-weeks' };
    if (triedSubmit) {
      v.errors.forEach(er => {
        const slot = $(`[data-err="${er.field}"]`);
        if (slot) slot.textContent = er.msg;
        const el = fieldEl[er.field] && $(fieldEl[er.field]);
        if (el) el.classList.add('invalid');
      });
    }
    const msgs = [];
    if (triedSubmit && v.errors.some(er => er.field === 'weeks')) msgs.push(`<div class="error">Choose between ${E.MIN_WEEKS} and ${E.MAX_WEEKS} weeks.</div>`);
    v.warnings.forEach(w => msgs.push(`<div class="warn">${esc(w)}</div>`));
    $('#form-msgs').innerHTML = msgs.join('');
    return v;
  }

  function showSetup(fromPlan) {
    editingExisting = !!fromPlan && !!state;
    triedSubmit = false;
    if (dlg.open) dlg.close();
    dirty = { time: editingExisting, weeks: editingExisting };
    fillForm(editingExisting ? state.settings : defaultSettings());
    $('#plan').hidden = true;
    $('#setup').hidden = false;
    $$('[data-plan-only]').forEach(el => { el.hidden = true; });
    $('#btn-cancel').hidden = !editingExisting;
    $('#btn-delete').hidden = !editingExisting;
    $('#setup-title').textContent = editingExisting ? 'Edit your plan' : 'Build your race training plan';
    $('#btn-generate').textContent = editingExisting ? 'Rebuild plan' : 'Create my plan';
    document.title = 'Race Training Plan';
    $('#app-foot').textContent = 'Plans are saved in this browser. Nothing is sent anywhere.';
    window.scrollTo(0, 0);
    updateFormPreview();
  }

  function submitForm(e) {
    e.preventDefault();
    triedSubmit = true;
    const s = readForm();
    const v = showFormMessages(s);
    if (v.errors.length) {
      const first = $('.input.invalid') || $('#form-msgs .error');
      if (first) { first.scrollIntoView({ behavior: 'smooth', block: 'center' }); if (first.focus) first.focus({ preventScroll: true }); }
      return;
    }
    if (editingExisting && !confirm('Rebuild the plan with these settings?\n\nCompleted marks and notes carry over to workouts that are unchanged. Moved workouts go back to their original days.')) return;
    const plan = E.generatePlan(s);
    if (editingExisting && state) {
      const old = new Map(state.workouts.map(w => [w.id, w]));
      plan.workouts.forEach(w => {
        const o = old.get(w.id);
        if (o && o.type === w.type) { w.done = o.done; w.doneAt = o.doneAt; w.notes = o.notes; }
      });
    }
    const newStart = E.addDays(plan.settings.raceDate, -(plan.settings.weeks * 7 - 1));
    const prevTrack = editingExisting && state && state.trackFrom ? state.trackFrom : TODAY;
    state = {
      app: APP_ID, version: 1, settings: plan.settings, workouts: plan.workouts,
      trackFrom: prevTrack > newStart ? prevTrack : newStart,
      createdAt: editingExisting && state ? state.createdAt : new Date().toISOString(), updatedAt: null,
    };
    showPast = false;
    saveState();
    renderPlan();
    window.scrollTo(0, 0);
    toast(editingExisting ? 'Plan rebuilt.' : 'Your plan is ready. Today is highlighted in the calendar.');
  }

  function wireForm() {
    const form = $('#setup-form');
    form.addEventListener('submit', submitForm);
    form.addEventListener('input', e => {
      if (['f-h', 'f-m', 'f-s'].includes(e.target.id)) dirty.time = true;
      if (e.target.id === 'f-weeks') dirty.weeks = true;
      if (e.target.id === 'f-distance-custom') applyDefaults();
      updateFormPreview();
    });
    form.addEventListener('change', e => {
      if (e.target.id === 'f-distance' || e.target.name === 'level') applyDefaults();
      updateFormPreview();
    });
    $('#form-units').addEventListener('click', e => {
      const b = e.target.closest('[data-funits]');
      if (b) switchFormUnits(b.dataset.funits);
    });
    $('#btn-cancel').addEventListener('click', () => { if (state) { renderPlan(); window.scrollTo(0, 0); } });
    $('#btn-delete').addEventListener('click', () => {
      if (!confirm('Delete this plan and all progress from this browser? Export it first if you want a copy.')) return;
      try { localStorage.removeItem(STORAGE_KEY); } catch (err) { /* ignore */ }
      state = null;
      dv = null;
      showSetup(false);
      toast('Plan deleted.');
    });
  }

  // ------------------------------------------------------------- top bar & global
  function wireTopbar() {
    $('#btn-today').addEventListener('click', jumpToToday);
    $('#btn-jump-today').addEventListener('click', jumpToToday);
    $('#btn-edit').addEventListener('click', () => showSetup(true));
    $('#btn-export').addEventListener('click', exportJSON);
    $('#btn-import').addEventListener('click', () => $('#file-import').click());
    $('#file-import').addEventListener('change', e => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) importFile(f);
    });
    $('#btn-reset-moves').addEventListener('click', resetMoves);
    $$('[data-units]').forEach(b => b.addEventListener('click', () => {
      if (!state || state.settings.units === b.dataset.units) return;
      state.settings.units = b.dataset.units;
      saveState();
      renderPlan();
    }));
    let resizeTimer = null;
    let lastW = window.innerWidth;
    window.addEventListener('resize', () => {
      if (window.innerWidth === lastW) return;
      lastW = window.innerWidth;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (state && !$('#plan').hidden) { drawProfile($('#profile-chart'), dv.profile, units(), { height: 190 }); renderLoad(); }
        else if (!$('#setup').hidden) updateFormPreview();
      }, 150);
    });
    window.addEventListener('scroll', hideTip, { passive: true });
  }

  // ------------------------------------------------------------- boot
  buildFormControls();
  wireForm();
  wireTopbar();
  state = loadState();
  if (state) {
    renderPlan();
  } else {
    showSetup(false);
  }
  $('#storage-banner').hidden = storageOK;
})();
