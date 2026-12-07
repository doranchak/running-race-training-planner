/*!
 * Race Training Plan — plan engine.
 *
 * Pure functions with no DOM access, so the same file runs in the browser
 * (as window.PlanEngine) and in Node (module.exports) for testing.
 * Internally everything is kilometres, metres and seconds; conversion to
 * miles/feet happens only when text is rendered.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PlanEngine = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------- constants
  const KM_PER_MI = 1.609344;
  const FT_PER_M = 3.28084;
  const MIN_WEEKS = 4;
  const MAX_WEEKS = 30;
  const PROFILE_SAMPLES = 400;

  const LEVELS = ['beginner', 'intermediate', 'advanced'];
  const LEVEL_INFO = {
    beginner: { label: 'Beginner', blurb: '4 runs + 1 cross-training day per week. One quality session that alternates hills and speed.' },
    intermediate: { label: 'Intermediate', blurb: '5 runs per week, with a speed session and a hill session every week.' },
    advanced: { label: 'Advanced', blurb: '6 runs per week, higher volume, two quality sessions and race-pace long runs.' },
  };

  const DISTANCES = [
    { key: '5k', label: '5K', km: 5 },
    { key: '10k', label: '10K', km: 10 },
    { key: 'half', label: 'Half marathon', km: 21.0975 },
    { key: 'marathon', label: 'Marathon', km: 42.195 },
    { key: '50k', label: '50K ultra', km: 50 },
    { key: 'custom', label: 'Custom distance', km: null },
  ];

  const TYPE_INFO = {
    long: { label: 'Long run' },
    speed: { label: 'Speed' },
    hills: { label: 'Hills' },
    easy: { label: 'Easy' },
    cross: { label: 'Cross-train' },
    rest: { label: 'Rest' },
    race: { label: 'Race' },
  };

  const PHASE_INFO = {
    base: { label: 'Base', blurb: 'Aerobic foundation: easy running, strides, fartlek and hill sprints.' },
    build: { label: 'Build', blurb: 'Volume rises: intervals, tempo runs and hill repeats.' },
    peak: { label: 'Peak', blurb: 'Race-specific work: goal pace and course-simulation long runs.' },
    taper: { label: 'Taper', blurb: 'Less volume, same intensity, so you arrive fresh.' },
    race: { label: 'Race week', blurb: 'Short, sharp and well rested. Trust the training.' },
  };

  // Peak long-run distance (km) by race distance, per level; linearly interpolated.
  const PEAK_X = [5, 10, 21.0975, 42.195, 50, 80, 100];
  const PEAK_LONG = [
    [8, 12, 18, 30, 32, 38, 42],
    [10, 15, 21, 32, 36, 45, 50],
    [13, 18, 24, 35, 40, 50, 55],
  ];
  const MIN_LONG = [5, 6, 8];
  const MIN_EASY = [3, 5, 6];
  const MAX_EASY = [8, 12, 16];

  // Weekly slot templates, indexed by offset from the long-run day
  // (0 = long-run day, 1 = the day after, ... 6 = the day before).
  const TEMPLATES = [
    ['long', 'rest', 'easy', 'cross', 'Q1', 'easyShort', 'rest'],
    ['long', 'rest', 'Q1', 'easy', 'Q2', 'cross', 'easyShort'],
    ['long', 'crossOptional', 'Q1', 'easyMedium', 'Q2', 'easy', 'easyStrides'],
  ];
  // Race week, indexed by days before the race.
  const RACE_WEEK = [
    { 6: 'rest', 5: 'easy', 4: 'tuneup', 3: 'cross', 2: 'easyShort', 1: 'rest', 0: 'race' },
    { 6: 'rest', 5: 'easy', 4: 'tuneup', 3: 'easy', 2: 'rest', 1: 'shakeout', 0: 'race' },
    { 6: 'easy', 5: 'tuneup', 4: 'easy', 3: 'easyStrides', 2: 'rest', 1: 'shakeout', 0: 'race' },
  ];

  // ------------------------------------------------------------------ helpers
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const pad = n => String(n).padStart(2, '0');
  const avg = a => (Array.isArray(a) ? (a[0] + a[1]) / 2 : a);
  const round5 = x => Math.max(5, Math.round(x / 5) * 5);

  function interp(x, xs, ys) {
    if (x <= xs[0]) return ys[0];
    for (let i = 1; i < xs.length; i++) {
      if (x <= xs[i]) {
        const t = (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
        return ys[i - 1] + t * (ys[i] - ys[i - 1]);
      }
    }
    return ys[ys.length - 1];
  }

  // Dates are local calendar days stored as 'YYYY-MM-DD'; arithmetic uses UTC to dodge DST.
  function parseISO(s) {
    const [y, m, d] = String(s).split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  }
  function toISO(ms) {
    const d = new Date(ms);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }
  const addDays = (iso, n) => toISO(parseISO(iso) + n * 864e5);
  const diffDays = (a, b) => Math.round((parseISO(b) - parseISO(a)) / 864e5);
  const weekday = iso => new Date(parseISO(iso)).getUTCDay();
  function isValidISO(s) {
    return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && toISO(parseISO(s)) === s;
  }
  function todayISO() {
    const d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function distCategory(km) {
    return km <= 12 ? 'short' : km <= 25 ? 'half' : km <= 45 ? 'marathon' : 'ultra';
  }

  // ------------------------------------------------------------ formatting
  function fmtClock(sec) {
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }
  function paceValue(secPerKm, units) {
    return units === 'imperial' ? secPerKm * KM_PER_MI : secPerKm;
  }
  function fmtPace(secPerKm, units, withUnit = true) {
    const v = Math.round(paceValue(secPerKm, units));
    const s = `${Math.floor(v / 60)}:${pad(v % 60)}`;
    return withUnit ? `${s} /${units === 'imperial' ? 'mi' : 'km'}` : s;
  }
  function fmtPaceRange(r, units) {
    return `${fmtPace(r[0], units, false)}–${fmtPace(r[1], units)}`;
  }
  function distValue(km, units) {
    return units === 'imperial' ? km / KM_PER_MI : km;
  }
  function fmtNum(v, maxDec = 1) {
    const f = Math.pow(10, maxDec);
    const r = Math.round(v * f) / f;
    return r.toLocaleString('en-US', { maximumFractionDigits: maxDec });
  }
  function fmtDist(km, units, withUnit = true) {
    const v = distValue(km, units);
    const s = fmtNum(v, v >= 100 ? 0 : 1);
    return withUnit ? `${s} ${units === 'imperial' ? 'mi' : 'km'}` : s;
  }
  function elevValue(m, units) {
    return units === 'imperial' ? m * FT_PER_M : m;
  }
  function fmtElev(m, units, withUnit = true) {
    const v = elevValue(m, units);
    const step = v >= 100 ? 10 : 5;
    const s = (Math.round(v / step) * step).toLocaleString('en-US');
    return withUnit ? `${s} ${units === 'imperial' ? 'ft' : 'm'}` : s;
  }
  // Climbing density: metres per km, or feet per mile.
  function fmtGradient(mPerKm, units) {
    return units === 'imperial'
      ? `${Math.round(mPerKm * FT_PER_M * KM_PER_MI)} ft/mi`
      : `${fmtNum(mPerKm, mPerKm < 10 ? 1 : 0)} m/km`;
  }
  function distanceLabel(s) {
    const preset = DISTANCES.find(d => d.key === s.distanceKey && d.km);
    if (preset && Math.abs(preset.km - s.distanceKm) < 0.01) return preset.label;
    return fmtDist(s.distanceKm, s.units);
  }
  function raceTitle(s) {
    return s.raceName ? s.raceName : `${distanceLabel(s)} race`;
  }

  // Replace {d:km} {e:m} {g:m/km} {p:zone} {goal} {race} tokens with unit-aware text.
  function renderText(str, ctx) {
    const { units, zones, pacing, settings } = ctx;
    return String(str || '').replace(/\{(\w+)(?::([^}]+))?\}/g, (m, k, arg) => {
      switch (k) {
        case 'd': return fmtDist(+arg, units);
        case 'e': return fmtElev(+arg, units);
        case 'g': return fmtGradient(+arg, units);
        case 'p': {
          const z = arg === 'course' ? pacing.coursePace : zones[arg];
          if (z == null) return m;
          return Array.isArray(z) ? fmtPaceRange(z, units) : fmtPace(z, units);
        }
        case 'goal': return fmtClock(settings.targetSec);
        case 'race': return raceTitle(settings);
        default: return m;
      }
    });
  }

  // --------------------------------------------------------------- settings
  function normalizeSettings(input) {
    const s = input || {};
    const preset = DISTANCES.find(d => d.key === s.distanceKey);
    const distanceKm = preset && preset.km ? preset.km : +s.distanceKm;
    let longRunDay = s.longRunDay;
    longRunDay = longRunDay === null || longRunDay === undefined || longRunDay === '' || isNaN(+longRunDay)
      ? null : clamp(Math.round(+longRunDay), 0, 6);
    return {
      raceName: String(s.raceName || '').trim().slice(0, 80),
      raceDate: String(s.raceDate || ''),
      weeks: clamp(Math.round(+s.weeks || 12), MIN_WEEKS, MAX_WEEKS),
      level: LEVELS.includes(s.level) ? s.level : 'intermediate',
      distanceKey: preset ? preset.key : 'custom',
      distanceKm: isFinite(distanceKm) ? distanceKm : 0,
      targetSec: Math.round(+s.targetSec || 0),
      gainM: Math.max(0, +s.gainM || 0),
      shape: SHAPES[s.shape] ? s.shape : 'rolling',
      customProfile: String(s.customProfile || '').slice(0, 200000),
      longRunDay,
      units: s.units === 'imperial' ? 'imperial' : 'metric',
    };
  }

  function recommendedWeeks(km) {
    return { short: 6, half: 8, marathon: 12, ultra: 14 }[distCategory(km)];
  }

  // Returns { errors: [{field,msg}], warnings: [string] }.
  function validateSettings(s, today) {
    const errors = [], warnings = [];
    if (!isValidISO(s.raceDate)) errors.push({ field: 'raceDate', msg: 'Choose a race date.' });
    if (!(s.distanceKm > 0.5 && s.distanceKm <= 250)) errors.push({ field: 'distance', msg: 'Enter a race distance between 0.5 and 250 km.' });
    if (!(s.targetSec > 0)) errors.push({ field: 'targetTime', msg: 'Enter a target finishing time.' });
    else if (s.distanceKm > 0) {
      const pace = s.targetSec / s.distanceKm;
      if (pace < 150) errors.push({ field: 'targetTime', msg: 'That target is faster than world-record pace. Check the time.' });
      else if (pace > 1200) errors.push({ field: 'targetTime', msg: 'That target is slower than 20 min/km. Check the time.' });
    }
    if (s.shape === 'custom') {
      const parsed = parseCustomProfile(s.customProfile, s.units);
      if (parsed.pts.length < 2) errors.push({ field: 'customProfile', msg: 'Enter at least two profile points (distance, elevation).' });
    }
    if (s.distanceKm > 0 && s.weeks < recommendedWeeks(s.distanceKm)) {
      warnings.push(`${s.weeks} weeks is short for this distance. At least ${recommendedWeeks(s.distanceKm)} weeks is recommended, and this plan assumes you are already running regularly.`);
    }
    if (isValidISO(s.raceDate) && today) {
      const start = addDays(s.raceDate, -(s.weeks * 7 - 1));
      if (s.raceDate < today) warnings.push('The race date is in the past.');
      else if (start < today) {
        const behind = Math.ceil(diffDays(start, today) / 7);
        warnings.push(`With ${s.weeks} weeks, the plan would have started ${diffDays(start, today)} days ago, so ${behind === 1 ? 'the first week is' : `the first ${behind} weeks are`} already behind you. Earlier workouts won't count as missed; you can still tick off any you did.`);
      }
    }
    return { errors, warnings };
  }

  // --------------------------------------------------------------- profile
  const TAU = Math.PI * 2;
  const roll = x => 0.5 * Math.sin(TAU * 3.3 * x) + 0.3 * Math.sin(TAU * 7.1 * x + 1.3) + 0.2 * Math.sin(TAU * 12.7 * x + 0.4);
  const ss = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const SHAPES = {
    rolling: { label: 'Rolling: climbs spread evenly', f: x => roll(x) },
    early: { label: 'Big climb early', f: x => ss(0.05, 0.32, x) - 0.7 * ss(0.4, 0.95, x) + 0.07 * roll(x) },
    middle: { label: 'Summit mid-race', f: x => ss(0.08, 0.5, x) - ss(0.5, 0.92, x) + 0.07 * roll(x) },
    late: { label: 'Big climb late', f: x => 0.1 * roll(x) + ss(0.62, 0.92, x) - 0.12 * ss(0.94, 1, x) },
    uphill: { label: 'Net uphill (point-to-point)', f: x => 4 * x + roll(x) },
    downhill: { label: 'Net downhill', f: x => -4 * x + roll(x) },
    custom: { label: 'Custom: enter profile points', f: null },
  };

  // "distance, elevation" per line, in the user's units. Non-numeric lines (headers) are skipped.
  function parseCustomProfile(text, units) {
    const pts = [];
    String(text || '').split(/\r?\n/).forEach(line => {
      const nums = line.trim().split(/[\s,;\t]+/).filter(Boolean).map(Number);
      if (nums.length >= 2 && isFinite(nums[0]) && isFinite(nums[1])) {
        pts.push({
          d: units === 'imperial' ? nums[0] * KM_PER_MI : nums[0],
          e: units === 'imperial' ? nums[1] / FT_PER_M : nums[1],
        });
      }
    });
    pts.sort((a, b) => a.d - b.d);
    const out = [];
    pts.forEach(p => {
      if (out.length && Math.abs(out[out.length - 1].d - p.d) < 1e-9) out[out.length - 1] = p;
      else out.push(p);
    });
    return { pts: out };
  }

  function gainLoss(pts) {
    let gain = 0, loss = 0;
    for (let i = 1; i < pts.length; i++) {
      const de = pts[i].e - pts[i - 1].e;
      if (de > 0) gain += de; else loss -= de;
    }
    return { gain, loss };
  }

  function resample(pts, n, D) {
    const out = [];
    let j = 1;
    for (let i = 0; i <= n; i++) {
      const d = (i / n) * D;
      while (j < pts.length - 1 && pts[j].d < d) j++;
      const a = pts[j - 1], b = pts[j];
      const t = b.d > a.d ? clamp((d - a.d) / (b.d - a.d), 0, 1) : 0;
      out.push({ d, e: a.e + t * (b.e - a.e) });
    }
    return out;
  }

  // Returns { samples: [{d km, e m}], gain, loss, custom }.
  function buildProfile(s) {
    const D = s.distanceKm;
    if (s.shape === 'custom') {
      const { pts } = parseCustomProfile(s.customProfile, s.units);
      if (pts.length >= 2 && pts[pts.length - 1].d > pts[0].d) {
        const d0 = pts[0].d, span = pts[pts.length - 1].d - d0;
        const raw = pts.map(p => ({ d: ((p.d - d0) / span) * D, e: p.e }));
        const { gain, loss } = gainLoss(raw);
        return { samples: resample(raw, PROFILE_SAMPLES, D), gain, loss, custom: true };
      }
    }
    const f = (SHAPES[s.shape] && SHAPES[s.shape].f) || SHAPES.rolling.f;
    const vals = [];
    for (let i = 0; i <= PROFILE_SAMPLES; i++) vals.push(f(i / PROFILE_SAMPLES));
    let g0 = 0;
    for (let i = 1; i < vals.length; i++) g0 += Math.max(0, vals[i] - vals[i - 1]);
    const scale = g0 > 0 ? s.gainM / g0 : 0;
    const min = Math.min(...vals.map(v => v * scale));
    const samples = vals.map((v, i) => ({ d: (i / PROFILE_SAMPLES) * D, e: v * scale - min }));
    const { gain, loss } = gainLoss(samples);
    return { samples, gain, loss, custom: false };
  }

  function analyzeProfile(profile, D) {
    const { samples, gain, loss } = profile;
    const gpk = D > 0 ? gain / D : 0;
    const lpk = D > 0 ? loss / D : 0;
    const terrain = gpk < 6 ? 'Flat' : gpk < 13 ? 'Rolling' : gpk < 25 ? 'Hilly' : 'Mountainous';
    const h = clamp((gpk - 3) / 22, 0, 1); // hill emphasis 0..1

    const thirds = [0, 0, 0];
    for (let i = 1; i < samples.length; i++) {
      const de = samples[i].e - samples[i - 1].e;
      if (de > 0) thirds[Math.min(2, Math.floor((((samples[i].d + samples[i - 1].d) / 2) / D) * 3))] += de;
    }
    const tFrac = thirds.map(t => (gain > 0 ? t / gain : 0));
    const maxT = Math.max(...tFrac);
    const focus = gain < 60 || maxT < 0.45 ? 'even' : ['early', 'middle', 'late'][tFrac.indexOf(maxT)];

    // Steepest sustained grade over a window of ~1/40 of the course (min 200 m).
    const step = D / (samples.length - 1);
    const w = Math.max(1, Math.round(Math.max(D / 40, 0.2) / step));
    let steepUp = 0, steepDown = 0;
    for (let i = 0; i + w < samples.length; i++) {
      const g = (samples[i + w].e - samples[i].e) / ((samples[i + w].d - samples[i].d) * 1000);
      steepUp = Math.max(steepUp, g);
      steepDown = Math.min(steepDown, g);
    }

    // Biggest net climb: largest rise from a low point to a later high point.
    let lowI = 0, best = { gain: 0, from: 0, to: 0 };
    for (let i = 1; i < samples.length; i++) {
      if (samples[i].e < samples[lowI].e) lowI = i;
      const rise = samples[i].e - samples[lowI].e;
      if (rise > best.gain) best = { gain: rise, from: samples[lowI].d, to: samples[i].d };
    }

    const descentHeavy = lpk >= 12 || (loss >= gain * 1.4 && lpk >= 5);
    return { gain, loss, gpk, lpk, terrain, h, thirds: tFrac, focus, steepUp, steepDown, biggestClimb: best, descentHeavy };
  }

  // ---------------------------------------------------------------- pacing
  // Relative cost of running a grade vs flat ground (time multiplier).
  function gradeFactor(g) {
    g = clamp(g, -0.35, 0.35);
    if (g >= 0) return 1 + 3.3 * g + 4 * g * g;
    const a = -g;
    if (a <= 0.09) return 1 - 1.8 * a;
    return 0.838 + (a - 0.09) * 1.4; // steep descents need braking
  }

  // Training pace zones (sec/km) from a flat-equivalent race time via Riegel's formula.
  function paceZones(T, D) {
    const at = d => (T * Math.pow(d / D, 1.06)) / d;
    const mp = at(42.195);
    const hourKm = clamp(D * Math.pow(3600 / T, 1 / 1.06), 8, 25);
    return {
      goal: T / D,
      easy: [mp * 1.12, mp * 1.25],
      long: [mp * 1.07, mp * 1.18],
      recovery: mp * 1.3,
      marathon: mp,
      half: at(21.0975),
      threshold: at(hourKm),
      tenK: at(10),
      interval: at(5),
      rep: at(1.609),
    };
  }

  function computePacing(s, profile) {
    const pts = profile.samples;
    let cost = 0;
    for (let i = 1; i < pts.length; i++) {
      const dx = pts[i].d - pts[i - 1].d;
      if (dx > 0) cost += dx * gradeFactor((pts[i].e - pts[i - 1].e) / (dx * 1000));
    }
    const D = s.distanceKm;
    const flatPace = cost > 0 ? s.targetSec / cost : s.targetSec / D;
    const flatTime = flatPace * D;
    return { flatPace, flatTime, coursePace: s.targetSec / D, hillCost: s.targetSec - flatTime, zones: paceZones(flatTime, D) };
  }

  // Grade-adjusted splits per km (or per mile) that add up to the target time.
  function raceSplits(s, profile, pacing, units) {
    const unitKm = units === 'imperial' ? KM_PER_MI : 1;
    const D = s.distanceKm;
    const n = Math.max(1, Math.ceil(D / unitKm - 1e-6));
    const splits = Array.from({ length: n }, () => ({ time: 0, gain: 0, loss: 0, len: 0 }));
    const pts = profile.samples;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const dx = b.d - a.d;
      if (dx <= 0) continue;
      const g = (b.e - a.e) / (dx * 1000);
      const f = gradeFactor(g);
      let d0 = a.d;
      let guard = 0;
      while (d0 < b.d - 1e-9 && guard++ < 1000) {
        const k = Math.min(Math.floor((d0 + 1e-9) / unitKm), n - 1);
        const boundary = k === n - 1 ? b.d : Math.min((k + 1) * unitKm, b.d);
        const len = boundary - d0;
        if (len <= 0) break;
        const sp = splits[k];
        sp.time += len * f * pacing.flatPace;
        sp.len += len;
        const de = g * len * 1000;
        if (de > 0) sp.gain += de; else sp.loss -= de;
        d0 = boundary;
      }
    }
    let cum = 0;
    return splits.map((sp, k) => {
      cum += sp.time;
      return { idx: k + 1, lenKm: sp.len, time: sp.time, pace: sp.len > 0 ? sp.time / sp.len : 0, gain: sp.gain, loss: sp.loss, cum };
    });
  }

  // ------------------------------------------------------------ plan shape
  function planWeeks(s) {
    const N = s.weeks;
    const cat = distCategory(s.distanceKm);
    const taper = cat === 'short' ? 1 : cat === 'half' ? (N >= 10 ? 2 : 1) : N >= 14 ? 3 : N >= 8 ? 2 : 1;
    const R = N - taper; // weeks before the taper
    const base = Math.max(1, Math.round(R * 0.35));
    const peak = R >= 4 ? Math.max(1, Math.round(R * 0.2)) : R >= 2 ? 1 : 0;
    const build = Math.max(0, R - base - peak);
    const start = addDays(s.raceDate, -(N * 7 - 1));
    const ranges = { base: [0, base], build: [base, base + build], peak: [base + build, R], taper: [R, N - 1], race: [N - 1, N] };
    const weeks = [];
    for (let i = 0; i < N; i++) {
      const phase = i === N - 1 ? 'race' : i < base ? 'base' : i < base + build ? 'build' : i < R ? 'peak' : 'taper';
      const [a, b] = ranges[phase];
      const p = b - a > 1 ? (i - a) / (b - a - 1) : 0.5;
      const down = phase !== 'taper' && phase !== 'race' && i < R - 1 && (i + 1) % 4 === 0;
      let taperFactor = null;
      if (phase === 'taper') {
        const m = taper - 1, k = i - R;
        taperFactor = m >= 2 ? [0.75, 0.55][Math.min(k, 1)] : 0.6;
      }
      weeks.push({ index: i, phase, p, down, taperFactor, start: addDays(start, i * 7), end: addDays(start, i * 7 + 6) });
    }
    return { weeks, R, taper, start };
  }

  // -------------------------------------------------------------- workouts
  function warmCool(c) {
    return c.cat === 'short' && c.L === 0 ? [1, 1] : [[1.5, 2, 2.5][c.L], [1.5, 1.5, 2][c.L]];
  }
  const WU_TXT = 'Warm up 10–15 min easy plus 4 strides.';
  const CD_TXT = 'Cool down 10 min easy.';

  function restDay() {
    return {
      type: 'rest', title: 'Rest day', km: 0, elev: 0,
      desc: 'Full rest. A walk or gentle mobility work is fine.',
      why: 'Your body adapts to training while it recovers. Sleep and food count as training too.',
    };
  }

  function easyRun(c, kmRaw, opts = {}) {
    const km = c.rd(Math.max(kmRaw, [2.5, 3, 4][c.L]));
    const gpk = c.an.gpk;
    const elev = gpk >= 8 ? c.re(km * Math.min(gpk, 40) * 0.35) : 0;
    const hilly = elev >= 30 ? ` A rolling route is fine (about {e:${elev}} of climbing). Keep the climbs easy.` : '';
    const strides = opts.strides ? ' Finish with 4–6 × 20 s strides: fast but relaxed, with full recovery between.' : '';
    let title = 'Easy run';
    if (opts.medium && (c.cat === 'marathon' || c.cat === 'ultra')) title = 'Medium-long run';
    else if (opts.strides) title = 'Easy run + strides';
    return {
      type: 'easy', title, km, elev,
      desc: `{d:${km}} at {p:easy}. Keep it conversational: you should be able to talk in full sentences.${hilly}${strides}`,
      why: title === 'Medium-long run'
        ? 'A second, mid-week endurance stimulus that supports the long run.'
        : 'Builds your aerobic base and helps you recover between harder sessions.',
    };
  }

  function shakeout(c) {
    const km = c.rd([2.5, 3, 4][c.L]);
    return {
      type: 'easy', title: 'Shakeout run', km, elev: 0,
      desc: `{d:${km}} (15–25 min) very easy, then 3–4 relaxed strides. Lay out your kit, pin your bib and plan race-morning logistics.`,
      why: 'Loosens the legs and settles nerves without adding fatigue.',
    };
  }

  function crossTrain(c, optional) {
    const dur = round5([30, 40, 45][c.L] * (c.phase === 'taper' || c.phase === 'race' ? 0.75 : 1) * (c.down ? 0.85 : 1));
    const climb = c.an.h >= 0.3;
    let desc = climb
      ? `${dur} min of low-impact cardio with a climbing focus: an incline treadmill walk (10–15%), a stair climber, or a bike with resistance. Then 15 min of single-leg strength: step-ups, reverse lunges and slow step-downs${c.an.descentHeavy ? ' (step-downs are key for downhill durability)' : ''}.`
      : `${dur} min of easy cycling, swimming, elliptical or rowing. Then 15 min of core and hip strength: planks, side planks, glute bridges and clamshells.`;
    if (optional) desc = `Optional. ${desc} If you feel run down, rest instead.`;
    return {
      type: 'cross', title: optional ? 'Recovery cross-training' : 'Cross-training', km: 0, elev: 0, dur, desc,
      why: climb
        ? 'Builds climbing strength and aerobic fitness without the pounding of extra running.'
        : 'Adds aerobic fitness and strength without the pounding of extra running.',
    };
  }

  function tempoRun(c, mult = 1) {
    const [wu, cd] = warmCool(c);
    const min = round5(([15, 20, 25][c.L] + c.p * [10, 10, 15][c.L]) * mult * (c.down ? 0.7 : 1));
    const km = c.rd(wu + (min * 60) / c.Z.threshold + cd);
    return {
      type: 'speed', title: 'Tempo run', km, elev: 0,
      desc: `${WU_TXT} Then ${min} min continuous at tempo pace ({p:threshold}). It should feel comfortably hard, like you could only speak a few words at a time. ${CD_TXT}`,
      why: 'Raises your lactate threshold so race pace feels more sustainable.',
    };
  }

  function cruiseIntervals(c) {
    const [wu, cd] = warmCool(c);
    const rep = c.L === 0 ? 1000 : 1600;
    const reps = Math.max(2, Math.round(([3, 4, 5][c.L] + c.p) * (c.down ? 0.75 : 1)));
    const km = c.rd(wu + (reps * rep) / 1000 + (reps - 1) * 0.2 + cd);
    return {
      type: 'speed', title: 'Cruise intervals', km, elev: 0,
      desc: `${WU_TXT} Then ${reps} × ${rep} m at threshold pace ({p:threshold}) with 60–90 s of easy jogging between. ${CD_TXT}`,
      why: 'Builds lactate threshold with less strain than one long continuous tempo.',
    };
  }

  function vo2Intervals(c) {
    const [wu, cd] = warmCool(c);
    const reps = Math.max(3, Math.round(([4, 5, 6][c.L] + c.p) * (c.down ? 0.75 : 1)));
    return {
      type: 'speed', title: 'VO₂max intervals', km: c.rd(wu + reps + (reps - 1) * 0.4 + cd), elev: 0,
      desc: `${WU_TXT} Then ${reps} × 1000 m at 5K pace ({p:interval}) with 2–3 min of easy jogging between. ${CD_TXT}`,
      why: 'Raises your aerobic ceiling (VO₂max), which makes every slower pace feel easier.',
    };
  }

  function speedWorkout(c) {
    const { L, phase, p, down, cat, Z, D, i } = c;
    const [wu, cd] = warmCool(c);
    const dn = down ? 0.75 : 1;
    if (phase === 'base') {
      const reps = Math.max(4, Math.round(([5, 6, 8][L] + p * 2) * dn));
      const on = L === 2 ? 2 : 1;
      const main = reps * ((on * 60) / Z.tenK + 60 / Z.easy[0]);
      return {
        type: 'speed', title: 'Fartlek', km: c.rd(wu + main + cd), elev: 0,
        desc: `${WU_TXT} Then ${reps} × ${on} min at about 10K effort ({p:tenK}), with 1 min of easy jogging after each. ${CD_TXT}`,
        why: 'Introduces faster running without exact splits, which builds leg speed, form and running economy.',
      };
    }
    if (phase === 'build') {
      if (cat === 'short') {
        const rep = p < 0.34 ? 400 : p < 0.67 ? 800 : 1000;
        const vol = ([2.4, 3.2, 4][L] + p * 0.8) * dn;
        const reps = Math.max(3, Math.round((vol * 1000) / rep));
        const jog = rep === 400 ? 200 : 400;
        const main = (reps * rep) / 1000 + ((reps - 1) * jog) / 1000;
        return {
          type: 'speed', title: 'Intervals', km: c.rd(wu + main + cd), elev: 0,
          desc: `${WU_TXT} Then ${reps} × ${rep} m at 5K pace ({p:interval}) with ${jog} m of easy jogging between. ${CD_TXT}`,
          why: 'Raises VO₂max and teaches you to hold good form at speed.',
        };
      }
      return i % 2 === 0 ? tempoRun(c) : cruiseIntervals(c);
    }
    if (phase === 'peak') {
      if (D <= 7) {
        const reps = [4, 5, 6][L] - (down ? 1 : 0);
        return {
          type: 'speed', title: 'Race-pace 1 km repeats', km: c.rd(wu + reps + (reps - 1) * 0.4 + cd), elev: 0,
          desc: `${WU_TXT} Then ${reps} × 1000 m at goal race pace ({p:goal}), with 400 m of easy jogging between. ${CD_TXT}`,
          why: 'Makes goal pace feel familiar and controlled.',
        };
      }
      if (D <= 12) {
        const rep = L === 0 ? 1600 : 2000;
        const reps = [3, 3, 4][L] - (down ? 1 : 0);
        return {
          type: 'speed', title: 'Race-pace repeats', km: c.rd(wu + (reps * rep) / 1000 + (reps - 1) * 0.5 + cd), elev: 0,
          desc: `${WU_TXT} Then ${reps} × ${rep} m at goal race pace ({p:goal}), with 2–3 min of easy jogging between. ${CD_TXT}`,
          why: 'Race-specific endurance at goal pace.',
        };
      }
      if (cat === 'half') {
        if (i % 2 === 1) return tempoRun(c, 1.25);
        const reps = [2, 3, 3][L];
        return {
          type: 'speed', title: 'Race-pace repeats', km: c.rd(wu + reps * 3 + (reps - 1) * 0.5 + cd), elev: 0,
          desc: `${WU_TXT} Then ${reps} × 3 km at goal race pace ({p:goal}), with 3 min of easy jogging between. ${CD_TXT}`,
          why: 'Builds the specific endurance to hold goal pace for the whole race.',
        };
      }
      if (cat === 'marathon') {
        if (i % 2 === 1) return cruiseIntervals(c);
        const mp = c.rd(([6, 10, 13][L] + p * [2, 3, 3][L]) * dn);
        return {
          type: 'speed', title: 'Goal-pace run', km: c.rd(2 + mp + 1.5), elev: 0,
          desc: `Warm up 10–15 min easy. Then {d:${mp}} continuous at goal pace ({p:goal}). ${CD_TXT} Practise taking a gel partway through.`,
          why: 'Teaches your body and brain exactly what goal pace feels like over a long stretch.',
        };
      }
      if (i % 2 === 1) return tempoRun(c);
      const km = c.rd(c.easyKm * 1.2);
      return {
        type: 'speed', title: 'Progression run', km, elev: 0,
        desc: `{d:${km}}: start at {p:easy}, then speed up gradually so the final third is around {p:marathon}.`,
        why: 'Teaches you to finish strong on tired legs.',
      };
    }
    // taper (race week has its own tune-up)
    if (cat === 'short') {
      const reps = [4, 5, 6][L];
      return {
        type: 'speed', title: 'Sharpening session', km: c.rd(wu + reps * 0.8 + cd), elev: 0,
        desc: `${WU_TXT} Then ${reps} × 400 m at 5K pace ({p:interval}) with 400 m of easy jogging between. Quick and relaxed, not all-out. ${CD_TXT}`,
        why: 'Keeps your legs sharp while overall volume drops.',
      };
    }
    const reps = [3, 3, 4][L];
    return {
      type: 'speed', title: 'Sharpening session', km: c.rd(wu + reps * 1.3 + cd), elev: 0,
      desc: `${WU_TXT} Then ${reps} × 1 km at goal race pace ({p:goal}) with 2 min of easy jogging between. It should feel smooth and controlled. ${CD_TXT}`,
      why: 'Keeps goal pace familiar while overall volume drops.',
    };
  }

  function hillTempo(c) {
    const [wu, cd] = warmCool(c);
    const min = round5(([15, 20, 25][c.L] + c.p * 10) * (c.down ? 0.7 : 1));
    const main = (min * 60) / (c.Z.threshold * 1.08);
    const km = c.rd(wu + main + cd);
    const elev = c.re(main * Math.max(c.an.gpk, 15) * 0.8);
    return {
      type: 'hills', title: 'Hilly tempo', km, elev,
      desc: `${WU_TXT} Then ${min} min at tempo effort on a rolling route (about {e:${elev}} of climbing). Hold the effort, not the pace: let the pace drop on climbs and flow on descents. ${CD_TXT}`,
      why: 'Practises sustained hard effort over changing terrain, which is exactly what your course demands.',
    };
  }

  function hillWorkout(c) {
    const { L, phase, p, down, an, Z, i } = c;
    const [wu, cd] = warmCool(c);
    const dn = down ? 0.75 : 1;
    const gpk = an.gpk;
    const grade = an.steepUp > 0.08 ? '6–10%' : '4–7%';
    const quad = an.descentHeavy
      ? ` Run back down each hill at a steady, controlled pace instead of walking. It conditions your quads for the {e:${c.re(an.loss)}} of descent on race day.`
      : '';

    if (phase === 'base') {
      if (i % 2 === 1 && an.h >= 0.3) {
        const km = c.rd(c.easyKm * 1.1);
        const elev = c.re(km * Math.min(gpk, 45) * 0.7);
        return {
          type: 'hills', title: 'Rolling hills run', km, elev,
          desc: `{d:${km}} at easy effort on a hilly route, aiming for about {e:${elev}} of climbing. Shorten your stride on climbs${an.terrain === 'Mountainous' ? ' and power-hike the steepest pitches' : ''}. Keep the effort conversational.`,
          why: 'Builds climbing strength and durability while keeping intensity low.',
        };
      }
      const reps = Math.max(4, Math.round(([4, 6, 8][L] + p * 2) * dn));
      const km = c.rd(c.easyKm);
      const elev = c.re(reps * 6 + km * Math.min(gpk, 30) * 0.25);
      return {
        type: 'hills', title: 'Hill sprints', km, elev,
        desc: `{d:${km}} easy run. In the middle, add ${reps} × 10 s hard uphill sprints on a steep hill (6–10%), walking back down to recover fully (about 2 min). Stay tall and drive your arms.`,
        why: 'Builds power and recruits more muscle fibres with very little fatigue. Ideal strength work early in the cycle.',
      };
    }

    if (phase === 'build') {
      if (an.h >= 0.4 && i % 2 === 1) {
        const min = [3, 4, 5][L];
        const reps = Math.max(3, Math.round(([3, 4, 5][L] + p) * dn));
        const repKm = (min * 60) / (Z.threshold * 1.25);
        const elev = c.re(reps * repKm * 1000 * 0.055);
        return {
          type: 'hills', title: 'Long hill repeats', km: c.rd(wu + reps * repKm * 2 + cd), elev,
          desc: `${WU_TXT} Then ${reps} × ${min} min uphill at threshold effort (comfortably hard) on a 4–6% grade. Jog back down to recover. ${CD_TXT}${quad}`,
          why: `Builds sustained climbing strength. Your course's biggest climb rises about {e:${c.re(an.biggestClimb.gain)}}.`,
        };
      }
      const reps = Math.max(4, Math.round(([5, 6, 8][L] + p * [3, 4, 4][L]) * dn));
      const repKm = 75 / (Z.interval * 1.3);
      const elev = c.re(reps * repKm * 1000 * 0.06);
      return {
        type: 'hills', title: 'Hill repeats', km: c.rd(wu + reps * repKm * 2 + cd), elev,
        desc: `${WU_TXT} Then ${reps} × 60–90 s uphill at 5K effort on a ${grade} grade. Jog back down to recover. Focus on quick steps and a slight forward lean. ${CD_TXT}${quad}`,
        why: 'Builds hill-specific strength and power. It is speed work in disguise, with less impact than the track.',
      };
    }

    if (phase === 'peak') {
      if (an.h >= 0.4) {
        if (i % 2 === 0 || !an.descentHeavy) {
          const min = [6, 8, 10][L];
          const reps = Math.max(2, Math.round([2, 3, 4][L] * dn));
          const repKm = (min * 60) / (Z.goal * 1.25);
          const elev = c.re(reps * repKm * 1000 * Math.min(0.08, Math.max(0.04, an.steepUp * 0.8)));
          return {
            type: 'hills', title: 'Sustained climbs', km: c.rd(wu + reps * repKm * 2 + cd), elev,
            desc: `${WU_TXT} Then ${reps} × ${min} min climbs at goal race effort, about {e:${elev}} of climbing in total. Run the descents at a controlled race pace. ${CD_TXT}`,
            why: 'Race-specific rehearsal: holding race effort on long climbs and recovering on the way down.',
          };
        }
        const reps = Math.max(4, Math.round([4, 6, 8][L] * dn));
        const repKm = 90 / (Z.goal * 0.9);
        const elev = c.re(reps * repKm * 1000 * 0.045);
        return {
          type: 'hills', title: 'Downhill repeats', km: c.rd(wu + reps * repKm * 2 + cd), elev,
          desc: `${WU_TXT} Then ${reps} × 90 s downhill at controlled race effort on a 3–6% descent: quick, light steps, a slight forward lean and no braking. Walk or jog back up. ${CD_TXT}`,
          why: `Conditions your quads so that {e:${c.re(an.loss)}} of descent doesn't wreck your legs late in the race.`,
        };
      }
      const reps = Math.max(5, Math.round([6, 8, 10][L] * dn));
      const repKm = 45 / (Z.interval * 1.25);
      const elev = c.re(reps * repKm * 1000 * 0.07);
      return {
        type: 'hills', title: 'Hill power circuit', km: c.rd(wu + reps * repKm * 2 + cd), elev,
        desc: `${WU_TXT} Then ${reps} × 45 s strong uphill at 3K–5K effort. At the top, do 20 m of A-skips or bounding, then jog back down. ${CD_TXT}`,
        why: 'Keeps your stride strong and efficient. Hill strength pays off even on a flat course.',
      };
    }

    // taper
    const reps = [4, 5, 6][L];
    const km = c.rd(c.easyKm * 0.85);
    const elev = c.re(reps * 5 + km * Math.min(gpk, 20) * 0.25);
    return {
      type: 'hills', title: 'Easy run + hill strides', km, elev,
      desc: `{d:${km}} easy with ${reps} × 15 s relaxed uphill strides near the end. Keep them smooth and quick, not hard.`,
      why: 'Keeps your legs sharp for climbing while fatigue fades.',
    };
  }

  function longRun(c) {
    const { L, phase, p, down, an, cat, i } = c;
    const km = c.rd(c.longKm);
    const gpk = an.gpk;
    const f = ({ base: 0.5 + 0.2 * p, build: 0.7 + 0.25 * p, peak: 1.05, taper: 0.6 }[phase] || 0.6) * (down ? 0.7 : 1);
    let elevRaw = gpk >= 4 ? km * gpk * f : 0;
    if (an.gain > 0) elevRaw = Math.min(elevRaw, an.gain * 1.3);
    const elev = c.re(elevRaw);
    const route = elev >= 30 ? ` Pick a route with about {e:${elev}} of climbing.` : gpk < 4 ? ' A flat or gently rolling route is ideal.' : '';
    const hike = an.terrain === 'Mountainous' ? ' Practise power-hiking the steepest pitches; on race day it is often as fast as running them.' : '';
    const fuel = km >= 16 ? ' Practise race-day fueling: carbs every 30–45 min, and drink to thirst.' : '';
    const third = { early: 'first', middle: 'middle', late: 'final' }[an.focus];
    let title = 'Long run';
    let desc = `{d:${km}} at an easy, conversational pace ({p:long}).${route}${hike}${fuel}`;
    let why = 'Builds endurance, fatigue resistance and confidence for the distance.';

    if (down) {
      title = 'Long run (recovery week)';
      desc = `{d:${km}} relaxed at {p:long}.${route} It's shorter this week so your body can absorb the training.`;
    } else if (phase === 'build') {
      if (i % 2 === 1 && L >= 1 && cat !== 'short') {
        const ff = c.rd([0, 3, 4][L] * (cat === 'half' ? 0.8 : 1));
        title = 'Long run, fast finish';
        desc = `{d:${km}}. Run most of it at {p:long}, then the final {d:${ff}} at goal pace ({p:goal}).${route}${fuel}`;
        why = 'Teaches you to hold goal pace on tired legs.';
      } else if (an.h >= 0.3) {
        title = 'Hilly long run';
        desc = `{d:${km}} at {p:long} with about {e:${elev}} of climbing. Keep the climbs easy: let the pace drop rather than pushing.${hike}${fuel}`;
      }
    } else if (phase === 'peak') {
      if (an.h >= 0.25 && i % 2 === 0) {
        title = 'Course-simulation long run';
        desc = `{d:${km}} with about {e:${elev}} of climbing.${third ? ` Put the biggest climbs in the ${third} third of the run, as on race day.` : ' Spread the climbs throughout, as on race day.'} Run the climbs at goal race effort${an.descentHeavy ? ', practise fast, relaxed descending,' : ''} and run the rest at {p:long}.${hike}${fuel}`;
        why = "Rehearses the race's terrain, pacing and fueling on tired legs.";
      } else if (cat !== 'short' && L >= 1) {
        const rp = c.rd(km * [0, 0.3, 0.4][L]);
        title = 'Race-pace long run';
        desc = `{d:${km}}, with {d:${rp}} at goal pace ({p:goal}) in the second half and the rest at {p:long}.${route}${fuel}`;
        why = 'Locks in goal pace and fueling while fatigued.';
      }
    } else if (phase === 'taper') {
      title = 'Taper long run';
      desc = `{d:${km}} relaxed at {p:long}.${route} Treat it as a dress rehearsal: race-morning breakfast, kit and fueling.`;
      why = 'Maintains endurance while fatigue drains away before race day.';
    }
    return { type: 'long', title, km, elev, desc, why };
  }

  function tuneUp(c) {
    const reps = [2, 3, 3][c.L];
    const hill = c.an.h >= 0.3 ? ' Include 2–3 short climbs at goal race effort to rehearse your climbing rhythm.' : '';
    return {
      type: 'speed', title: 'Race tune-up', km: c.rd(2 + reps * 1.4 + 1.5), elev: 0,
      desc: `${WU_TXT} Then ${reps} × 1 km at goal race pace ({p:goal}) with 2 min of easy jogging between. It should feel smooth, not hard.${hill} ${CD_TXT}`,
      why: 'A reminder of goal pace without leaving fatigue for race day.',
    };
  }

  function raceDay(c) {
    const { an, s } = c;
    const third = { early: 'first', middle: 'middle', late: 'final' }[an.focus];
    const parts = [
      `Goal: {goal}, which averages {p:course} on this course and matches a {p:goal} effort on flat ground.`,
      'Start conservatively and run the first 2–3 km a little slower than goal.',
    ];
    if (an.gain >= 50) parts.push('Run the climbs by effort, not pace. The split plan below already budgets for them.');
    if (an.focus === 'late') parts.push(`Most of the climbing is in the ${third} third, so save something for it.`);
    else if (an.focus === 'early') parts.push(`Don't overcook the climbs in the ${third} third. The race is decided after them.`);
    else if (an.focus === 'middle') parts.push('Climb steadily to the summit, then use the descent to recover before pushing on.');
    if (an.loss >= 100) parts.push('Let gravity work on the descents: quick, light steps and no braking.');
    if (s.distanceKm >= 15) parts.push('Fuel every 30–45 min, as you practised.');
    return {
      type: 'race', title: `Race day: ${raceTitle(s)}`, km: s.distanceKm, elev: c.re(an.gain),
      desc: parts.join(' '),
      why: "This is what you trained for. Trust the work you've done.",
    };
  }

  function qualityKind(c, slot) {
    const { L, i, phase, an } = c;
    const h = an.h;
    if (L === 0) {
      const share = 0.35 + 0.4 * h;
      return Math.floor((i + 1) * share) > Math.floor(i * share) ? 'hills' : 'speed';
    }
    if (slot === 'Q1') {
      if (L === 1 && h >= 0.55 && (phase === 'build' || phase === 'peak') && i % 2 === 1) return 'hillTempo';
      if (L === 2 && h >= 0.7 && phase === 'peak' && i % 2 === 1) return 'hillTempo';
      return 'speed';
    }
    if (L === 1 && h < 0.15 && phase === 'peak' && i % 2 === 1) return 'vo2';
    if (L === 2 && h < 0.35 && (phase === 'build' || phase === 'peak') && i % 2 === 1) return 'vo2';
    return 'hills';
  }

  function quality(c, slot) {
    const kind = qualityKind(c, slot);
    if (kind === 'speed') return speedWorkout(c);
    if (kind === 'vo2') return c.cat === 'short' ? tempoRun(c) : vo2Intervals(c);
    if (kind === 'hillTempo') return hillTempo(c);
    return hillWorkout(c);
  }

  function slotWorkout(c, slot) {
    switch (slot) {
      case 'long': return longRun(c);
      case 'rest': return restDay();
      case 'easy': return easyRun(c, c.easyKm, { strides: c.L === 0 && (c.phase === 'build' || c.phase === 'peak') });
      case 'easyShort': return easyRun(c, c.easyKm * 0.75, { strides: c.L >= 1 && c.phase !== 'base' && c.phase !== 'race' });
      case 'easyMedium': return easyRun(c, c.easyKm * (c.cat === 'marathon' || c.cat === 'ultra' ? 1.3 : 1.1), { medium: true });
      case 'easyStrides': return easyRun(c, c.easyKm * 0.75, { strides: true });
      case 'cross': return crossTrain(c, false);
      case 'crossOptional': return crossTrain(c, true);
      case 'Q1': case 'Q2': return quality(c, slot);
      case 'tuneup': return tuneUp(c);
      case 'shakeout': return shakeout(c);
      case 'race': return raceDay(c);
      default: return restDay();
    }
  }

  // ------------------------------------------------------------- the plan
  function derive(settings) {
    const s = normalizeSettings(settings);
    const profile = buildProfile(s);
    const an = analyzeProfile(profile, s.distanceKm);
    const pacing = computePacing(s, profile);
    const shape = planWeeks(s);
    return { s, profile, an, pacing, zones: pacing.zones, ...shape, cat: distCategory(s.distanceKm) };
  }

  function generatePlan(settings) {
    const dv = derive(settings);
    const { s, an, zones: Z, weeks, R, cat } = dv;
    const D = s.distanceKm;
    const L = LEVELS.indexOf(s.level);
    const unitKm = s.units === 'imperial' ? KM_PER_MI : 1;
    const rd = km => Math.max(1, Math.round((km / unitKm) * 2) / 2) * unitKm; // nearest 0.5 km / 0.5 mi
    const re = m => Math.round(m / 10) * 10;

    const peakLong = Math.max(interp(D, PEAK_X, PEAK_LONG[L]), MIN_LONG[L]);
    const startFrac = Math.min(0.92, Math.max([0.45, 0.5, 0.55][L], 1 - 0.065 * (R - 1)));
    const startLong = Math.max(peakLong * startFrac, Math.min(MIN_LONG[L], peakLong));
    const easyPeak = clamp(peakLong * 0.42, MIN_EASY[L], MAX_EASY[L]);
    const longDay = s.longRunDay === null ? weekday(s.raceDate) : s.longRunDay;

    const workouts = [];
    weeks.forEach(wk => {
      const i = wk.index;
      let longKm, easyKm;
      if (wk.phase === 'race') {
        longKm = 0;
        easyKm = easyPeak * 0.6;
      } else if (wk.phase === 'taper') {
        longKm = peakLong * wk.taperFactor;
        easyKm = easyPeak * (wk.taperFactor + 0.1);
      } else {
        const t = R > 1 ? i / (R - 1) : 1;
        longKm = startLong + (peakLong - startLong) * t;
        if (wk.down) longKm *= 0.72;
        easyKm = clamp(longKm * 0.42, MIN_EASY[L], MAX_EASY[L]) * (wk.down ? 0.9 : 1);
      }
      const c = { s, L, D, cat, an, Z, i, phase: wk.phase, p: wk.p, down: wk.down, longKm, easyKm, rd, re };
      for (let d = 0; d < 7; d++) {
        const date = addDays(wk.start, d);
        const slot = wk.phase === 'race'
          ? RACE_WEEK[L][diffDays(date, s.raceDate)]
          : TEMPLATES[L][(weekday(date) - longDay + 7) % 7];
        const w = slotWorkout(c, slot);
        workouts.push({
          id: 'w-' + date,
          date, origDate: date, week: i, phase: wk.phase,
          type: w.type, title: w.title,
          km: Math.round((w.km || 0) * 1000) / 1000, elev: w.elev || 0, dur: w.dur || 0,
          desc: w.desc, why: w.why,
          done: false, doneAt: null, notes: '',
        });
      }
    });
    return { settings: s, workouts };
  }

  // Short explanations of how the plan adapts to this course (with render tokens).
  function planInsights(dv, workouts) {
    const { s, an, pacing } = dv;
    const out = [];
    const count = t => workouts.filter(w => w.type === t).length;
    const hills = count('hills'), speed = count('speed');
    out.push(`Course: {e:${Math.round(an.gain)}} of climbing and {e:${Math.round(an.loss)}} of descent over {d:${s.distanceKm}}, about {g:${an.gpk}}. That rates as ${an.terrain.toLowerCase()}.`);
    const why = an.h >= 0.55
      ? `Hill work gets priority because the course is ${an.terrain.toLowerCase()}.`
      : an.h < 0.15
        ? 'The course is flat, so hills are kept for strength and form while speed work gets the emphasis.'
        : 'This is a balanced mix for a rolling course.';
    const n = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`;
    out.push(`${n(hills, 'hill session')} and ${n(speed, 'speed session')}. ${why}`);
    const longs = workouts.filter(w => w.type === 'long');
    if (longs.length) {
      const peak = longs.reduce((a, b) => (b.km > a.km ? b : a));
      const maxElev = Math.max(...longs.map(w => w.elev));
      const pct = an.gain > 0 ? Math.round((maxElev / an.gain) * 100) : 0;
      out.push(`Long runs build from {d:${longs[0].km}} to {d:${peak.km}}${maxElev >= 30 ? `, with up to {e:${maxElev}} of climbing (${pct}% of race-day gain)` : ''}.`);
    }
    if (an.focus !== 'even') {
      const third = { early: 'first', middle: 'middle', late: 'final' }[an.focus];
      out.push(`Most of the climbing comes in the ${third} third of the course, so course-simulation runs put their hills there${an.focus === 'late' ? ' to practise climbing on tired legs' : ''}.`);
    }
    if (an.descentHeavy) {
      out.push(`The course has {e:${Math.round(an.loss)}} of descent. Downhill repeats, controlled descending and eccentric strength work protect your quads.`);
    }
    if (pacing.hillCost >= 30) {
      out.push(`The hills cost about ${fmtClock(pacing.hillCost)}: your {goal} goal is roughly a ${fmtClock(pacing.flatTime)} effort on a flat course. Training paces come from that flat-equivalent effort.`);
    } else {
      out.push('Training paces are set directly from your goal time, since the course is close to flat.');
    }
    return out;
  }

  function estimateMinutes(w, dv) {
    if (w.type === 'rest') return 0;
    if (w.type === 'cross') return w.dur || 0;
    if (w.type === 'race') return dv.s.targetSec / 60;
    const z = dv.zones;
    const pace = w.type === 'long' ? avg(z.long) : w.type === 'easy' ? avg(z.easy) : avg(z.easy) * 0.93;
    return (w.km * pace + (w.elev || 0) * 0.5) / 60;
  }

  return {
    KM_PER_MI, FT_PER_M, MIN_WEEKS, MAX_WEEKS,
    LEVELS, LEVEL_INFO, DISTANCES, TYPE_INFO, PHASE_INFO, SHAPES,
    clamp, parseISO, toISO, addDays, diffDays, weekday, isValidISO, todayISO,
    distCategory, recommendedWeeks, normalizeSettings, validateSettings,
    parseCustomProfile, buildProfile, analyzeProfile, gradeFactor, paceZones, computePacing, raceSplits,
    planWeeks, derive, generatePlan, planInsights, estimateMinutes,
    fmtClock, fmtPace, fmtPaceRange, fmtDist, fmtElev, fmtGradient, fmtNum, distValue, elevValue, paceValue,
    distanceLabel, raceTitle, renderText,
  };
});
