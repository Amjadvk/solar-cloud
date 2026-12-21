// Solom — client. Plain JS module, no build step.
import { billMath, nextBill, valuePerKwh, readBillPdf, billMissing, energyCharge, withDuty, inverterGen, projectPayout } from '/bill.js';
const TZ = 'Asia/Kolkata';
const $ = (id) => document.getElementById(id);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAY = { start: 360, end: 1140 }; // chart window 6 AM – 7 PM

// ---------- settings ----------
// bank: what KSEB pays per unit left in the bank on 31 March. KSERC RE Regulations 2025, 28.6: ₹2.79 for
// solar connected under those rules (this house, from 2026), ₹3.08 for older connections.
// panels: the panels' own rating in kW (label watts × count), used only for the output health measure
const DEFAULTS = { tariff: 7, co2: 0.71, bank: 2.79, panels: 5 };
function loadSettings() {
  try { const s = JSON.parse(localStorage.getItem('solar.settings') || '{}'); return { tariff: +s.tariff || DEFAULTS.tariff, co2: +s.co2 || DEFAULTS.co2, bank: (+s.bank === 3.26 ? 0 : +s.bank) || DEFAULTS.bank, /* 3.26 was the old default */ panels: +s.panels || DEFAULTS.panels }; } catch { return { ...DEFAULTS }; }
}
function saveSettings() { try { localStorage.setItem('solar.settings', JSON.stringify(S.settings)); } catch {} }

const S = {
  settings: loadSettings(),
  live: null, device: null, history: null, health: null, weather: null, bills: [], pdfs: [],
  curves: {}, stale: false, error: null,
  tab: 'today',
  hist: { mode: 'month', ym: null, y: null, sel: null },
  sheetDate: null,
};

// ---------- time (always India time, wherever the viewer is) ----------
const fmtParts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
function ist(d = new Date()) { const o = {}; for (const p of fmtParts.formatToParts(d)) o[p.type] = p.value; return o; }
function todayStr() { const p = ist(); return `${p.year}-${p.month}-${p.day}`; }
function addDays(s, n) { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); }
function minuteOf(ts) { const p = ist(new Date(ts * 1000)); return +p.hour * 60 + +p.minute; }
function nowMinute() { const p = ist(); return +p.hour * 60 + +p.minute + +p.second / 60; }
function clock(min) { // 12-hour, as an iPhone set to India shows it
  min = Math.round(min);
  const h = Math.floor(min / 60) % 24, m = min % 60;
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
function hourLabel(h) { return h === 12 ? '12 PM' : h === 0 || h === 24 ? '12 AM' : h > 12 ? `${h - 12} PM` : `${h} AM`; }
const utcDate = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d, 6)); };
const fmtDay = (s, opts) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...opts }).format(utcDate(s));
const dayShort = (s) => fmtDay(s, { weekday: 'short', day: 'numeric', month: 'short' });   // Sat 21 Nov
const dayLong = (s) => fmtDay(s, { weekday: 'long', day: 'numeric', month: 'long' });      // Saturday 21 November
const dayMed = (s) => fmtDay(s, { day: 'numeric', month: 'short' });                       // 21 Nov
function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
function relDay(s) { const T = todayStr(); return s === T ? 'Today' : s === addDays(T, -1) ? 'Yesterday' : dayShort(s); }

// ---------- formatting ----------
const fmtIN = (n, dp = 0) => Number(n).toLocaleString('en-IN', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const kwh = (v, dp = 1) => (v == null || isNaN(v) ? '–' : v >= 100 ? fmtIN(Math.round(v)) : v.toFixed(dp));
const kW = (w) => (w / 1000).toFixed(2);
const pctAbs = (x) => `${Math.abs(Math.round(x * 100))}%`;
function ordinal(n) { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
const money = (v) => `₹${fmtIN(Math.round(v))}`;
// ₹ per kWh of solar: learned from the KSEB bills when there are any, else the Rates setting
function rate() { return (S.bills.length && valuePerKwh(bills(), S.settings.bank)) || S.settings.tariff; }
// The bills, with each one's generation taken from the inverter when it covers that bill's days
// (KSEB's generation meter can split a month's units wrongly between two bills).
let billsMemo = { h: null, b: null, v: [] };
function bills() {
  if (billsMemo.h !== S.history || billsMemo.b !== S.bills) {
    const days = S.history?.days || [];
    billsMemo = { h: S.history, b: S.bills, v: S.bills.map((b) => ({ ...b, kseGen: b.gen, gen: inverterGen(b, days) ?? b.gen })) };
  }
  return billsMemo.v;
}
// Money KSEB pays for the units left in the bank on 31 March (projected), or null without a bill
function payout() { return S.bills.length ? projectPayout(bills(), daysOf(), S.settings.bank, todayStr()) : null; }
function co2(kg) { return kg >= 1000 ? `${(kg / 1000).toFixed(1)} t` : `${fmtIN(Math.round(kg))} kg`; }
function ago(ts) {
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const icon = (id) => `<svg aria-hidden="true"><use href="#i-${id}"/></svg>`;

// ---------- data ----------
const staleBy = new Map();
function staleSet(path, at) {
  at == null ? staleBy.delete(path) : staleBy.set(path, at);
  const was = S.stale;
  S.stale = staleBy.size ? Math.min(...staleBy.values()) : false;
  if (was !== S.stale) renderNotices();
}
async function api(path) {
  const key = 'solar.cache:' + path;
  try {
    const r = await fetch(path, { cache: 'no-store', credentials: 'same-origin' });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401 && j.error === 'locked') { location.reload(); return new Promise(() => {}); } // signed out (passcode changed): show the lock
    if (!r.ok) throw Object.assign(new Error(j.error || `http_${r.status}`), { code: j.error || `http_${r.status}`, status: r.status });
    try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), j })); } catch {}
    staleSet(path, null);
    return j;
  } catch (e) {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(key) || 'null'); } catch {}
    if (saved && e.code !== 'not_configured' && e.code !== 'session_expired') { staleSet(path, saved.at); return saved.j; }
    throw e;
  }
}
function curveFor(date) { return S.curves[date]; }
async function loadCurve(date, force = false) {
  if (!force && S.curves[date]) return S.curves[date];
  const d = await api(`/api/day?date=${date}`);
  const pts = (d.points || []).map((p) => ({ t: p.t, m: minuteOf(p.t), w: p.w || 0 }));
  S.curves[date] = { date, total: d.totalKwh, pts };
  return S.curves[date];
}
// energy (kWh) from a 5-minute curve, optionally up to a minute of day
function cum(curve, until = 1e9) {
  if (!curve) return 0;
  let e = 0;
  for (const p of curve.pts) if (p.m <= until) e += (p.w * 5) / 60 / 1000;
  return e;
}
function nearest(curve, minute, within = 10) {
  if (!curve || !curve.pts.length) return null;
  let best = null, bd = 1e9;
  for (const p of curve.pts) { const d = Math.abs(p.m - minute); if (d < bd) { bd = d; best = p; } }
  return bd <= within ? best : null;
}
function sunWindow() {
  // sunrise/sunset estimated from when the panels actually woke and slept
  const c = curveFor(addDays(todayStr(), -1)) || curveFor(todayStr());
  const lit = c ? c.pts.filter((p) => p.w > 5) : [];
  if (lit.length < 10) return { rise: 375, set: 1090 };
  return { rise: lit[0].m - 10, set: lit[lit.length - 1].m + 10 };
}
// [from, to) minutes with no logger reading inside the day's reported span
function gapsOf(curve) {
  const out = [];
  if (!curve) return out;
  const p = curve.pts;
  for (let i = 1; i < p.length; i++) if (p[i].m - p[i - 1].m >= 20) out.push([p[i - 1].m + 5, p[i].m]);
  return out;
}
function hourly(curve) {
  const hours = []; for (let h = 6; h <= 18; h++) hours.push(h);
  const gaps = gapsOf(curve);
  return hours.map((h) => {
    const pts = curve ? curve.pts.filter((p) => Math.floor(p.m / 60) === h) : [];
    const e = pts.reduce((s, p) => s + (p.w * 5) / 60 / 1000, 0);
    const missing = !!curve && !pts.length && gaps.some(([a, b]) => a < (h + 1) * 60 && b > h * 60);
    return { h, e, missing };
  });
}
function peakOf(curve) { let pk = null; if (curve) for (const p of curve.pts) if (!pk || p.w > pk.w) pk = p; return pk; }
function daysOf() { return (S.history?.days || []).map((d) => (d.d === todayStr() && S.live?.todayKwh != null ? { ...d, kwh: S.live.todayKwh } : d)); }
function median(a) { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }
function monthTotals() {
  const map = new Map();
  for (const d of daysOf()) { const k = d.d.slice(0, 7); map.set(k, (map.get(k) || 0) + d.kwh); }
  return [...map.entries()].filter(([, v]) => v > 0).map(([ym, kwh]) => ({ ym, kwh }));
}
const capacity = () => S.live?.capacityW || S.device?.ratedW || 5000;

// drops to near-zero while neighbours were producing, and gaps where no data arrived
function events(curve) {
  const out = [];
  if (!curve) return out;
  const p = curve.pts;
  for (let i = 1; i < p.length; i++) if (p[i].m - p[i - 1].m >= 20 && p[i - 1].w > 300) out.push({ kind: 'gap', from: p[i - 1].m, to: p[i].m });
  for (let i = 1; i < p.length - 1; i++) {
    if (p[i - 1].w < 600) continue;
    let j = i;
    while (j < p.length - 1 && p[j].w < 0.2 * p[i - 1].w && p[j].m - p[j - 1].m < 20) j++;
    if (j > i && p[j].w > 600 && j - i <= 12) {
      const low = Math.min(...p.slice(i, j).map((x) => x.w));
      out.push({ kind: low === 0 ? 'zero' : 'dip', from: p[i].m, to: p[j].m, low });
      i = j;
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

// ---------- the day, in plain words ----------
function todayModel() {
  const T = todayStr(), live = S.live;
  const tc = curveFor(T), yc = curveFor(addDays(T, -1));
  const now = nowMinute(), { rise, set } = sunWindow();
  const power = live?.power ?? 0;
  const energy = live?.todayKwh ?? (tc ? cum(tc) : null);
  const daylight = now >= rise && now <= set;
  const lastAge = live?.lastUpdate ? Date.now() / 1000 - live.lastUpdate : null;
  const closed = now >= set - 10 && power < 50;
  let state;
  if (S.error && !live) state = { tone: 'bad', text: 'Not connected' };
  else if (lastAge != null && lastAge > 25 * 60 && daylight) state = { tone: 'warn', text: 'No recent data' };
  else if (power >= 50) state = { tone: 'on', text: 'Producing' };
  else if (!daylight || closed) state = { tone: '', text: now > set - 10 ? 'Done for the day' : 'Waiting for sunrise' };
  else state = { tone: 'warn', text: 'Not producing' };

  // compare with yesterday at this time (the inverter's own counter, not the gappy curve)
  let vsY = null;
  if (yc && energy != null && now > rise + 45) {
    const b = closed ? yc.total ?? cum(yc) : cum(yc, Math.min(now, set));
    if (b > 0.3) vsY = { x: energy / b - 1, b, closed };
  }
  // projection: today so far divided by the share of yesterday's energy made by this time
  let proj = null;
  if (yc && energy != null) {
    if (closed) proj = { kwh: energy, final: true };
    else if (now > rise + 90 && now < set - 30 && yc.total) {
      const frac = cum(yc, now) / (yc.total || cum(yc));
      if (frac > 0.12 && frac < 0.97) proj = { kwh: energy / frac, final: false };
    }
  }
  return { T, tc, yc, now, rise, set, power, energy, daylight, closed, state, vsY, proj, peak: peakOf(tc) };
}

// ---------- insights (grouped, plain language) ----------
// ---------- weather (Open-Meteo, via the Worker) ----------
// WMO weather codes → a short label, an icon, and how the 3D sky should look
function wxInfo(code, night = false) {
  const c = code ?? 0;
  if (c === 0) return { label: night ? 'Clear' : 'Sunny', ic: night ? 'moon' : 'sun', cloud: 0, rain: 0 };
  if (c === 1) return { label: night ? 'Mostly clear' : 'Mostly sunny', ic: night ? 'moon' : 'cloud-sun', cloud: 0.2, rain: 0 };
  if (c === 2) return { label: 'Partly cloudy', ic: night ? 'cloud' : 'cloud-sun', cloud: 0.5, rain: 0 };
  if (c === 3) return { label: 'Overcast', ic: 'cloud', cloud: 0.95, rain: 0 };
  if (c === 45 || c === 48) return { label: 'Fog', ic: 'fog', cloud: 0.6, rain: 0, fog: 0.8 };
  if (c >= 51 && c <= 57) return { label: 'Drizzle', ic: 'rain', cloud: 0.6, rain: c >= 55 ? 0.4 : c >= 53 ? 0.3 : 0.2 };
  if (c >= 61 && c <= 67) return { label: c >= 65 ? 'Heavy rain' : c === 61 ? 'Light rain' : 'Rain', ic: 'rain', cloud: 0.9, rain: c >= 65 ? 1 : c === 61 ? 0.45 : 0.7 };
  if (c >= 80 && c <= 82) return { label: c === 82 ? 'Heavy showers' : 'Showers', ic: 'rain', cloud: 0.8, rain: c === 82 ? 1 : c === 81 ? 0.75 : 0.5 };
  if (c >= 95) return { label: 'Thunderstorm', ic: 'storm', cloud: 1, rain: 0.85, storm: true };
  return { label: 'Cloudy', ic: 'cloud', cloud: 0.7, rain: 0 };
}
const wxDay = (d) => S.weather?.days?.find((x) => x.d === d);
const hm = (iso) => { const [h, m] = iso.slice(11, 16).split(':').map(Number); return h * 60 + m; };
// How sunny it really is right now, from the panels: live output against a clear-sky curve scaled to the
// best recent peak. null when it can't be told (night, dawn/dusk, no fresh data).
function sunshine(M) {
  if (!S.live || !M.daylight || !M.state || M.state.tone !== 'on') return null;
  const w = wxDay(M.T), rise = w ? hm(w.rise) : M.rise, set = w ? hm(w.set) : M.set;
  const u = (M.now - rise) / (set - rise);
  if (u < 0.15 || u > 0.85) return null;
  const peak = Math.max(peakOf(M.tc)?.w || 0, peakOf(M.yc)?.w || 0, capacity() * 0.5);
  return M.power / (peak * Math.pow(Math.sin(Math.PI * u), 1.3));
}
// The weather to show: the forecast, corrected by what the panels are measuring.
function wxNow(M = todayModel()) {
  const n = S.weather?.now;
  if (!n) return null;
  const night = !n.isDay;
  let k = wxInfo(n.code, night), cloud = Math.max(k.cloud, (n.cloud ?? 0) / 100);
  // a model's light drizzle with only a trace of rain is usually just cloud
  if (k.rain && k.rain < 0.5 && (n.mm ?? 0) < 0.2) { k = wxInfo(n.cloud >= 70 ? 3 : n.cloud >= 35 ? 2 : n.cloud >= 12 ? 1 : 0, night); cloud = (n.cloud ?? 0) / 100; }
  const sun = sunshine(M);
  if (sun != null && !k.storm) {
    if (sun >= 0.75) { k = wxInfo(sun >= 0.9 ? 0 : 1); cloud = Math.min(cloud, sun >= 0.9 ? 0.1 : 0.25); }
    else if (sun < 0.35 && !k.rain) { k = wxInfo(3); cloud = Math.max(cloud, 0.85); }
  }
  return { label: k.label, ic: k.ic, cloud, rain: k.rain, storm: !!k.storm, fog: k.fog || 0, tempC: n.tempC };
}
function wxScene(M) {
  const x = wxNow(M);
  return x ? { cloud: x.cloud, rain: x.rain, storm: x.storm, fog: x.fog } : undefined;
}
// kWh this roof makes per MJ/m² of sunshine, learned from the last month of real days
function kwhPerRad() {
  const T = todayStr(), r = [];
  for (const d of daysOf()) {
    if (d.d >= T || d.kwh < 0.5) continue;
    const w = wxDay(d.d);
    if (w?.rad > 2) r.push(d.kwh / w.rad);
  }
  return r.length >= 5 ? median(r) : null;
}

// Output health: how much of each day's sunlight the panels turned into power.
// ratio = kWh ÷ (panel kW × the day's sunshine in kWh/m²). Sunshine is the weather model's horizontal
// figure, good to about ±10% a day, so cloudy days (where it's least reliable) and dead-logger days are left
// out and the median of the rest is used. Bands are from physics, not from this roof: a hot tropical roof
// loses ~10–12% to heat and ~8% to wiring, inverter and dust, so 70–80% is a healthy system.
const GRADES = [[0.8, 'Excellent', 'best'], [0.7, 'Healthy', 'ok'], [0.6, 'Slightly low', 'warn'], [0, 'Low', 'bad']];
function outputHealth() {
  const T = todayStr(), kwp = S.settings.panels, all = [];
  for (const d of daysOf()) {
    const w = wxDay(d.d);
    if (d.d >= T || d.kwh < 1 || !(w?.rad >= 15)) continue;
    all.push({ d: d.d, r: d.kwh / ((kwp * w.rad) / 3.6) });
  }
  const week = all.filter((x) => x.d >= addDays(T, -7));
  const use = week.length >= 3 ? week : all.length >= 3 ? all : null;
  if (!use) return null;
  const s = use.map((x) => x.r).sort((a, b) => a - b), mid = s.length >> 1;
  const r = s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  const [, label, tone] = GRADES.find(([min]) => r >= min);
  return { r, pct: Math.round(r * 100), label, tone, n: use.length, week: use === week };
}

function buildInsights() {
  const groups = { attention: [], today: [], month: [], milestones: [] };
  const add = (g, ic, tint, title, detail, weight = 0) => groups[g].push({ ic, tint, title, detail, weight });
  const live = S.live, dv = S.device, M = todayModel();
  const { T, tc, yc } = M;

  if (dv) {
    if (dv.tempC != null && dv.tempC >= 60) add('attention', 'thermo', 'var(--red)', 'Inverter running hot', `${dv.tempC.toFixed(1)} °C · needs shade and airflow`, 10);
    if (dv.acV && (dv.acV < 207 || dv.acV > 253) && (dv.acW || 0) > 0) add('attention', 'alert', 'var(--red)', 'Grid voltage out of range', `${dv.acV.toFixed(1)} V · normal is 207–253 V`, 10);
  }
  for (const [label, c] of [['today', tc], ['yesterday', yc]]) {
    for (const e of events(c)) {
      const dur = Math.round(e.to - e.from);
      if (e.kind === 'gap') add('attention', 'wifi-off', 'var(--gray)', `No data ${label}, ${clock(e.from)}–${clock(e.to)}`, `Logger offline ${dur} min · day total unaffected`, label === 'today' ? 6 : 3);
      else if (e.kind === 'zero') add('attention', 'alert', 'var(--red)', `Output hit zero ${label} at ${clock(e.from)}`, `${dur} min in sunlight · likely a grid trip`, label === 'today' ? 8 : 5);
      else add('today', 'cloud', 'var(--teal)', `Brief dip ${label} at ${clock(e.from)}`, `${Math.round(e.low)} W for ${dur} min · passing cloud`, 1);
    }
  }

  if (M.vsY) {
    const { x, b, closed } = M.vsY;
    const up = x >= 0;
    add('today', up ? 'up' : 'down', up ? 'var(--green)' : 'var(--warn)',
      closed ? `${pctAbs(x)} ${up ? 'more' : 'less'} than yesterday` : `${pctAbs(x)} ${up ? 'ahead of' : 'behind'} yesterday`,
      `<b>${kwh(M.energy)}</b> vs ${kwh(b)} kWh${closed ? '' : ' by this time'}`, 5);
  }
  if (M.proj && !M.proj.final) add('today', 'sun', 'var(--accent)', `Heading for ~${M.proj.kwh.toFixed(0)} kWh`, 'On yesterday’s pattern', 4);
  if (M.peak && M.peak.w > 200) {
    const share = M.peak.w / capacity();
    add('today', 'bolt', 'var(--accent)', `Peak ${kW(M.peak.w)} kW at ${clock(M.peak.m)}`, `${Math.round(share * 100)}% of ${(capacity() / 1000).toFixed(0)} kW${share > 0.95 ? ' · output capped at the limit' : ''}`, 2);
  }
  const BV = billView(), PO = payout();
  if (PO) add('month', 'bank', 'var(--green)', `KSEB payout ~${money(PO.amount)} by ${dayMed(PO.payBy)}`,
    `~${fmtIN(PO.units)} units left in the bank on ${dayMed(PO.fyEnd)}, at ₹${PO.rate.toFixed(2)}`, 4);
  if (BV && BV.last.gen > 0) {
    const { m } = BV, share = m.exp / BV.last.gen;
    if (share >= 0.5) {
      const atHome = withDuty(energyCharge(m.home)) / Math.max(1, m.home); // average price a unit at this home's use (above 250 units KSEB's rate jumps for every unit, so the next unit's price isn't meaningful)
      add('month', 'up', 'var(--teal)', `${Math.round(share * 100)}% of solar went to the grid`, `₹${S.settings.bank.toFixed(2)} a unit banked, ₹${atHome.toFixed(2)} used at home`, 3);
    }
  }
  if (S.weather) {
    const tm = wxDay(addDays(T, 1)), k = kwhPerRad();
    if (tm && k && tm.rad != null) {
      const w = wxInfo(tm.code);
      add('today', w.ic, 'var(--blue)', `Tomorrow ~${Math.round(k * tm.rad)} kWh`, `${w.label}${tm.pop >= 20 ? ` · ${tm.pop}% rain` : ''}`, M.now > M.set - 60 ? 6 : 2);
    }
    const nowW = S.weather.now;
    if (nowW && nowW.code < 51 && M.daylight) {
      const h0 = Math.floor(M.now / 60);
      const wet = (S.weather.hours || []).find((h) => h.t.startsWith(T) && +h.t.slice(11, 13) > h0 && hm(h.t) < M.set && (h.pop >= 60 || h.code >= 61));
      if (wet) add('today', 'rain', 'var(--teal)', `Rain likely from ${hourLabel(+wet.t.slice(11, 13))}`, `${wet.pop}% chance · output will dip`, 3);
    }
  }
  if (tc) {
    const hrs = hourly(tc), best = hrs.reduce((a, b) => (b.e > a.e ? b : a), hrs[0]);
    if (best.e > 0.2) add('today', 'clock', 'var(--indigo)', `Best hour ${hourLabel(best.h)}–${hourLabel(best.h + 1)}`, `${best.e.toFixed(2)} kWh · best time for heavy loads`, 1);
  }

  const days = daysOf();
  if (days.length) {
    const ym = T.slice(0, 7), [yy, mm] = ym.split('-').map(Number);
    const done = days.filter((d) => d.d.startsWith(ym) && d.d < T);
    const Y = addDays(T, -1), yRec = done.find((d) => d.d === Y);
    const real = days.filter((d) => d.kwh > 0.05);
    const ref = median(real.slice(-60).map((d) => d.kwh));
    if (yRec && done.length > 3) {
      const rank = [...done].sort((a, b) => b.kwh - a.kwh).findIndex((d) => d.d === Y) + 1;
      add('month', 'trophy', 'var(--yellow)', rank === 1 ? `Yesterday was ${MONTHS_LONG[mm - 1]}’s best` : `Yesterday ranked ${ordinal(rank)} of ${done.length}`, `${kwh(yRec.kwh)} kWh`, rank <= 3 ? 3 : 1);
    }
    const dead = done.filter((d) => d.kwh < ref * 0.1);
    const oh = outputHealth();
    if (oh) {
      const tint = { best: 'var(--accent)', ok: 'var(--green)', warn: 'var(--warn)', bad: 'var(--red)' }[oh.tone];
      const detail = `${oh.pct}% of sunlight ${oh.week ? 'this week' : 'this month'}${oh.tone === 'bad' ? ' · check dust or shade' : ''}`;
      add(oh.tone === 'bad' ? 'attention' : 'month', 'pulse', tint, `Output ${oh.label.toLowerCase()}`, detail, 9);
      groups[oh.tone === 'bad' ? 'attention' : 'month'].at(-1).health = true;
    }
    if (dead.length) add('attention', 'alert', 'var(--red)', `${dead.length === 1 ? 'A day' : `${dead.length} days`} with almost no output`, dead.map((d) => `${dayMed(d.d)} · ${kwh(d.kwh)} kWh`).join(', '), 7);
    const dull = done.filter((d) => d.kwh >= ref * 0.1 && d.kwh < ref * 0.55);
    if (dull.length) add('month', 'cloud', 'var(--teal)', `${dull.length} cloudy ${dull.length === 1 ? 'day' : 'days'} this month`, dull.map((d) => dayMed(d.d)).join(', '), 1);
    if (done.length >= 5) {
      const sum = done.reduce((s, d) => s + d.kwh, 0), avg = sum / done.length;
      const proj = sum + avg * (daysInMonth(yy, mm) - done.length);
      add('month', 'calendar', 'var(--blue)', `${MONTHS_LONG[mm - 1]} heading for ~${fmtIN(Math.round(proj))} kWh`, `${avg.toFixed(1)} kWh a day · ${money(proj * rate())}`, 3);
    }
    const past = days.filter((d) => d.d < T);
    if (past.length >= 14) {
      const a = past.slice(-7).reduce((s, d) => s + d.kwh, 0), b = past.slice(-14, -7).reduce((s, d) => s + d.kwh, 0);
      if (b > 1) {
        const x = a / b - 1;
        if (Math.abs(x) >= 0.08) add('month', x > 0 ? 'up' : 'down', x > 0 ? 'var(--green)' : 'var(--warn)', `Last 7 days ${x > 0 ? 'up' : 'down'} ${pctAbs(x)}`, `<b>${kwh(a)}</b> vs ${kwh(b)} kWh the week before`, 2);
      }
    }
    // clear-day yardstick: dirty or shaded panels show up as the best days slowly getting worse
    const last30 = past.slice(-30), prev30 = past.slice(-60, -30);
    if (last30.length >= 20 && prev30.length >= 20) {
      const top = (arr) => { const s = arr.map((d) => d.kwh).sort((x, y) => y - x); return (s[0] + s[1] + s[2]) / 3; };
      const r = top(last30) / top(prev30) - 1;
      if (r < -0.12) add('month', 'sun', 'var(--warn)', `Sunniest days down ${pctAbs(r)}`, `${top(last30).toFixed(1)} vs ${top(prev30).toFixed(1)} kWh · season, or panels need cleaning`, 2);
    }
    const total = live?.totalKwh ?? days.reduce((s, d) => s + d.kwh, 0);
    const next = Math.ceil((total + 0.01) / 500) * 500;
    const recent = past.slice(-30), pace = recent.reduce((s, d) => s + d.kwh, 0) / Math.max(1, recent.length);
    if (pace > 0.5) {
      const eta = Math.ceil((next - total) / pace);
      add('milestones', 'flag', 'var(--purple)', `${fmtIN(next)} kWh in ~${eta} ${eta === 1 ? 'day' : 'days'}`, `${fmtIN(Math.round(total))} kWh so far`, 2);
    }
    add('milestones', 'rupee', 'var(--green)', `${money(total * rate())} worth of power so far`, `At ₹${rate().toFixed(2)} / kWh${S.bills.length ? ' · from your bills' : ''}`, 1);
    add('milestones', 'leaf', 'var(--green)', `${co2(total * S.settings.co2)} CO₂ avoided`, `≈ ${fmtIN(Math.max(1, Math.round((total * S.settings.co2) / 21)))} trees for a year`, 1);
  }
  for (const g of Object.values(groups)) g.sort((a, b) => b.weight - a.weight);
  return groups;
}
function insCard(x) {
  return `<div class="ins" style="--tint:${x.tint}"><span class="ins-art">${icon(x.ic)}</span><div class="ins-text"><div class="ins-title">${x.title}</div>${x.detail ? `<div class="ins-detail">${x.detail}</div>` : ''}</div></div>`;
}

// ---------- charts (hand-drawn SVG, sized to their box) ----------
let chartSeq = 0;
function smoothPath(xy) {
  if (xy.length < 2) return xy.length ? `M${xy[0][0]},${xy[0][1]}` : '';
  let d = `M${xy[0][0].toFixed(1)},${xy[0][1].toFixed(1)}`;
  for (let i = 1; i < xy.length; i++) {
    const [x0, y0] = xy[i - 1], [x1, y1] = xy[i], cx = (x0 + x1) / 2;
    d += `C${cx.toFixed(1)},${y0.toFixed(1)} ${cx.toFixed(1)},${y1.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
  }
  return d;
}
function niceStep(max, ticks = 3) {
  const raw = max / ticks, p = 10 ** Math.floor(Math.log10(raw)), n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}
function segments(curve) { // split where the logger went quiet so lines never bridge a gap
  const out = []; let cur = [];
  for (const p of curve.pts) {
    if (cur.length && p.m - cur[cur.length - 1].m >= 20) { out.push(cur); cur = []; }
    cur.push(p);
  }
  if (cur.length) out.push(cur);
  return out;
}

// Power through a day: area for the day, dashed line for the comparison, hatched "No data" gaps, scrub to read.
function dayChart(el, opts) {
  el._opts = opts;
  el._draw = () => {
    const { curve, prev, live } = el._opts;
    const W = el.clientWidth, H = el.clientHeight;
    if (!W) return;
    const id = ++chartSeq;
    const padR = 40, padB = 22, padT = 8, iw = W - padR, ih = H - padB - padT;
    const maxW = Math.max(1000, ...(curve?.pts || []).map((p) => p.w), ...(prev?.pts || []).map((p) => p.w));
    const step = niceStep(maxW / 1000) * 1000, top = Math.ceil(maxW / step) * step;
    const X = (m) => ((m - DAY.start) / (DAY.end - DAY.start)) * iw;
    const Y = (w) => padT + ih - (w / top) * ih;
    let s = `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true"><defs>
      <linearGradient id="ag${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--accent)" stop-opacity=".3"/><stop offset="1" style="stop-color:var(--accent)" stop-opacity="0"/></linearGradient>
      <pattern id="hg${id}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" style="stroke:var(--fill-2)" stroke-width="2.5"/></pattern></defs><g class="grid">`;
    for (let v = 0; v <= top + 1; v += step) s += `<line class="${v ? '' : 'base'}" x1="0" x2="${iw}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${iw + 6}" y="${Y(v) + 4}">${v ? `${+(v / 1000).toFixed(1)}` : '0'}${v && v + step > top + 1 ? ' kW' : ''}</text>`;
    s += '</g>';
    for (const h of [6, 9, 12, 15, 18]) s += `<text x="${X(h * 60)}" y="${H - 5}" text-anchor="${h === 6 ? 'start' : 'middle'}">${hourLabel(h)}</text>`;
    for (const [a, b] of gapsOf(curve)) {
      const x0 = X(a), x1 = X(b);
      s += `<rect x="${x0}" y="${padT}" width="${Math.max(2, x1 - x0)}" height="${ih}" fill="url(#hg${id})"/>`;
      if (x1 - x0 > 44) s += `<text class="gap-label" x="${(x0 + x1) / 2}" y="${padT + 14}" text-anchor="middle">No data</text>`;
    }
    if (prev?.pts.length) for (const seg of segments(prev)) s += `<path class="prev" d="${smoothPath(seg.map((p) => [X(p.m), Y(p.w)]))}"/>`;
    if (curve?.pts.length) {
      for (const seg of segments(curve)) {
        const xy = seg.map((p) => [X(p.m), Y(p.w)]), line = smoothPath(xy);
        s += `<path d="${line}L${xy[xy.length - 1][0].toFixed(1)},${Y(0)}L${xy[0][0].toFixed(1)},${Y(0)}Z" fill="url(#ag${id})"/><path class="line" d="${line}"/>`;
      }
      if (live) { const l = curve.pts[curve.pts.length - 1]; s += `<circle class="now-halo" cx="${X(l.m)}" cy="${Y(l.w)}" r="6"/><circle class="now" cx="${X(l.m)}" cy="${Y(l.w)}" r="5"/>`; }
    } else s += `<text x="${iw / 2}" y="${padT + ih / 2}" text-anchor="middle">${curve ? 'No readings' : 'Loading…'}</text>`;
    s += `<g class="scrub" visibility="hidden"><line class="cursor" y1="${padT}" y2="${padT + ih}"/><circle class="cursor-dot" r="5"/></g></svg>`;
    el.innerHTML = s;
    el._geo = { X, Y, iw };
    const lg = el.parentElement.querySelector('.gap-key');
    if (lg) lg.hidden = !gapsOf(curve).length;
  };
  el._draw();
  if (el._wired) return;
  el._wired = true;
  const move = (ev) => {
    const g = el._geo; if (!g) return;
    const r = el.getBoundingClientRect(), x = Math.max(0, Math.min(g.iw, ev.clientX - r.left));
    const m = DAY.start + (x / g.iw) * (DAY.end - DAY.start);
    const { curve, prev, onScrub } = el._opts;
    const hit = nearest(curve, m, 6), ph = nearest(prev, m, 6);
    const inGap = gapsOf(curve).some(([a, b]) => m >= a && m < b);
    const sc = el.querySelector('.scrub'); if (!sc) return;
    const cx = hit ? g.X(hit.m) : x;
    sc.setAttribute('visibility', 'visible');
    const ln = sc.querySelector('.cursor'); ln.setAttribute('x1', cx); ln.setAttribute('x2', cx);
    const dot = sc.querySelector('.cursor-dot');
    if (hit) { dot.setAttribute('cx', cx); dot.setAttribute('cy', g.Y(hit.w)); dot.setAttribute('visibility', 'visible'); } else dot.setAttribute('visibility', 'hidden');
    onScrub?.({ m: hit?.m ?? m, w: hit?.w ?? null, prevW: ph?.w ?? null, gap: inGap });
  };
  const end = () => { el.querySelector('.scrub')?.setAttribute('visibility', 'hidden'); el._opts.onScrub?.(null); };
  el.addEventListener('pointerdown', move);
  el.addEventListener('pointermove', (ev) => { if (ev.pointerType === 'mouse' || ev.buttons) move(ev); });
  el.addEventListener('pointerleave', end);
  el.addEventListener('pointerup', (ev) => { if (ev.pointerType !== 'mouse') end(); });
  el.addEventListener('pointercancel', end);
  let lastW = 0;
  new ResizeObserver(() => { if (el.clientWidth !== lastW) { lastW = el.clientWidth; el._draw(); } }).observe(el);
}

// Bars: per hour, per day of a month, or per month of a year. Striped = projected; grey stripes = no data.
function barChart(el, opts) {
  el._opts = opts;
  el._draw = () => {
    const { bars, avg = null, selected = null } = el._opts;
    const W = el.clientWidth, H = el.clientHeight;
    if (!W) return;
    const id = ++chartSeq;
    const padR = 40, padB = 20, padT = 6, iw = W - padR, ih = H - padB - padT;
    const max = Math.max(0.5, ...bars.map((b) => Math.max(b.v || 0, b.proj || 0)), avg || 0);
    const step = niceStep(max), top = Math.ceil(max / step) * step;
    const Y = (v) => padT + ih - (v / top) * ih;
    const slot = iw / bars.length, bw = Math.max(2, Math.min(28, slot * 0.62)), rx = Math.min(3.5, bw / 2.5);
    let s = `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true"><defs>
      <pattern id="hp${id}" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="5" style="stroke:var(--accent)" stroke-width="2"/></pattern>
      <pattern id="hm${id}" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="5" style="stroke:var(--fill-2)" stroke-width="2"/></pattern></defs><g class="grid">`;
    for (let v = 0; v <= top + 1e-9; v += step) s += `<line class="${v ? '' : 'base'}" x1="0" x2="${iw}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${iw + 6}" y="${Y(v) + 4}">${v >= 100 ? fmtIN(Math.round(v)) : +v.toFixed(2)}</text>`;
    s += '</g>';
    bars.forEach((b, i) => {
      const x = i * slot + (slot - bw) / 2, cls = `bar${b.key === selected ? ' sel' : ''}`;
      if (b.missing) s += `<rect class="${cls}" x="${x}" y="${padT}" width="${bw}" height="${ih}" rx="${rx}" fill="url(#hm${id})" style="fill:url(#hm${id})"/>`;
      else {
        if (b.proj != null && b.proj > (b.v || 0)) s += `<rect class="${cls}" x="${x}" y="${Y(b.proj)}" width="${bw}" height="${Math.max(0, Y(b.v || 0) - Y(b.proj))}" rx="${rx}" style="fill:url(#hp${id});opacity:.75"/>`;
        const h = Math.max(b.v > 0 ? 2 : 0, Y(0) - Y(b.v || 0));
        s += `<rect class="${cls}" x="${x}" y="${Y(0) - h}" width="${bw}" height="${h}" rx="${rx}"/>`;
      }
      if (b.label) s += `<text x="${i * slot + slot / 2}" y="${H - 5}" text-anchor="middle">${b.label}</text>`;
    });
    if (avg) s += `<line class="avg" x1="0" x2="${iw}" y1="${Y(avg)}" y2="${Y(avg)}"/><text class="avg-label" x="${iw + 6}" y="${Y(avg) + 3}">avg</text>`;
    s += '</svg>';
    el.innerHTML = s;
    el.classList.toggle('has-sel', selected != null);
    el._slot = slot; el._iw = iw;
  };
  el._draw();
  if (el._wired) return;
  el._wired = true;
  const pick = (ev) => {
    const r = el.getBoundingClientRect(), x = ev.clientX - r.left;
    if (x > el._iw) return;
    const i = Math.max(0, Math.min(el._opts.bars.length - 1, Math.floor(x / el._slot)));
    el._opts.onSelect?.(el._opts.bars[i], i);
  };
  el.addEventListener('pointerdown', pick);
  el.addEventListener('pointermove', (ev) => { if (ev.buttons) pick(ev); });
  let lastW = 0;
  new ResizeObserver(() => { if (el.clientWidth !== lastW) { lastW = el.clientWidth; el._draw(); } }).observe(el);
}

function ring(el, share) {
  const r = 40, c = 2 * Math.PI * r, v = Math.max(0, Math.min(1, share));
  if (!el.firstChild) el.innerHTML = `<svg viewBox="0 0 92 92"><circle class="ring-track" cx="46" cy="46" r="${r}" fill="none" stroke-width="10"/><circle class="ring-val" cx="46" cy="46" r="${r}" fill="none" stroke-width="10" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${c}"/></svg><div class="ring-text"></div>`;
  requestAnimationFrame(() => { el.querySelector('.ring-val').style.strokeDashoffset = c * (1 - v); });
  el.querySelector('.ring-text').innerHTML = `<div>${Math.round(v * 100)}%<small>of ${(capacity() / 1000).toFixed(0)} kW</small></div>`;
}

// ---------- TODAY ----------
function tile(ic, tint, label, value, foot = '') {
  return `<div class="tile"><div class="tile-label" style="--tint:${tint}">${icon(ic)}${label}</div><div class="tile-value">${value}</div><div class="tile-foot ${foot.cls || ''}">${foot.text ?? foot}</div></div>`;
}
function scrubText(p, prevName) {
  const t = `<b>${clock(p.m)}</b>`;
  if (p.gap) return `${t} · no data`;
  return `${t} · <b>${p.w == null ? '–' : `${kW(p.w)} kW`}</b>${p.prevW != null ? ` · ${prevName} ${kW(p.prevW)}` : ''}`;
}
function hoursChart(el, readout, curve, idleText) {
  const hrs = hourly(curve);
  const idle = () => { readout.innerHTML = idleText(); };
  barChart(el, {
    bars: hrs.map((x) => ({ key: x.h, v: x.e, missing: x.missing, label: [6, 9, 12, 15, 18].includes(x.h) ? hourLabel(x.h) : '' })),
    selected: el._opts?.selected ?? null,
    onSelect: (b) => {
      const x = hrs.find((h) => h.h === b.key);
      readout.innerHTML = `<b>${hourLabel(x.h)}–${hourLabel(x.h + 1)}</b> · ${x.missing ? 'no data' : `${x.e.toFixed(2)} kWh`}`;
      el._opts.selected = b.key; el._draw();
      clearTimeout(el._t); el._t = setTimeout(() => { el._opts.selected = null; el._draw(); idle(); }, 4000);
    },
  });
  return hrs;
}
// Curve / Hourly switch shared by Today and the day sheet
function wireDaySwitch(segId, curveId, hoursId, legendId) {
  $(segId).addEventListener('click', (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    const hours = b.dataset.view === 'hours';
    $(segId).querySelectorAll('button').forEach((x) => x.setAttribute('aria-selected', x === b));
    $(curveId).hidden = hours; $(hoursId).hidden = !hours; $(legendId).hidden = hours;
    renderAll();
  });
}

// the 3D rooftop; optional, loaded after the numbers
let scene = null, sceneMod = null;
async function initScene() {
  try {
    sceneMod = await import('/scene.js');
    paintSky();
    scene = await sceneMod.createScene($('heroScene'), (rgb) => { skyRGB = rgb; setStatusBar(); });
    window.__scene = scene;
    updateScene();
  } catch (e) { console.warn('3D scene unavailable', e); }
}
const darkMQ = matchMedia('(prefers-color-scheme: dark)');

// iOS paints the status bar with the page's theme-color (status-bar-style stays "default": "black-translucent"
// leaves a blurred band on iOS 26). While the Today sky is at the top, match the sky as it is actually drawn,
// so the bar follows dawn, midday, golden hour, night and cloud; otherwise use the page background.
let skyRGB = null, statusNow = '';
function setStatusBar() {
  const hero = document.querySelector('#screen-today .hero'), r = hero && !hero.closest('[hidden]') ? hero.getBoundingClientRect() : null;
  let c;
  if (S.tab === 'today' && skyRGB && r && r.top < 2 && r.bottom > 80) {
    const [R, G, B] = skyRGB.map((v, i) => Math.round(v * 0.78 + [8, 20, 48][i] * 0.22)); // the hero's top shade (.hero::after)
    c = `#${[R, G, B].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  } else c = getComputedStyle(document.body).backgroundColor;
  if (c === statusNow) return;
  statusNow = c;
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', c));
  window.SolomNative?.statusBar(c); // the Android app picks dark or light status-bar icons from it
}
function sceneState(M = todayModel()) {
  const w = wxDay(M.T); // the sky follows the real sunrise and sunset when the forecast has them
  return { minute: M.now, rise: w ? hm(w.rise) : M.rise, set: w ? hm(w.set) : M.set, share: M.power / capacity(), tone: M.state.tone, dark: darkMQ.matches, wx: wxScene(M) };
}
function paintSky(M) {
  if (!sceneMod || scene) return;
  const k = sceneMod.sky(sceneState(M));
  $('hero').style.setProperty('--sky-top', k.top); $('hero').style.setProperty('--sky-bot', k.bot);
  skyRGB = [1, 3, 5].map((i) => parseInt(k.top.slice(i, i + 2), 16)); setStatusBar(); // no 3D: the CSS sky is the top
}
function updateScene(M) {
  if (scene) { scene.set(sceneState(M)); scene.setActive(S.tab === 'today'); } else paintSky(M);
}

function renderToday() {
  const M = todayModel(), live = S.live;
  $('todayDate').textContent = dayLong(M.T);
  $('statusDot').className = `dot ${M.state.tone}`;
  $('statusText').textContent = M.state.text;
  $('powerNum').textContent = live ? kW(M.power) : '–';
  let sub;
  if (!live) sub = S.error ? 'No live data' : '&nbsp;';
  else if (M.power < 50 && M.now > M.set - 10) sub = `Back at ${clock(M.rise + 10)}`;
  else if (M.power < 50 && M.now < M.rise) sub = `Starts ~${clock(M.rise + 10)}`;
  else sub = `${Math.round((M.power / capacity()) * 100)}% of ${(capacity() / 1000).toFixed(0)} kW · ${ago(live.lastUpdate)}`;
  $('heroSub').innerHTML = sub;
  const k = wxNow(M), chip = $('wxChip');
  chip.hidden = !k;
  if (k) {
    chip.innerHTML = `${icon(k.ic)}<span>${k.label}</span><span class="wx-t">${Math.round(k.tempC)}°</span>`;
    chip.setAttribute('aria-label', `${k.label}, ${Math.round(k.tempC)} degrees`);
  }
  updateScene(M);

  const vs = M.vsY ? { cls: M.vsY.x >= 0 ? 'up' : 'down', text: `${M.vsY.x >= 0 ? '▲' : '▼'} ${pctAbs(M.vsY.x)} vs yesterday` } : '';
  const yTotal = M.yc ? M.yc.total ?? cum(M.yc) : null;
  const PO = payout();
  $('todayTiles').innerHTML = [
    tile('sun', 'var(--accent)', 'Generated', `${kwh(M.energy)}<small>kWh</small>`, vs),
    M.proj && !M.proj.final
      ? tile('calendar', 'var(--blue)', 'Expected', `~${kwh(M.proj.kwh, 0)}<small>kWh</small>`, `Yesterday ${kwh(yTotal)}`)
      : tile('calendar', 'var(--blue)', 'Yesterday', `${kwh(yTotal)}<small>kWh</small>`),
    tile('bolt', 'var(--yellow)', 'Peak', M.peak && M.peak.w > 0 ? `${kW(M.peak.w)}<small>kW</small>` : '–', M.peak && M.peak.w > 0 ? clock(M.peak.m) : ''),
    PO ? tile('bank', 'var(--green)', 'Payout', `~${money(PO.amount)}`, `by ${dayMed(PO.payBy)}`)
      : tile('rupee', 'var(--green)', 'Worth', M.energy != null ? money(M.energy * rate()) : '–', M.energy != null ? `${co2(M.energy * S.settings.co2)} CO₂` : ''),
  ].join('');

  const ro = $('dayChartReadout');
  const idle = () => (!M.tc ? '&nbsp;' : M.peak && M.peak.w > 0 ? `<b>${kwh(M.energy)} kWh</b> · peak ${kW(M.peak.w)} kW at ${clock(M.peak.m)}` : 'No production yet');
  ro.innerHTML = idle();
  dayChart($('todayChart'), { curve: M.tc, prev: M.yc, live: M.power >= 50, onScrub: (p) => (ro.innerHTML = p ? scrubText(p, 'yest.') : idle()) });
  if (!$('todayHours').hidden) {
    const hrs = hourly(M.tc), best = hrs.reduce((a, b) => (b.e > a.e ? b : a), hrs[0]);
    const hIdle = () => (M.tc && best.e > 0.05 ? `Best hour <b>${hourLabel(best.h)}</b> · ${best.e.toFixed(2)} kWh` : '&nbsp;');
    ro.innerHTML = hIdle();
    hoursChart($('todayHours'), ro, M.tc, hIdle);
  }

  const g = buildInsights();
  const hc = [...g.attention, ...g.month].find((x) => x.health); // output health always leads the row
  const top = [hc, ...g.attention.filter((x) => x !== hc).slice(0, 2), ...g.today, ...g.month.filter((x) => x !== hc)].filter(Boolean).slice(0, 5);
  $('todayHighlights').innerHTML = top.map(insCard).join('');
  $('todayHighlights').previousElementSibling.hidden = !top.length;

  const L = live || {};
  const cells = [['This month', L.monthKwh, 'month'], ['This year', L.yearKwh, 'year'], ['Lifetime', L.totalKwh, 'all']];
  $('todayTotals').innerHTML = cells.map(([k, v, mode]) => {
    const big = v != null && v >= 1000;
    return `<a class="strip-cell" href="#history" data-hist="${mode}"><div class="strip-k">${k}</div><div class="strip-val">${v == null ? '–' : big ? (v / 1000).toFixed(2) : kwh(v)}<small>${big ? 'MWh' : 'kWh'}</small></div><div class="strip-sub">${v == null ? '&nbsp;' : `${co2(v * S.settings.co2)} CO₂`}</div></a>`;
  }).join('');

  const B = billView();
  $('todayBillWrap').hidden = !B;
  if (B) {
    const cell = (k, v, sub) => `<a class="strip-cell" href="#system" data-goto="bill"><div class="strip-k">${k}</div><div class="strip-val">${v}</div><div class="strip-sub">${sub}</div></a>`;
    const miss = missingBill(B), owe = B.last.due && B.last.due >= todayStr() && B.m.actual > 0;
    $('todayBill').innerHTML = [
      miss ? cell(`${MONTHS[+miss.month.slice(5) - 1]} bill`, 'Fetch', `out since ${dayMed(miss.expected)}`)
        : owe ? cell(`${MONTHS[+B.last.month.slice(5) - 1]} bill`, money(B.m.actual), `due ${dayMed(B.last.due)}`)
        : cell('Next bill', `~${money(B.next.amount)}`, dayMed(B.next.date)),
      cell('Banked', `${fmtIN(B.last.bankClose)}<small>units</small>`, `≈ ${money(B.last.bankClose * S.settings.bank)}`),
      cell(`${MONTHS[+B.last.month.slice(5) - 1]} bill`, money(B.m.actual), `<s title="Without solar" aria-label="${money(B.m.without)} without solar">${money(B.m.without)}</s>`),
    ].join('');
  }
}

// ---------- HISTORY ----------
function histInit() {
  const T = todayStr();
  S.hist.ym ??= T.slice(0, 7);
  S.hist.y ??= +T.slice(0, 4);
}
const listRow = (attr, label, v, maxV) => `<li><button class="row" ${attr}><span class="row-label">${label}</span><span class="minibar"><i style="width:${Math.round((v / maxV) * 100)}%"></i></span><span class="row-value" style="min-width:78px"><strong>${kwh(v)}</strong> kWh</span><svg class="row-chev" aria-hidden="true"><use href="#i-chev-r"/></svg></button></li>`;
function renderHistory() {
  histInit();
  const H = S.hist, days = daysOf(), T = todayStr();
  document.querySelectorAll('#histSeg button').forEach((b, i) => { const on = b.dataset.mode === H.mode; b.setAttribute('aria-selected', on); if (on) document.querySelector('.seg-thumb').style.transform = `translateX(${i * 100}%)`; });
  const first = days.find((d) => d.kwh > 0.05)?.d || T;
  const chart = $('histChart'), sel = $('histSelect'), body = $('histBody');
  document.querySelector('.period-nav').hidden = H.mode === 'all';
  if (!days.length) { $('perTotal').textContent = '–'; body.innerHTML = ''; return; }

  if (H.mode === 'month') {
    const [y, m] = H.ym.split('-').map(Number), n = daysInMonth(y, m);
    const md = days.filter((d) => d.d.startsWith(H.ym) && d.d <= T);
    const by = new Map(md.map((d) => [d.d, d.kwh]));
    const total = md.reduce((s, d) => s + d.kwh, 0);
    const done = md.filter((d) => d.kwh > 0.05 && d.d < T), avg = done.length ? done.reduce((s, d) => s + d.kwh, 0) / done.length : null;
    $('perLabel').textContent = `${MONTHS_LONG[m - 1]} ${y}`;
    $('perPrev').disabled = H.ym <= first.slice(0, 7);
    $('perNext').disabled = H.ym >= T.slice(0, 7);
    $('perTotal').textContent = kwh(total); $('perUnit').textContent = 'kWh';
    const isCur = H.ym === T.slice(0, 7);
    const proj = isCur && avg ? total + avg * (n - done.length - 1) : null;
    $('perSub').innerHTML = `${money(total * rate())} · ${avg ? avg.toFixed(1) : '–'} kWh/day${proj ? ` · ~${fmtIN(Math.round(proj))} by month end` : ''}`;
    const bars = [];
    for (let d = 1; d <= n; d++) {
      const ds = `${H.ym}-${String(d).padStart(2, '0')}`;
      bars.push({ key: ds, v: by.get(ds) ?? 0, label: d === 1 || d % 5 === 0 ? String(d) : '', off: ds > T || ds < first });
    }
    const select = (b) => {
      if (!b || b.off) return;
      H.sel = b.key;
      sel.innerHTML = `<span>${relDay(b.key)} · <b>${kwh(b.v)} kWh</b>${avg ? ` <span class="${b.v >= avg ? 'up' : 'down'}">${b.v >= avg ? '▲' : '▼'} ${pctAbs(b.v / avg - 1)}</span>` : ''}</span><button class="text-btn" data-day="${b.key}">Open</button>`;
      chart._opts.selected = b.key; chart._draw();
    };
    barChart(chart, { bars, avg, onSelect: select, selected: H.sel?.length === 10 && H.sel.startsWith(H.ym) ? H.sel : null });
    const bestD = md.filter((d) => d.d >= first).reduce((a, b) => (!a || b.kwh > a.kwh ? b : a), null);
    if (chart._opts.selected) select(bars.find((b) => b.key === H.sel));
    else sel.innerHTML = bestD ? `<span>Best · ${dayMed(bestD.d)} · <b>${kwh(bestD.kwh)} kWh</b></span><button class="text-btn" data-day="${bestD.d}">Open</button>` : '';
    const maxV = Math.max(...md.map((d) => d.kwh), 1);
    const list = md.filter((d) => d.d >= first).reverse();
    body.innerHTML = `<div class="section-head"><h2>Days</h2><span class="count">${list.length}</span></div><ul class="list">${list.map((d) => listRow(`data-day="${d.d}"`, relDay(d.d), d.kwh, maxV)).join('')}</ul>`;
  } else if (H.mode === 'year') {
    const y = H.y, months = monthTotals().filter((x) => x.ym.startsWith(`${y}-`));
    const by = new Map(months.map((x) => [+x.ym.slice(5), x.kwh]));
    const total = months.reduce((s, x) => s + x.kwh, 0);
    $('perLabel').textContent = String(y);
    $('perPrev').disabled = y <= +first.slice(0, 4);
    $('perNext').disabled = y >= +T.slice(0, 4);
    $('perTotal').textContent = kwh(total); $('perUnit').textContent = 'kWh';
    const full = months.filter((x) => x.ym < T.slice(0, 7) && x.ym > first.slice(0, 7));
    const avg = full.length ? full.reduce((s, x) => s + x.kwh, 0) / full.length : null;
    const best = months.reduce((a, b) => (b.kwh > (a?.kwh || 0) ? b : a), null);
    $('perSub').innerHTML = `${money(total * rate())}${avg ? ` · ${fmtIN(Math.round(avg))} kWh/month` : ''}`;
    const curM = +T.slice(5, 7), curY = +T.slice(0, 4);
    let projCur = null;
    if (y === curY) {
      const done = daysOf().filter((d) => d.d.startsWith(T.slice(0, 7)) && d.d < T);
      if (done.length >= 3) { const a = done.reduce((s, d) => s + d.kwh, 0) / done.length; projCur = (by.get(curM) || 0) + a * (daysInMonth(curY, curM) - done.length - 1); }
    }
    const bars = MONTHS.map((nm, i) => ({ key: `${y}-${String(i + 1).padStart(2, '0')}`, v: by.get(i + 1) || 0, proj: y === curY && i + 1 === curM ? projCur : null, label: nm[0] }));
    const select = (b) => {
      if (!b.v) return;
      H.sel = b.key;
      sel.innerHTML = `<span>${MONTHS_LONG[+b.key.slice(5) - 1]} · <b>${kwh(b.v)} kWh</b>${b.proj ? ` · ~${fmtIN(Math.round(b.proj))}` : ''}</span><button class="text-btn" data-month="${b.key}">Open</button>`;
      chart._opts.selected = b.key; chart._draw();
    };
    barChart(chart, { bars, avg, onSelect: select, selected: null });
    sel.innerHTML = best ? `<span>Best · ${MONTHS_LONG[+best.ym.slice(5) - 1]} · <b>${kwh(best.kwh)} kWh</b></span><button class="text-btn" data-month="${best.ym}">Open</button>` : '';
    const maxV = Math.max(...months.map((x) => x.kwh), 1);
    body.innerHTML = `<div class="section-head"><h2>Months</h2></div><ul class="list">${[...months].reverse().map((x) => listRow(`data-month="${x.ym}"`, MONTHS_LONG[+x.ym.slice(5) - 1], x.kwh, maxV)).join('')}</ul>`;
  } else renderLifetime();
}
function renderLifetime() {
  const days = daysOf(), T = todayStr(), live = S.live;
  const real = days.filter((d) => d.kwh > 0.05);
  const total = live?.totalKwh ?? real.reduce((s, d) => s + d.kwh, 0);
  const first = real[0]?.d;
  const running = first ? Math.round((Date.parse(T) - Date.parse(first)) / 864e5) + 1 : 0;
  $('perTotal').textContent = total >= 1000 ? (total / 1000).toFixed(2) : kwh(total);
  $('perUnit').textContent = total >= 1000 ? 'MWh' : 'kWh';
  $('perSub').innerHTML = `Since ${first ? fmtDay(first, { day: 'numeric', month: 'short', year: 'numeric' }) : '–'} · ${running} days`;
  const months = monthTotals();
  const chart = $('histChart');
  const bars = months.map((x) => ({ key: x.ym, v: x.kwh, label: MONTHS[+x.ym.slice(5) - 1].slice(0, 3) }));
  barChart(chart, { bars, selected: null, onSelect: (b) => { $('histSelect').innerHTML = `<span>${MONTHS_LONG[+b.key.slice(5) - 1]} ${b.key.slice(0, 4)} · <b>${kwh(b.v)} kWh</b></span><button class="text-btn" data-month="${b.key}">Open</button>`; chart._opts.selected = b.key; chart._draw(); } });

  const best = real.reduce((a, b) => (b.kwh > a.kwh ? b : a), real[0] || { kwh: 0 });
  const bestM = months.reduce((a, b) => (b.kwh > a.kwh ? b : a), months[0] || { kwh: 0 });
  const ref = median(real.map((d) => d.kwh));
  let streak = 0, run = 0, streakEnd = null;
  for (const d of days) { if (d.kwh >= ref) { run++; if (run > streak) { streak = run; streakEnd = d.d; } } else run = 0; }
  const t = rate(), kWcap = capacity() / 1000;
  const r = (ic, tint, k, v, sub = '', attr = '') => `<li><${attr ? 'button' : 'div'} class="row with-icon" ${attr}><span class="row-icon" style="--tint:${tint}">${icon(ic)}</span><div class="row-text"><div class="row-title">${k}</div>${sub ? `<div class="row-sub">${sub}</div>` : ''}</div><span class="row-value"><strong>${v}</strong></span>${attr ? '<svg class="row-chev" aria-hidden="true"><use href="#i-chev-r"/></svg>' : ''}</${attr ? 'button' : 'div'}></li>`;
  $('histSelect').innerHTML = bestM?.ym ? `<span>Best · ${MONTHS_LONG[+bestM.ym.slice(5) - 1]} · <b>${kwh(bestM.kwh)} kWh</b></span><button class="text-btn" data-month="${bestM.ym}">Open</button>` : '';
  $('histBody').innerHTML = `
    <div class="section-head"><h2>Records</h2></div>
    <ul class="list">
      ${best?.d ? r('trophy', 'var(--yellow)', 'Best day', `${kwh(best.kwh)} kWh`, fmtDay(best.d, { day: 'numeric', month: 'short', year: 'numeric' }), `data-day="${best.d}"`) : ''}
      ${r('up', 'var(--green)', 'Longest good run', `${streak} days`, streakEnd ? `≥ ${ref.toFixed(1)} kWh · ended ${dayMed(streakEnd)}` : '')}
      ${r('sun', 'var(--accent)', 'Days over 20 kWh', `${real.filter((d) => d.kwh >= 20).length} of ${real.length}`)}
    </ul>
    <div class="section-head"><h2>Averages</h2></div>
    <ul class="list">
      ${r('chart', 'var(--indigo)', 'Per day', `${(total / Math.max(1, running)).toFixed(1)} kWh`)}
      ${r('clock', 'var(--teal)', 'Full-power hours', `${(total / Math.max(1, running) / kWcap).toFixed(1)} h/day`)}
      ${r('bolt', 'var(--accent)', 'Yield per kW', `${fmtIN(Math.round(total / kWcap))} kWh`)}
    </ul>
    <div class="section-head"><h2>Value</h2></div>
    <ul class="list">
      ${r('rupee', 'var(--green)', 'Electricity', money(total * t))}
      ${r('leaf', 'var(--green)', 'CO₂ avoided', co2(total * S.settings.co2))}
    </ul>`;
}
function wireHistory() {
  document.querySelectorAll('#histSeg button').forEach((b) => b.addEventListener('click', () => { S.hist.mode = b.dataset.mode; S.hist.sel = null; renderHistory(); }));
  $('perPrev').addEventListener('click', () => shiftPeriod(-1));
  $('perNext').addEventListener('click', () => shiftPeriod(1));
  document.addEventListener('click', (ev) => {
    const d = ev.target.closest('[data-day]'); if (d) { openDay(d.dataset.day); return; }
    const m = ev.target.closest('[data-month]');
    if (m) {
      if (!$('sheetWrap').hidden) { hideSheet(); if (history.state?.sheet) history.replaceState({ ...history.state, sheet: 0 }, ''); }
      histInit(); S.hist.mode = 'month'; S.hist.ym = m.dataset.month; S.hist.sel = null;
      if (S.tab !== 'history') goTab('history'); else { renderHistory(); window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); }
      return;
    }
    const h = ev.target.closest('[data-hist]');
    if (h) { histInit(); S.hist.mode = h.dataset.hist; S.hist.sel = null; S.hist.ym = todayStr().slice(0, 7); S.hist.y = +todayStr().slice(0, 4); scrollPos.history = 0; }
  });
}
function shiftPeriod(n) {
  const H = S.hist; H.sel = null;
  if (H.mode === 'month') { let [y, m] = H.ym.split('-').map(Number); m += n; if (m < 1) { m = 12; y--; } if (m > 12) { m = 1; y++; } H.ym = `${y}-${String(m).padStart(2, '0')}`; }
  else if (H.mode === 'year') H.y += n;
  renderHistory();
}

// ---------- INSIGHTS ----------
function renderInsights() {
  const g = buildInsights();
  const sec = (title, items) => (items.length ? `<div class="section-head"><h2>${title}</h2></div><div class="ins-stack">${items.map(insCard).join('')}</div>` : '');
  const allClear = !g.attention.length && S.live ? sec('Status', [{ ic: 'check', tint: 'var(--green)', title: 'All normal', detail: 'No outages, gaps or warnings in two days' }]) : '';
  $('insightsBody').innerHTML = (allClear || sec('Needs attention', g.attention)) + sec('Today', g.today) + sec('This month', g.month) + sec('Milestones', g.milestones);
}

// ---------- KSEB bills ----------
function billView() {
  if (!S.bills.length) return null;
  const sorted = [...bills()].sort((a, b) => (a.month < b.month ? 1 : -1));
  const last = sorted[0];
  return { last, sorted, m: billMath(last, S.settings.bank), next: nextBill(S.bills) /* KSEB's own meter numbers: they decide KSEB's charges */, perKwh: valuePerKwh(bills(), S.settings.bank) };
}
const monthName = (ym) => `${MONTHS_LONG[+ym.slice(5) - 1]}`;
// A bill that KSEB has issued (or should have by now) but that isn't in the app yet
function missingBill(B = billView()) {
  if (!B) return null;
  const have = (ym) => S.bills.some((b) => b.month === ym);
  const exp = B.next?.date;
  if (exp && todayStr() >= exp && !have(exp.slice(0, 7))) return { month: exp.slice(0, 7), expected: exp };
  return null;
}
function renderBills() {
  const B = billView();
  const r = (ic, tint, k, v, sub = '') => `<li><div class="row with-icon"><span class="row-icon" style="--tint:${tint}">${icon(ic)}</span><div class="row-text"><div class="row-title">${k}</div>${sub ? `<div class="row-sub">${sub}</div>` : ''}</div><span class="row-value"><strong>${v}</strong></span></div></li>`;
  if (!B) { $('billList').innerHTML = `<li class="row"><span class="row-label">No bills yet</span><span class="row-value">PDF from kseb.in</span></li>`; return; }
  const { last, m, next } = B, PO = payout();
  const rows = [
    r('rupee', 'var(--green)', `${monthName(last.month)} bill`, money(m.actual), `${last.due && last.due >= todayStr() && m.actual > 0 ? `Due ${dayMed(last.due)} · ` : ''}Without solar ${money(m.without)}${S.pdfs.includes(last.month) ? ` · <a class="bill-pdf" href="/api/bills/pdf?month=${last.month}" target="_blank" rel="noopener">PDF</a>` : ''}`),
    missingBill(B) ? '' : r('calendar', 'var(--blue)', 'Next bill', `~${money(next.amount)}`, `${dayMed(next.date)}${next.covered ? ' · covered by bank' : ''}`),
    r('sun', 'var(--accent)', 'Home use', `${fmtIN(m.home)} kWh`, `${fmtIN(m.self)} from panels · ${fmtIN(m.imp)} from grid`),
    r('up', 'var(--teal)', 'Sent to grid', `${fmtIN(m.exp)} kWh`, `${Math.round((m.exp / Math.max(1, last.gen)) * 100)}% of ${fmtIN(last.gen)} generated${last.kseGen != null && Math.abs(last.kseGen - last.gen) > 20 ? ` (KSEB meter: ${fmtIN(last.kseGen)})` : ''}`),
    r('bank', 'var(--purple)', 'Bank', `${fmtIN(last.bankClose)} units`, `On ${dayMed(last.billDate)} · ≈ ${money(last.bankClose * S.settings.bank)} at ₹${S.settings.bank.toFixed(2)}`),
    PO ? r('rupee', 'var(--green)', 'Year-end payout', `~${money(PO.amount)}`, `~${fmtIN(PO.units)} units left on ${dayMed(PO.fyEnd)} × ₹${PO.rate.toFixed(2)} · paid by ${dayMed(PO.payBy)}`) : '',
    r('bolt', 'var(--yellow)', 'Solar worth', `₹${B.perKwh.toFixed(2)} / kWh`, `${money(m.without - m.actual)} off the bill${m.banked > 0 ? ` + ${fmtIN(m.banked)} units banked (≈ ${money(m.banked * S.settings.bank)})` : ''}`),
  ];
  const older = B.sorted.slice(1).map((b) => {
    const x = billMath(b, S.settings.bank);
    return `<li><div class="row"><span class="row-label">${monthName(b.month)} ${b.month.slice(0, 4)}</span><span class="row-value">${S.pdfs.includes(b.month) ? `<a class="bill-pdf" href="/api/bills/pdf?month=${b.month}" target="_blank" rel="noopener">PDF</a> · ` : ''}${money(x.without)} without solar · <strong>${money(x.actual)}</strong></span><button class="icon-btn" data-delbill="${b.month}" aria-label="Remove ${monthName(b.month)} bill">${icon('trash')}</button></div></li>`;
  });
  const miss = missingBill(B);
  if (miss) rows.unshift(`<li><div class="row with-icon"><span class="row-icon" style="--tint:var(--accent)">${icon('calendar')}</span><div class="row-text"><div class="row-title">${monthName(miss.month)} bill</div><div class="row-sub">Out since ${dayMed(miss.expected)}</div></div><button class="text-btn" data-ksebfetch>Fetch</button></div></li>`);
  $('billList').innerHTML = rows.join('') + older.join('');
}

// read a bill PDF on the phone, show what was read, save only the numbers
const BILL_FIELDS = [
  ['imp', 'From grid', 'kWh'], ['exp', 'To grid', 'kWh'], ['gen', 'Solar meter', 'kWh'],
  ['bankOpen', 'Bank before', 'units'], ['bankClose', 'Bank after', 'units'], ['total', 'Bill amount', '₹'],
];
let pendingBill = null, pendingPdf = null;
const zsum = (z) => (z.n || 0) + (z.o || 0) + (z.p || 0);
function openBillDialog(b, err) {
  pendingBill = b;
  $('billDlgTitle').textContent = b?.month ? `${monthName(b.month)} ${b.month.slice(0, 4)}` : 'Bill';
  $('billDlgSub').textContent = b?.billDate ? `Billed ${dayMed(b.billDate)}${b.due ? ` · due ${dayMed(b.due)}` : ''}` : ' ';
  const val = (k) => (k === 'imp' || k === 'exp' ? zsum(b[k]) : b[k] ?? '');
  $('billFields').innerHTML = b ? BILL_FIELDS.map(([k, label, unit]) => `<li class="row"><label class="row-label" for="bf-${k}">${label}</label><span class="row-input">${unit === '₹' ? '<span class="prefix">₹</span>' : ''}<input id="bf-${k}" data-k="${k}" type="number" inputmode="decimal" step="any" min="0" value="${val(k)}">${unit === '₹' ? '' : `<span class="suffix">${unit}</span>`}</span></li>`).join('') : '';
  $('billErr').hidden = !err; $('billErr').textContent = err || '';
  $('billSave').hidden = !b?.month;
  $('billDlg').showModal();
}
async function saveBill() {
  const b = structuredClone(pendingBill);
  for (const el of $('billFields').querySelectorAll('input')) {
    const k = el.dataset.k, v = parseFloat(el.value);
    if (!(v >= 0)) throw new Error('Check the numbers');
    if (k === 'imp' || k === 'exp') { if (v !== zsum(b[k])) { const rest = (b[k].o || 0) + (b[k].p || 0); b[k] = v >= rest ? { n: v - rest, o: b[k].o, p: b[k].p } : { n: v, o: 0, p: 0 }; } }
    else b[k] = v;
  }
  await storeBill(b);
}
async function storeBill(b) {
  const r = await fetch('/api/bills', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Solar': '1' }, body: JSON.stringify(b), credentials: 'same-origin' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error === 'bad_bill' ? 'Check the numbers' : 'Couldn’t save. Try again.');
  S.bills = j.bills; S.pdfs = j.pdfs || S.pdfs;
  if (pendingPdf && pendingPdf.size < 2 * 1024 * 1024) { // keep the PDF too (the Worker keeps the newest six)
    const p = await fetch(`/api/bills/pdf?month=${b.month}`, { method: 'POST', headers: { 'Content-Type': 'application/pdf', 'X-Solar': '1' }, body: pendingPdf, credentials: 'same-origin' });
    if (p.ok && !S.pdfs.includes(b.month)) S.pdfs = [...S.pdfs, b.month];
  }
  pendingPdf = null;
}
function wireBills() {
  $('billAdd').addEventListener('click', () => $('billFile').click());
  document.addEventListener('click', (ev) => { if (ev.target.closest('[data-addpdf]')) $('billFile').click(); });
  $('billFile').addEventListener('change', async () => {
    const f = $('billFile').files[0]; $('billFile').value = '';
    if (!f) return;
    $('billAdd').textContent = 'Reading…';
    try {
      const b = await readBillPdf(f);
      pendingPdf = f;
      const miss = billMissing(b);
      openBillDialog(b, miss.length ? 'Some numbers couldn’t be read. Fill them in from the bill.' : '');
      if (!b.month) { $('billErr').textContent = 'This doesn’t look like a KSEB bill.'; $('billErr').hidden = false; }
    } catch (e) { console.warn(e); openBillDialog(null, 'Couldn’t read this PDF.'); }
    $('billAdd').textContent = 'Add bill';
  });
  $('billForm').addEventListener('submit', async (ev) => {
    if (ev.submitter?.value !== 'save') return;
    ev.preventDefault();
    try { await saveBill(); $('billDlg').close(); renderAll(); }
    catch (e) { $('billErr').textContent = e.message; $('billErr').hidden = false; }
  });
  document.addEventListener('click', async (ev) => {
    const g = ev.target.closest('[data-goto]');
    if (g) { setTimeout(() => $(`${g.dataset.goto}Head`)?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' }), 60); return; }
    const d = ev.target.closest('[data-delbill]');
    if (d && confirm(`Remove the ${monthName(d.dataset.delbill)} bill?`)) {
      const r = await fetch(`/api/bills?month=${d.dataset.delbill}`, { method: 'DELETE', headers: { 'X-Solar': '1' }, credentials: 'same-origin' });
      if (r.ok) { S.bills = (await r.json()).bills; renderAll(); }
    }
  });
}
async function refreshBills() {
  try { const j = await api('/api/bills'); S.bills = j.bills || []; S.pdfs = j.pdfs || []; renderAll(); } catch {}
}

// Fetch from KSEB: the Worker opens kseb.in "Know your bill" with the saved numbers; the person types
// the captcha, KSEB hands back the latest bill PDF, and the app reads it and keeps it.
function ksebMsg(text, ok = false) { const e = $('ksebErr'); e.textContent = text; e.hidden = !text; e.classList.toggle('dlg-ok', ok); }
function ksebMode(done) { // done: show the result and a single Done button
  $('ksebAsk').hidden = done; $('ksebGo').hidden = done; $('ksebCancel').textContent = done ? 'Done' : 'Cancel';
}
async function ksebImage(keepMsg = false) {
  if (!keepMsg) ksebMsg('Getting the image from KSEB…', true); $('ksebCode').value = ''; $('ksebImg').removeAttribute('src');
  const r = await fetch('/api/kseb/start', { method: 'POST', headers: { 'X-Solar': '1' }, credentials: 'same-origin' }).catch(() => null);
  const j = r ? await r.json().catch(() => ({})) : {};
  if (!r || !r.ok) throw new Error(j.error === 'too_many_tries' ? 'Too many tries. Wait an hour.' : j.error === 'kseb_not_configured' ? 'KSEB numbers not set up'
    : j.error === 'kseb_unreachable' ? 'KSEB blocks the cloud server. Use PDF instead.' : 'KSEB isn’t answering. Try later.');
  if (!keepMsg) ksebMsg('');
  $('ksebImg').src = j.image;
}
async function ksebOpen() {
  ksebMode(false); $('ksebDlg').showModal();
  try { await ksebImage(); $('ksebCode').focus(); } catch (e) { ksebMsg(e.message); }
}
function wireKseb() {
  $('ksebFetch').addEventListener('click', ksebOpen);
  document.addEventListener('click', (ev) => { if (ev.target.closest('[data-ksebfetch]')) ksebOpen(); });
  $('ksebNew').addEventListener('click', () => ksebImage().catch((e) => ksebMsg(e.message)));
  $('ksebForm').addEventListener('submit', async (ev) => {
    if (ev.submitter?.value !== 'go') return;
    ev.preventDefault();
    const code = $('ksebCode').value.trim();
    if (!/^[A-Za-z0-9]{3,8}$/.test(code)) { ksebMsg('Type the letters shown'); return; }
    $('ksebGo').textContent = 'Getting bill…'; $('ksebGo').disabled = true;
    try {
      const r = await fetch('/api/kseb/submit', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Solar': '1' }, body: JSON.stringify({ code }), credentials: 'same-origin' });
      const j = await r.json().catch(() => ({}));
      if (r.status === 410) { ksebMsg('That image expired. Here’s a new one.'); await ksebImage(true); }
      else if (!r.ok) ksebMsg(j.error === 'too_many_tries' ? 'Too many tries. Wait an hour.' : 'KSEB isn’t answering. Try later.');
      else if (!j.ok && j.reason === 'captcha') {
        try { ksebMsg('Letters didn’t match. Try this new one.'); await ksebImage(true); $('ksebCode').focus(); }
        catch (e) { ksebMode(true); ksebMsg(`Letters didn’t match. ${e.message}`); }
      }
      else if (!j.ok) { ksebMode(true); ksebMsg(j.note || 'KSEB had no bill to show.'); }
      else { // KSEB handed over the bill PDF: read it, and keep it straight away when every number was found
        const p = await fetch('/api/kseb/pdf', { method: 'POST', headers: { 'X-Solar': '1' }, credentials: 'same-origin' });
        if (!p.ok) throw new Error('pdf');
        const f = new File([await p.blob()], 'kseb.pdf', { type: 'application/pdf' }), b = await readBillPdf(f);
        pendingPdf = f;
        const gaps = billMissing(b);
        if (b.month && !gaps.length) {
          const had = S.bills.some((x) => x.month === b.month);
          await storeBill(b); pendingPdf = null; renderAll();
          ksebMode(true);
          ksebMsg(`${monthName(b.month)} bill ${had ? 'is already saved' : 'saved'}. ${money(b.total + (b.surcharge || 0))}${b.due ? `, due ${dayMed(b.due)}` : ''}.`, true);
        } else {
          $('ksebDlg').close();
          openBillDialog(b, !b.month ? 'This doesn’t look like a KSEB bill.' : 'Some numbers couldn’t be read. Fill them in from the bill.');
        }
      }
    } catch (e) { console.warn(e); ksebMsg('KSEB isn’t answering. Try later.'); }
    $('ksebGo').textContent = 'Get bill'; $('ksebGo').disabled = false;
  });
}

// ---------- SYSTEM ----------
function renderSystem() {
  const d = S.device, h = S.health, live = S.live;
  const online = !!d && d.online !== false;
  const producing = (d?.acW || 0) > 0;
  const bad = /fault|error/i.test(d?.state || '');
  const state = !d ? '–' : !online ? 'Offline' : d.state || 'Online';
  const W = (w) => (w == null ? '–' : w >= 1000 ? `${(w / 1000).toFixed(2)} kW` : `${Math.round(w)} W`);
  const eff = d && d.pvW > 150 && d.acW > 0 ? (d.acW / d.pvW) * 100 : null;
  const node = (ic, tint, k, v, sub) => `<div class="flow-node"><div class="flow-ic" style="--tint:${tint}">${icon(ic)}</div><div class="flow-k">${k}</div><div class="flow-val">${v}</div><div class="flow-sub">${sub}</div></div>`;
  const link = '<div class="flow-link"><i></i></div>';
  $('flowCard').className = `card flow${producing && !bad ? ' live' : ''}`;
  $('flowCard').innerHTML = `
    <div class="flow-top"><span class="pill ${bad ? 'bad' : online && producing ? 'ok' : online ? 'warn' : 'bad'}">${esc(state)}</span><span class="when">${d?.collectionTime ? ago(d.collectionTime) : ''}</span></div>
    <div class="flow-path">
      ${node('panel', 'var(--blue)', 'Panels', W(d?.pvW), d?.pvV != null ? `${d.pvV.toFixed(0)} V · ${d.pvA?.toFixed(1)} A` : '–')}${link}
      ${node('cpu', 'var(--accent)', 'Inverter', d?.tempC != null ? `${d.tempC.toFixed(0)} °C` : '–', eff ? `${eff.toFixed(1)}% eff.` : `${(capacity() / 1000).toFixed(0)} kW`)}${link}
      ${node('plug', 'var(--green)', 'Grid', W(d?.acW), d?.acV != null ? `${d.acV.toFixed(0)} V · ${d.hz?.toFixed(2)} Hz` : '–')}
    </div>`;
  const row = (k, v, check = null) => `<li class="row"><span class="row-label">${k}</span>${check == null ? '' : check ? `<span class="pill ok">Normal</span>` : '<span class="pill bad">Check</span>'}<span class="row-value"><strong>${v}</strong></span></li>`;
  const oh = outputHealth();
  $('healthNote').textContent = oh ? `Sunlight turned into power, ${oh.n} sunny days${oh.week ? ' this week' : ' this month'}. Healthy is 70–80%.` : '';
  $('checkList').innerHTML = !d ? '<li class="skeleton">–</li>' : [
    `<li class="row"><span class="row-label">Output</span>${oh ? `<span class="pill ${oh.tone}">${oh.label}</span>` : ''}<span class="row-value"><strong>${oh ? `${oh.pct}%` : '–'}</strong></span></li>`,
    row('Grid voltage', d.acV != null ? `${d.acV.toFixed(1)} V` : '–', producing && d.acV ? d.acV >= 207 && d.acV <= 253 : null),
    row('Frequency', d.hz != null ? `${d.hz.toFixed(2)} Hz` : '–', producing && d.hz ? d.hz >= 49.5 && d.hz <= 50.5 : null),
    row('Temperature', d.tempC != null ? `${d.tempC.toFixed(1)} °C` : '–', d.tempC != null ? d.tempC < 60 : null),
  ].join('');
  const exp = h?.sessionExpires ? new Date(h.sessionExpires) : null;
  const daysLeft = exp ? Math.round((exp - Date.now()) / 864e5) : null;
  const fresh = live?.lastUpdate ? Date.now() / 1000 - live.lastUpdate < 25 * 60 || !todayModel().daylight : null;
  // connection rows only flag problems; a healthy link needs no badge
  $('connList').innerHTML = [
    row('Logger', live?.lastUpdate ? ago(live.lastUpdate) : '–', fresh === false ? false : null),
    row('Sign-in until', exp ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(exp) : '–', daysLeft != null && daysLeft <= 21 ? false : null),
    row('Access', 'Read-only'),
  ].join('');
  renderBills();
  const v = S.bills.length ? valuePerKwh(bills(), S.settings.bank) : null;
  $('tariff').disabled = !!v;
  $('tariff').value = v ? v.toFixed(2) : S.settings.tariff;
}
function wireSettings() {
  const t = $('tariff'), c = $('co2'), k = $('bankRate'), pv = $('panels');
  t.value = S.settings.tariff; c.value = S.settings.co2; k.value = S.settings.bank; pv.value = S.settings.panels;
  const save = () => {
    const tv = parseFloat(t.value), cv = parseFloat(c.value), kv = parseFloat(k.value), pw = parseFloat(pv.value);
    if (!t.disabled) { if (tv > 0 && tv < 50) S.settings.tariff = tv; else t.value = S.settings.tariff; }
    if (cv > 0 && cv < 2) S.settings.co2 = cv; else c.value = S.settings.co2;
    if (kv >= 0 && kv < 20) S.settings.bank = kv; else k.value = S.settings.bank;
    if (pw >= 0.5 && pw <= 30) S.settings.panels = pw; else pv.value = S.settings.panels;
    saveSettings(); renderAll();
  };
  for (const el of [t, c, k, pv]) el.addEventListener('change', save);
}

// ---------- notices ----------
const ERR = {
  not_configured: ['Not set up yet', 'Add the SOLARMAN token (see README)'],
  session_expired: ['SOLARMAN sign-in expired', 'Update the token (see README)'],
};
function renderNotices() {
  const out = [];
  if (S.error && !S.stale) {
    const code = S.error.code || S.error.message;
    const [t, d] = ERR[code] || ['Can’t reach SOLARMAN', `Retrying · ${esc(code)}`];
    out.push(`<div class="notice" style="--tint:var(--red)">${icon('alert')}<div><b>${t}</b><p>${d}</p></div></div>`);
  }
  if (S.stale) {
    const tm = new Date(S.stale).toLocaleTimeString('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
    out.push(`<div class="notice" style="--tint:var(--gray)">${icon('wifi-off')}<div><b>Offline</b><p>Showing data from ${tm}</p></div></div>`);
  }
  const exp = S.health?.sessionExpires ? Math.round((new Date(S.health.sessionExpires) - Date.now()) / 864e5) : null;
  if (exp != null && exp < 21) out.push(`<div class="notice">${icon('clock')}<div><b>Sign-in ends in ${exp} days</b><p>Update the SOLARMAN token</p></div></div>`);
  $('notices').innerHTML = out.join('');
  setStatusBar(); // a notice above the hero moves the sky off the top
}

// ---------- day sheet ----------
async function openDay(date) {
  S.sheetDate = date;
  const wrap = $('sheetWrap');
  if (wrap.hidden) {
    if (!history.state?.sheet) history.pushState({ ...history.state, sheet: 1 }, '');
    wrap.hidden = false;
    document.documentElement.style.overflow = 'hidden';
    $('sheetBody').scrollTop = 0;
    requestAnimationFrame(() => requestAnimationFrame(() => wrap.classList.add('open')));
  }
  renderSheet();
  try { await Promise.all([loadCurve(date), loadCurve(addDays(date, -1)).catch(() => null)]); } catch (e) { S.error = e; renderNotices(); }
  if (S.sheetDate === date) renderSheet();
}
// Closing goes through the history entry the sheet added, so the back gesture and the close button agree
function closeSheet() {
  if (history.state?.sheet) history.back(); else hideSheet();
}
function hideSheet() {
  const wrap = $('sheetWrap'), sh = $('sheet');
  wrap.classList.remove('open');
  sh.style.transform = '';
  document.documentElement.style.overflow = '';
  setTimeout(() => { if (!wrap.classList.contains('open')) wrap.hidden = true; }, reduced ? 0 : 450);
}
function renderSheet() {
  const date = S.sheetDate, T = todayStr();
  const c = curveFor(date), p = curveFor(addDays(date, -1));
  const rec = daysOf().find((d) => d.d === date);
  const total = date === T && S.live?.todayKwh != null ? S.live.todayKwh : rec?.kwh ?? c?.total ?? (c ? cum(c) : null);
  const first = daysOf().find((d) => d.kwh > 0.05)?.d;
  $('sheetTitle').textContent = date === T ? 'Today' : date === addDays(T, -1) ? 'Yesterday' : fmtDay(date, { weekday: 'long' });
  $('sheetSub').textContent = fmtDay(date, { day: 'numeric', month: 'long', year: 'numeric' });
  $('sheetPrev').disabled = !!first && date <= first;
  $('sheetNext').disabled = date >= T;
  const ym = date.slice(0, 7), md = daysOf().filter((d) => d.d.startsWith(ym) && d.kwh > 0.05 && d.d < T);
  const avg = md.length ? md.reduce((s, d) => s + d.kwh, 0) / md.length : null;
  const pool = date === T && total != null ? [...md, { d: date, kwh: total }] : md;
  const rank = pool.some((d) => d.d === date) ? [...pool].sort((a, b) => b.kwh - a.kwh).findIndex((d) => d.d === date) + 1 : null;
  const pk = peakOf(c);
  $('sheetTiles').innerHTML = [
    tile('sun', 'var(--accent)', 'Energy', `${kwh(total)}<small>kWh</small>`, avg && total != null ? { cls: total >= avg ? 'up' : 'down', text: `${total >= avg ? '▲' : '▼'} ${pctAbs(total / avg - 1)} vs avg` } : ''),
    tile('bolt', 'var(--yellow)', 'Peak', pk && pk.w > 0 ? `${kW(pk.w)}<small>kW</small>` : '–', pk && pk.w > 0 ? clock(pk.m) : ''),
    tile('trophy', 'var(--purple)', 'Rank', rank ? ordinal(rank) : '–', rank ? `of ${pool.length} days` : ''),
    tile('rupee', 'var(--green)', 'Value', total != null ? money(total * rate()) : '–', total != null ? `${co2(total * S.settings.co2)} CO₂` : ''),
  ].join('');
  const ro = $('sheetReadout');
  const idle = () => (!c ? '&nbsp;' : pk && pk.w > 0 ? `<b>${kwh(total)} kWh</b> · peak ${kW(pk.w)} kW at ${clock(pk.m)}` : 'No production');
  ro.innerHTML = idle();
  dayChart($('sheetChart'), { curve: c, prev: p, live: false, onScrub: (x) => (ro.innerHTML = x ? scrubText(x, 'day before') : idle()) });
  if (!$('sheetHours').hidden) {
    const hrs = hourly(c), best = hrs.reduce((a, b) => (b.e > a.e ? b : a), hrs[0]);
    const hIdle = () => (c && best.e > 0.05 ? `Best hour <b>${hourLabel(best.h)}</b> · ${best.e.toFixed(2)} kWh` : '&nbsp;');
    ro.innerHTML = hIdle();
    hoursChart($('sheetHours'), ro, c, hIdle);
  }
  const ev = events(c);
  $('sheetEvents').innerHTML = !c ? '' : `<div class="section-head"><h2>Events</h2></div><div class="ins-stack">${ev.length ? ev.map((e) => {
    const dur = Math.round(e.to - e.from);
    const [ic, tint, title, detail] = e.kind === 'gap' ? ['wifi-off', 'var(--gray)', `No data ${clock(e.from)}–${clock(e.to)}`, `Logger offline ${dur} min`]
      : e.kind === 'zero' ? ['alert', 'var(--red)', `Output hit zero at ${clock(e.from)}`, `${dur} min · likely a grid trip`]
      : ['cloud', 'var(--teal)', `Dip to ${Math.round(e.low)} W at ${clock(e.from)}`, `${dur} min · passing cloud`];
    return insCard({ ic, tint, title, detail });
  }).join('') : insCard({ ic: 'check', tint: 'var(--green)', title: 'A clean day', detail: 'No outages, dips or gaps' })}</div>`;
}
function wireSheet() {
  $('sheetDone').addEventListener('click', closeSheet);
  $('sheetBackdrop').addEventListener('click', closeSheet);
  $('sheetPrev').addEventListener('click', () => openDay(addDays(S.sheetDate, -1)));
  $('sheetNext').addEventListener('click', () => openDay(addDays(S.sheetDate, 1)));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('sheetWrap').hidden) closeSheet(); });
  // drag the grabber or header down to dismiss, like a native sheet
  const sh = $('sheet');
  let y0 = null, dy = 0;
  const down = (e) => { if (e.target.closest('button')) return; y0 = e.clientY; dy = 0; sh.classList.add('dragging'); e.currentTarget.setPointerCapture(e.pointerId); };
  const move = (e) => { if (y0 == null) return; dy = Math.max(0, e.clientY - y0); sh.style.transform = `translateY(${dy}px)`; };
  const up = () => { if (y0 == null) return; y0 = null; sh.classList.remove('dragging'); if (dy > 110) closeSheet(); else sh.style.transform = ''; };
  for (const el of [$('sheetGrab'), document.querySelector('.sheet-head')]) {
    el.addEventListener('pointerdown', down); el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  }
}

// ---------- navigation ----------
const scrollPos = {};
// ---------- back button ----------
// Android's back gesture (in Chrome, the installed app and the APK) should do what an app does: close
// what's open, go back to Today, then leave. So history only ever holds Today, at most one other tab
// on top of it, and an open day sheet, never every tab visited.
function goTab(tab) {
  if (!['today', 'history', 'insights', 'system'].includes(tab)) tab = 'today';
  const st = history.state || {};
  if (tab === 'today') {
    if (st.sub && !st.sheet) { history.back(); return; }
    history.replaceState(null, '', '#today');
  } else if (st.sub) history.replaceState({ sub: 1 }, '', `#${tab}`);
  else history.pushState({ sub: 1 }, '', `#${tab}`);
  if (S.tab !== tab) showTab(tab);
}
function onNav() {
  if (!history.state?.sheet && !$('sheetWrap').hidden) hideSheet();
  const tab = location.hash.slice(1) || 'today';
  if (tab !== S.tab) showTab(tab);
}
// The APK calls this for the system back button. True when the page handled it.
window.solomBack = () => {
  const d = document.querySelector('dialog[open]');
  if (d) { d.close(); return true; }
  if (!$('sheetWrap').hidden) { closeSheet(); return true; }
  if (S.tab !== 'today') { goTab('today'); return true; }
  return false;
};

function showTab(tab, { keepScroll = false } = {}) {
  if (!['today', 'history', 'insights', 'system'].includes(tab)) tab = 'today';
  const changed = S.tab !== tab;
  if (changed) scrollPos[S.tab] = window.scrollY;
  S.tab = tab;
  document.querySelectorAll('.screen').forEach((s) => {
    const on = s.id === `screen-${tab}`;
    s.hidden = !on;
    if (on && changed && !reduced) { s.classList.remove('enter'); void s.offsetWidth; s.classList.add('enter'); }
  });
  document.querySelectorAll('.tab').forEach((a, i) => {
    const on = a.dataset.tab === tab;
    a.classList.toggle('active', on);
    on ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
    if (on) {
      const bar = document.querySelector('.tabbar'), lens = bar.querySelector('.tab-lens');
      if (changed && !reduced && bar.style.getPropertyValue('--i') !== String(i)) { lens.classList.remove('go'); void lens.offsetWidth; lens.classList.add('go'); }
      bar.style.setProperty('--i', i);
    }
  });
  scene?.setActive(tab === 'today');
  requestAnimationFrame(setStatusBar); setTimeout(setStatusBar, 400); // again once the screen's enter animation settles
  $('navTitle').textContent = $(`screen-${tab}`).dataset.title;
  renderTab();
  if (!keepScroll) window.scrollTo(0, scrollPos[tab] || 0);
  onScroll();
}
function renderTab() {
  try {
    if (S.tab === 'today') renderToday();
    else if (S.tab === 'history') renderHistory();
    else if (S.tab === 'insights') renderInsights();
    else renderSystem();
  } catch (e) { console.error(e); }
}
function renderAll() { renderNotices(); renderTab(); if (!$('sheetWrap').hidden) renderSheet(); }
function onScroll() {
  const t = document.querySelector(`#screen-${S.tab} [data-scroll-title]`);
  const nav = $('navbar').getBoundingClientRect().bottom;
  $('navbar').classList.toggle('on', !!t && t.getBoundingClientRect().bottom < nav);
  setStatusBar();
}

// ---------- refresh ----------
async function refreshLive() {
  try {
    const [live, dev] = await Promise.all([api('/api/live'), api('/api/device').catch(() => S.device)]);
    S.live = live; S.device = dev; S.error = null;
  } catch (e) { S.error = e; }
  renderAll();
}
async function refreshCurves() {
  const T = todayStr();
  try { await Promise.all([loadCurve(T, true), loadCurve(addDays(T, -1))]); } catch (e) { S.error = e; }
  renderAll();
}
async function refreshWeather() {
  try { S.weather = await api('/api/weather'); renderAll(); } catch {} // weather is a nicety; never an error banner
}
async function refreshHistory() {
  try { S.history = await api('/api/history'); } catch (e) { S.error = e; }
  renderAll();
}

async function boot() {
  wireHistory(); wireSettings(); wireSheet(); wireBills(); wireKseb();
  wireDaySwitch('daySeg', 'todayChart', 'todayHours', 'todayLegend');
  wireDaySwitch('sheetSeg', 'sheetChart', 'sheetHours', 'sheetLegend');
  darkMQ.addEventListener?.('change', () => { updateScene(); statusNow = ''; setStatusBar(); });
  setInterval(() => { if (S.tab === 'today') updateScene(); }, 30_000); // the sun keeps moving between data refreshes
  initScene();
  addEventListener('popstate', onNav);
  addEventListener('hashchange', onNav);
  // Tab bar and in-page links to a tab go through goTab, after any handler that sets up the tab's state
  document.addEventListener('click', (ev) => {
    const a = ev.target.closest('a[href^="#"]');
    if (!a || ev.defaultPrevented || ev.metaKey || ev.ctrlKey) return;
    const tab = a.getAttribute('href').slice(1);
    if (!['today', 'history', 'insights', 'system'].includes(tab)) return;
    ev.preventDefault();
    if (tab === S.tab) { window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); return; }
    goTab(tab);
  });
  addEventListener('scroll', onScroll, { passive: true });
  showTab(location.hash.slice(1) || 'today', { keepScroll: true });
  await Promise.allSettled([
    refreshLive(),
    refreshCurves(),
    refreshHistory(),
    refreshWeather(),
    refreshBills(),
    api('/api/health').then((h) => { S.health = h; if (h.lastRefresh?.ok === false) S.error = { code: 'session_expired' }; renderAll(); }).catch(() => {}),
  ]);
  setInterval(refreshLive, 60_000);
  setInterval(refreshCurves, 5 * 60_000);
  setInterval(refreshHistory, 30 * 60_000);
  setInterval(refreshWeather, 15 * 60_000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { refreshLive(); refreshCurves(); } });
  if ('serviceWorker' in navigator && !['localhost', '127.0.0.1'].includes(location.hostname)) navigator.serviceWorker.register('/sw.js').catch(() => {});
}
boot();
