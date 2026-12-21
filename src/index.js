// Solar dashboard Worker.
// Reads a fixed set of read-only endpoints from the SOLARMAN Smart web portal using the
// user's own session (refresh token), keeps that session alive, and serves the dashboard.
// It never forwards arbitrary paths and never writes anything to Solarman.

const DAY = 86400;
const REFRESH_MARGIN = 7 * DAY; // refresh the access token when it has less than this left

import FX from '../dev/fixtures.json';
import { gate } from './lock.js';
import { DurableObject } from 'cloudflare:workers';

const TTL = { live: 60, day: 300, month: 1800, year: 3600, total: 3600, history: 1800, device: 60, weather: 900 };

class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const now = () => Math.floor(Date.now() / 1000);

function jwtExp(token) {
  try {
    let s = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    return JSON.parse(atob(s)).exp || 0;
  } catch {
    return 0;
  }
}

async function shortHash(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------- token handling ----------

// SOLARMAN rotates the refresh token on every renewal and cancels the old one, so two renewals
// racing with the same token kill the session. KV can serve a stale copy for up to a minute, which
// let parallel requests do exactly that. The pair therefore lives in one Durable Object: a single
// instance with strongly consistent storage that runs at most one renewal at a time.
// The secret SOLARMAN_REFRESH_TOKEN is only the starting point; putting a new one starts a new chain.
export class Session extends DurableObject {
  async load() {
    const seed = this.env.SOLARMAN_REFRESH_TOKEN;
    const stored = await this.ctx.storage.get('tokens');
    if (!seed && !stored) return null;
    const seedId = seed ? await shortHash(seed) : null;
    if (stored && (!seedId || stored.seedId === seedId)) return stored;
    const fresh = { seedId, refresh: seed, access: null };
    await this.ctx.storage.put('tokens', fresh);
    return fresh;
  }

  // Returns { access } or { error }. `stale` is an access token SOLARMAN just rejected.
  async access(stale = null) {
    const t = await this.load();
    if (!t) return { error: 'not_configured' };
    const fresh = t.access && t.access !== stale && jwtExp(t.access) - now() > (stale ? 60 : REFRESH_MARGIN);
    if (fresh) return { access: t.access };
    if (!this.inflight) this.inflight = this.renew(t).finally(() => (this.inflight = null));
    return this.inflight;
  }

  async renew(t) {
    const body = new URLSearchParams({
      grant_type: 'refresh_token', refresh_token: t.refresh, client_id: 'test', system: 'SOLARMAN', area: this.env.REGION, origin_id: '',
    });
    const r = await fetch(`${this.env.SOLARMAN_BASE}/oauth2-s/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': UA },
      body,
    });
    let j = {};
    try { j = await r.json(); } catch {}
    if (!r.ok || !j.access_token) {
      const parts = String(t.refresh || '').split('.');
      let alg = '?';
      try { alg = JSON.parse(atob(parts[0].replace(/-/g, '+').replace(/_/g, '/'))).alg; } catch {}
      // Shape only, never the token: a cut-off paste shows up as a short last part.
      console.error('solarman renewal failed', r.status, j.code || j.error || '', `alg=${alg} parts=${parts.map((x) => x.length).join('/')} sameAsSecret=${t.refresh === this.env.SOLARMAN_REFRESH_TOKEN} edgeSpace=${/^\s|\s$/.test(this.env.SOLARMAN_REFRESH_TOKEN || '')}`);
      await this.ctx.storage.put('health', { ok: false, at: now(), error: `refresh_failed_${r.status}` });
      return { error: 'session_expired' };
    }
    const next = { seedId: t.seedId, access: j.access_token, refresh: j.refresh_token || t.refresh, refreshedAt: now() };
    await this.ctx.storage.put({ tokens: next, health: { ok: true, at: now() } });
    console.log('solarman renewed');
    return { access: next.access };
  }

  async status() {
    const t = await this.load();
    return {
      sessionExpires: t?.refresh ? new Date(jwtExp(t.refresh) * 1000).toISOString() : null,
      accessExpires: t?.access ? new Date(jwtExp(t.access) * 1000).toISOString() : null,
      lastRefresh: (await this.ctx.storage.get('health')) || null,
    };
  }
}

const session = (env) => env.SESSION.get(env.SESSION.idFromName('solarman'));

async function ensureAccess(env, stale = null) {
  const res = await session(env).access(stale);
  if (res.error === 'not_configured') throw new HttpError(503, 'not_configured');
  if (res.error) throw new HttpError(502, 'session_expired');
  return res;
}

async function sol(env, path) {
  const call = (tok) =>
    fetch(env.SOLARMAN_BASE + path, { headers: { Authorization: `Bearer ${tok}`, Accept: 'application/json', 'User-Agent': UA } });
  let t = await ensureAccess(env);
  let r = await call(t.access);
  if (r.status === 401) {
    t = await ensureAccess(env, t.access);
    r = await call(t.access);
  }
  if (!r.ok) throw new HttpError(502, `upstream_${r.status}`);
  return r.json();
}

// ---------- data shaping (only the fields the dashboard needs) ----------

function localToday(tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(),
  );
}

const kwh = (v) => (v == null ? null : Math.round(v * 100) / 100);

async function getLive(env) {
  const id = env.STATION_ID;
  const [y, m] = localToday(env.TZ).split('-').map(Number);
  const [fast, info, month, year] = await Promise.all([
    sol(env, `/maintain-s/fast/system/${id}`),
    sol(env, `/maintain-s/operating/station/information/${id}?language=en`),
    sol(env, `/maintain-s/history/power/${id}/stats/month?year=${y}&month=${m}`),
    sol(env, `/maintain-s/history/power/${id}/stats/year?year=${y}`),
  ]);
  const power = fast.generationPower ?? info.generationPower ?? null;
  return {
    power,
    capacityW: power && fast.generationCapacity ? Math.round(power / fast.generationCapacity) : null,
    todayKwh: kwh(fast.generationValue),
    monthKwh: kwh(month?.statistics?.generationValue),
    yearKwh: kwh(year?.statistics?.generationValue),
    totalKwh: kwh(fast.generationUploadTotal ?? info.generationTotal),
    peakSunHours: fast.fullPowerHoursDay ?? null,
    network: fast.networkStatusRealtime || fast.networkStatus || info.networkStatus || null,
    warning: fast.warningStatus || info.warningStatus || null,
    lastUpdate: info.lastUpdateTime || null,
  };
}

async function getDay(env, date) {
  const [y, m, d] = date.split('-').map(Number);
  const j = await sol(env, `/maintain-s/history/power/${env.STATION_ID}/record?year=${y}&month=${m}&day=${d}`);
  const points = (j.records || [])
    .filter((r) => r.dateTime)
    .sort((a, b) => a.dateTime - b.dateTime)
    .map((r) => ({ t: r.dateTime, w: r.generationPower ?? 0 }));
  return { date, totalKwh: kwh(j.statistics?.generationValue), points };
}

async function getMonth(env, ym) {
  const [y, m] = ym.split('-').map(Number);
  const j = await sol(env, `/maintain-s/history/power/${env.STATION_ID}/stats/month?year=${y}&month=${m}`);
  const days = (j.records || []).map((r) => ({ day: r.day, kwh: kwh(r.generationValue) })).sort((a, b) => a.day - b.day);
  return { ym, totalKwh: kwh(j.statistics?.generationValue), days };
}

async function getYear(env, y) {
  const j = await sol(env, `/maintain-s/history/power/${env.STATION_ID}/stats/year?year=${y}`);
  const months = (j.records || [])
    .map((r) => ({ month: r.month, kwh: kwh(r.generationValue) }))
    .sort((a, b) => a.month - b.month);
  return { year: Number(y), totalKwh: kwh(j.statistics?.generationValue), months };
}

async function getTotal(env) {
  const endYear = Number(localToday(env.TZ).slice(0, 4));
  const j = await sol(env, `/maintain-s/history/power/${env.STATION_ID}/stats/total?startYear=2015&endYear=${endYear}`);
  const years = (j.records || []).map((r) => ({ year: r.year, kwh: kwh(r.generationValue) })).sort((a, b) => a.year - b.year);
  return { totalKwh: kwh(j.statistics?.generationValue), operatingDays: j.operatingTotalDays ?? null, years };
}

// Every day since commissioning, one call per month (cached for 30 min).
async function getHistory(env) {
  const [sy, sm] = (env.START_YM || '2026-03').split('-').map(Number);
  const [ty, tm] = localToday(env.TZ).split('-').map(Number);
  const months = [];
  for (let y = sy, m = sm; y < ty || (y === ty && m <= tm); m === 12 ? (y++, (m = 1)) : m++) months.push([y, m]);
  const res = await Promise.all(
    months.map(([y, m]) => sol(env, `/maintain-s/history/power/${env.STATION_ID}/stats/month?year=${y}&month=${m}`)),
  );
  const days = [];
  res.forEach((j, i) => {
    const [y, m] = months[i];
    for (const r of j.records || [])
      days.push({ d: `${y}-${String(m).padStart(2, '0')}-${String(r.day).padStart(2, '0')}`, kwh: kwh(r.generationValue) ?? 0 });
  });
  days.sort((a, b) => (a.d < b.d ? -1 : 1));
  return { days };
}

// Inverter readings (read-only detail view the portal shows on its Device page).
const DEVICE_FIELDS = {
  Pr1: 'ratedW', DV1: 'pvV', DC1: 'pvA', DP1: 'pvW', AV1: 'acV', AC1: 'acA', A_Fo1: 'hz', APo_t1: 'acW', T_AC_RDT1: 'tempC',
};
async function getDevice(env) {
  let id = env.DEVICE_ID;
  const call = async (tok) =>
    fetch(`${env.SOLARMAN_BASE}/device-s/device/v5/detail`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA },
      body: JSON.stringify({ deviceId: Number(id), language: 'en', needRealTimeDataFlag: true, terminalCode: 'SOLARMAN3_FAMILY_WEB' }),
    });
  let t = await ensureAccess(env);
  let r = await call(t.access);
  if (r.status === 401) {
    t = await ensureAccess(env, t.access);
    r = await call(t.access);
  }
  if (!r.ok) throw new HttpError(502, `upstream_${r.status}`);
  const j = await r.json();
  const out = { state: null, online: j.connectStatus === 1, collectionTime: j.collectionTime || null };
  for (const c of j.paramCategoryList || [])
    for (const f of c.fieldList || []) {
      if (DEVICE_FIELDS[f.storageName]) out[DEVICE_FIELDS[f.storageName]] = Number(f.value);
      if (f.storageName === 'INV_ST1') out.state = f.value;
    }
  if (out.tempC != null && out.tempC <= -99) out.tempC = null;
  return out;
}

async function getHealth(env, probe) {
  const out = { configured: !!env.SOLARMAN_REFRESH_TOKEN };
  const st = await session(env).status();
  if (st.sessionExpires) out.sessionExpires = st.sessionExpires;
  if (st.accessExpires) out.accessExpires = st.accessExpires;
  out.lastRefresh = st.lastRefresh;
  if (probe) {
    // Reachability check without credentials: expect 401 JSON, not a block page.
    const r = await fetch(`${env.SOLARMAN_BASE}/maintain-s/fast/system/${env.STATION_ID}`, {
      headers: { Accept: 'application/json', 'User-Agent': UA },
    });
    out.probe = { status: r.status, contentType: r.headers.get('content-type'), server: r.headers.get('server') };
    if (!/json/.test(out.probe.contentType || '')) out.probe.page = (await r.text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
  }
  return out;
}

// ---------- weather (Open-Meteo: free, no key) ----------
// Only the village-level coordinates in wrangler.jsonc are sent. Past days come back too, so the app can
// learn how many kWh this roof makes per unit of sunshine and turn tomorrow's forecast into kWh.
async function getWeather(env) {
  const lat = Number(env.WX_LAT), lon = Number(env.WX_LON);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new HttpError(503, 'weather_not_configured');
  const u = new URL('https://api.open-meteo.com/v1/forecast');
  u.search = new URLSearchParams({
    latitude: lat.toFixed(2), longitude: lon.toFixed(2), timezone: env.TZ || 'Asia/Kolkata',
    models: 'ecmwf_ifs025', // the default blend kept reporting drizzle on clear Kerala afternoons; ECMWF matched what was seen
    current: 'temperature_2m,weather_code,cloud_cover,precipitation,is_day',
    hourly: 'weather_code,cloud_cover,precipitation,precipitation_probability',
    daily: 'weather_code,shortwave_radiation_sum,precipitation_sum,precipitation_probability_max,temperature_2m_max,temperature_2m_min,sunrise,sunset',
    past_days: '31', forecast_days: '3',
  });
  const r = await fetch(u, { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new HttpError(502, 'weather_unavailable');
  const j = await r.json();
  const c = j.current || {}, h = j.hourly || {}, d = j.daily || {};
  const today = localToday(env.TZ);
  const tomorrow = new Date(Date.parse(today) + 864e5).toISOString().slice(0, 10);
  const hours = [];
  (h.time || []).forEach((t, i) => {
    if (t.startsWith(today) || t.startsWith(tomorrow))
      hours.push({ t, code: h.weather_code[i], cloud: h.cloud_cover[i], mm: h.precipitation[i], pop: h.precipitation_probability[i] });
  });
  const days = (d.time || []).map((t, i) => ({
    d: t, code: d.weather_code[i], rad: d.shortwave_radiation_sum[i], mm: d.precipitation_sum[i], pop: d.precipitation_probability_max[i],
    hi: d.temperature_2m_max[i], lo: d.temperature_2m_min[i], rise: d.sunrise[i], set: d.sunset[i],
  }));
  return {
    now: { t: c.time, tempC: c.temperature_2m, code: c.weather_code, cloud: c.cloud_cover, mm: c.precipitation, isDay: !!c.is_day },
    hours, days,
  };
}

// ---------- KSEB bills (numbers only, typed in or read from the PDF on the phone) ----------
// Stored under one fixed KV key. Only whitelisted numeric fields and dates are kept, so nothing
// identifying can be saved even if the client sends it.
const BILLS_KEY = 'bills:v1';
const MAX_BILLS = 60;
const PDF_PREFIX = 'billpdf:v1:';
const MAX_PDFS = 6;
async function getBills(env) {
  const list = await env.TOKENS.list({ prefix: PDF_PREFIX });
  return { bills: (await env.TOKENS.get(BILLS_KEY, 'json')) || [], pdfs: list.keys.map((k) => k.name.slice(PDF_PREFIX.length)) };
}
// the bill PDFs themselves: the newest six months, keyed only by the validated month
async function billPdf(request, env) {
  const month = new URL(request.url).searchParams.get('month') || '';
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new HttpError(400, 'bad_month');
  const key = PDF_PREFIX + month;
  if (request.method === 'GET') {
    const buf = await env.TOKENS.get(key, 'arrayBuffer');
    if (!buf) throw new HttpError(404, 'not_found');
    return new Response(buf, { headers: { 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `inline; filename="kseb-${month}.pdf"` } });
  }
  if (request.headers.get('X-Solar') !== '1') throw new HttpError(403, 'forbidden');
  if (request.method === 'DELETE') { await env.TOKENS.delete(key); return json({ ok: true }); }
  const buf = await request.arrayBuffer();
  if (buf.byteLength > 2 * 1024 * 1024) throw new HttpError(413, 'too_large');
  if (new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(5, buf.byteLength))) !== '%PDF-') throw new HttpError(415, 'pdf_only');
  await env.TOKENS.put(key, buf);
  const names = (await env.TOKENS.list({ prefix: PDF_PREFIX })).keys.map((k) => k.name).sort();
  await Promise.all(names.slice(0, Math.max(0, names.length - MAX_PDFS)).map((n) => env.TOKENS.delete(n)));
  return json({ ok: true });
}
function cleanBill(x) {
  const n = (v, max = 1e6) => {
    const f = Number(v);
    if (!Number.isFinite(f) || f < 0 || f > max) throw new HttpError(400, 'bad_bill');
    return Math.round(f * 100) / 100;
  };
  const d = (v, required) => {
    if (v == null && !required) return null;
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new HttpError(400, 'bad_bill');
    return v;
  };
  const z = (o) => ({ n: n(o?.n ?? 0, 1e5), o: n(o?.o ?? 0, 1e5), p: n(o?.p ?? 0, 1e5) });
  if (!x || typeof x !== 'object' || typeof x.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(x.month)) throw new HttpError(400, 'bad_bill');
  return {
    month: x.month, billDate: d(x.billDate, true), due: d(x.due), from: d(x.from), to: d(x.to),
    phase: x.phase === 'three' ? 'three' : 'single',
    imp: z(x.imp), exp: z(x.exp), gen: n(x.gen, 1e5), bankOpen: n(x.bankOpen), bankClose: n(x.bankClose),
    billedUnits: n(x.billedUnits ?? 0, 1e5), fixed: n(x.fixed ?? 0), total: n(x.total), surcharge: n(x.surcharge ?? 0),
  };
}
async function writeBills(request, env) {
  // a custom header can't be sent cross-site without a CORS preflight, which this Worker never grants
  if (request.headers.get('X-Solar') !== '1') throw new HttpError(403, 'forbidden');
  const { bills } = await getBills(env);
  let next;
  if (request.method === 'POST') {
    if (!(request.headers.get('Content-Type') || '').startsWith('application/json')) throw new HttpError(415, 'json_only');
    const body = await request.text();
    if (body.length > 4096) throw new HttpError(413, 'too_large');
    let x;
    try { x = JSON.parse(body); } catch { throw new HttpError(400, 'bad_bill'); }
    const b = cleanBill(x);
    next = [...bills.filter((o) => o.month !== b.month), b].sort((a, c) => (a.month < c.month ? -1 : 1)).slice(-MAX_BILLS);
  } else {
    const month = new URL(request.url).searchParams.get('month') || '';
    if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpError(400, 'bad_month');
    next = bills.filter((o) => o.month !== month);
    await env.TOKENS.delete(PDF_PREFIX + month);
  }
  await env.TOKENS.put(BILLS_KEY, JSON.stringify(next));
  return { ...(await getBills(env)), bills: next };
}

// ---------- KSEB "Know your bill", with a person typing the captcha ----------
// kseb.in/knowyourbill returns the latest bill PDF for a consumer number, mobile number and captcha.
// The two numbers are Worker secrets and never reach the browser. The Worker opens the page, hands
// the app KSEB's captcha image, and submits only after the user has typed it. No captcha solving,
// no automatic retries.
const KSEB = 'https://kseb.in/';
const KSEB_KEY = 'kseb:session';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
function cookiesFrom(res, jar = {}) {
  const all = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean);
  for (const c of all) { const [kv] = c.split(';'); const i = kv.indexOf('='); if (i > 0) jar[kv.slice(0, i).trim()] = kv.slice(i + 1).trim(); }
  return jar;
}
// kseb.in only answers Indian addresses, and Cloudflare's servers don't count. With KSEB_RELAY set
// (the Solom relay on Vercel in Mumbai, see relay/), every kseb.in request goes through it.
async function ksebFetch(env, url, headers) {
  try { return await ksebFetchRaw(env, url, headers); }
  catch (e) { throw e instanceof HttpError ? e : new HttpError(504, 'kseb_unreachable'); }
}
async function ksebFetchRaw(env, url, headers) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const signal = AbortSignal.timeout(15000);
  if (!env.KSEB_RELAY) return fetch(url, { headers, signal });
  const r = await fetch(env.KSEB_RELAY, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', 'X-Relay-Key': env.KSEB_RELAY_KEY || '' },
    body: JSON.stringify({ url, headers: lower }),
  });
  if (r.headers.get('x-relay') !== 'ok') {
    console.error('kseb relay', r.status, r.headers.get('x-relay'));
    throw new HttpError(504, 'kseb_unreachable');
  }
  const h = new Headers();
  for (const k of ['content-type', 'location']) if (r.headers.get(k)) h.set(k, r.headers.get(k));
  let cookies = []; try { cookies = JSON.parse(r.headers.get('x-set-cookie') || '[]'); } catch {}
  for (const c of cookies) h.append('Set-Cookie', c);
  return new Response(await r.arrayBuffer(), { status: r.status, headers: h });
}
const cookieHeader = (jar) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
async function ksebRate(env) {
  const k = 'kseb:rate', n = Number(await env.TOKENS.get(k)) || 0;
  if (n >= 8) throw new HttpError(429, 'too_many_tries');
  await env.TOKENS.put(k, String(n + 1), { expirationTtl: 3600 });
}
async function ksebStart(env) {
  if (!env.KSEB_CONSUMER || !env.KSEB_MOBILE) throw new HttpError(503, 'kseb_not_configured');
  await ksebRate(env);
  const jar = {};
  const page = await ksebFetch(env, KSEB + 'knowyourbill', { 'User-Agent': UA, Accept: 'text/html' });
  cookiesFrom(page, jar);
  const html = await page.text();
  const csrf = html.match(/name="csrf-token" content="([^"]+)"/)?.[1];
  const src = html.match(/class="captcha-image"[^>]*>\s*<img src="(https:\/\/kseb\.in\/captcha\/[^"]+)"/)?.[1];
  if (page.status === 522 || page.status === 524) throw new HttpError(504, 'kseb_unreachable');
  if (!page.ok || !csrf || !src) {
    console.error('kseb page', page.status, page.headers.get('content-type'), page.headers.get('server'), `csrf=${!!csrf} captcha=${!!src} len=${html.length}`, html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160));
    throw new HttpError(502, 'kseb_unavailable');
  }
  const img = await ksebFetch(env, src, { 'User-Agent': UA, Cookie: cookieHeader(jar), Referer: KSEB + 'knowyourbill' });
  cookiesFrom(img, jar);
  if (!img.ok || !/^image\//.test(img.headers.get('content-type') || '')) {
    console.error('kseb captcha', img.status, img.headers.get('content-type'));
    throw new HttpError(502, 'kseb_unavailable');
  }
  const bytes = new Uint8Array(await img.arrayBuffer());
  let bin = ''; for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  await env.TOKENS.put(KSEB_KEY, JSON.stringify({ jar, csrf }), { expirationTtl: 600 });
  return { image: `data:${img.headers.get('content-type') || 'image/png'};base64,${btoa(bin)}` };
}
async function ksebSubmit(request, env) {
  if (request.headers.get('X-Solar') !== '1') throw new HttpError(403, 'forbidden');
  const { code } = await request.json().catch(() => ({}));
  if (typeof code !== 'string' || !/^[A-Za-z0-9]{3,8}$/.test(code)) throw new HttpError(400, 'bad_code');
  const sess = await env.TOKENS.get(KSEB_KEY, 'json');
  if (!sess) throw new HttpError(410, 'captcha_expired');
  await env.TOKENS.delete(KSEB_KEY); // KSEB invalidates a captcha after one check, pass or fail
  const q = new URLSearchParams({ consumerno: env.KSEB_CONSUMER, mobileno: env.KSEB_MOBILE, captcha: code });
  const res = await ksebFetch(env, `${KSEB}knowyourbilldetail?${q}`, {
    'User-Agent': UA, Cookie: cookieHeader(sess.jar), 'X-CSRF-TOKEN': sess.csrf, 'X-Requested-With': 'XMLHttpRequest',
    Accept: 'application/json, text/javascript, */*; q=0.01', Referer: KSEB + 'knowyourbill',
  });
  const j = await res.json().catch(() => null);
  if (!j || (!res.ok && res.status !== 422)) throw new HttpError(502, 'kseb_unavailable'); // expired session, outage, error page
  if (j?.pdf_file_data) {
    const bin = atob(j.pdf_file_data);
    if (bin.slice(0, 5) !== '%PDF-' || bin.length > 2 * 1024 * 1024) throw new HttpError(502, 'kseb_unexpected');
    const buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    await env.TOKENS.put('kseb:pdf', buf, { expirationTtl: 600 });
    return { ok: true, pdf: true };
  }
  // No PDF: wrong letters (Laravel answers 422, or a message about the captcha), or no bill to show.
  const msg = String(j.msg || Object.values(j.errors || {}).flat().join(' ') || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const wrong = res.status === 422 || /captcha/i.test(msg);
  // keep KSEB's short notices (they never contain the bill) so the app can show them; drop anything long
  return { ok: false, reason: wrong ? 'captcha' : 'nobill', note: !wrong && msg.length < 140 ? msg.replace(/\d{5,}/g, '…') : '' };
}
async function ksebPdf(env) {
  const buf = await env.TOKENS.get('kseb:pdf', 'arrayBuffer');
  if (!buf) throw new HttpError(404, 'not_found');
  await env.TOKENS.delete('kseb:pdf');
  return new Response(buf, { headers: { 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
}

// ---------- local preview from a real snapshot (MOCK=1 in .dev.vars) ----------

function fxCurve(date) {
  const day = FX.days[date];
  if (day) {
    const [total, t0, s] = day;
    return { total, points: s.split(' ').map((p) => p.split(':').map(Number)).map(([i, w]) => ({ t: t0 + i * 300, w })) };
  }
  // Other dates: yesterday's shape scaled to that day's real total.
  const ref = fxCurve('2026-11-20');
  const [y, m, d] = date.split('-').map(Number);
  const rec = (FX.months[m]?.[1] || '').split(' ').map((p) => p.split(':').map(Number)).find(([dd]) => dd === d);
  const total = rec ? rec[1] : 0;
  const shift = Date.UTC(y, m - 1, d) / 1000 - Date.UTC(2026, 10, 20) / 1000;
  return { total, points: ref.points.map((p) => ({ t: p.t + shift, w: Math.round((p.w * total) / ref.total) })) };
}

// The snapshot was taken on 2026-11-21; the preview slides it forward so "today" is always the real today.
const FX_TODAY = '2026-11-21';
const fxShiftDays = () => Math.round((Date.parse(localToday('Asia/Kolkata')) - Date.parse(FX_TODAY)) / 864e5);
const shiftDate = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);

function mock(kind, param) {
  const off = fxShiftDays();
  if (kind === 'live') {
    // keep the preview coherent: power and today's energy follow the fixture curve up to the current time
    const t = now();
    const seen = fxCurve(FX_TODAY).points.map((p) => ({ t: p.t + off * 86400, w: p.w })).filter((p) => p.t <= t);
    const last = seen[seen.length - 1];
    const todayKwh = Math.round(seen.reduce((e, p) => e + (p.w * 5) / 60 / 1000, 0) * 10) / 10;
    const power = last && t - last.t < 900 ? last.w : 0;
    return {
      power, capacityW: 5000, todayKwh, monthKwh: 321.6 + todayKwh, yearKwh: 3686.7 + todayKwh, totalKwh: 3696.5 + todayKwh,
      peakSunHours: Math.round((todayKwh / 5) * 100) / 100, network: 'NORMAL', warning: 'NORMAL', lastUpdate: last ? last.t + 60 : t - 160,
    };
  }
  if (kind === 'day') {
    const c = fxCurve(shiftDate(param, -off));
    return { date: param, totalKwh: c.total, points: c.points.map((p) => ({ t: p.t + off * 86400, w: p.w })) };
  }
  if (kind === 'history') {
    const days = [];
    for (const [m, [, s]] of Object.entries(FX.months))
      for (const [d, v] of s.split(' ').map((p) => p.split(':').map(Number)))
        days.push({ d: `2026-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, kwh: v });
    days.sort((a, b) => (a.d < b.d ? -1 : 1));
    return { days: days.filter((x) => x.d <= FX_TODAY).map((x) => ({ ...x, d: shiftDate(x.d, off) })) };
  }
  if (kind === 'device') {
    const l = mock('live');
    const ac = l.power, dc = Math.round(ac / 0.951);
    return { ...FX.device, state: ac > 0 ? 'Grid connected' : 'Standby', online: true, collectionTime: l.lastUpdate, pvV: ac ? 312.6 : 0, pvA: ac ? Math.round((dc / 312.6) * 10) / 10 : 0, pvW: dc, acV: 229.8, acA: Math.round((ac / 229.8) * 10) / 10, acW: ac, hz: 50.01, tempC: ac ? 34 + ac / 300 : 31.5 };
  }
  if (kind === 'month') {
    const [, m] = param.split('-').map(Number);
    const [total, s] = FX.months[m] || [0, ''];
    return { ym: param, totalKwh: total, days: s ? s.split(' ').map((p) => p.split(':').map(Number)).map(([day, v]) => ({ day, kwh: v })) : [] };
  }
  if (kind === 'year') return { year: Number(param), totalKwh: FX.year[0], months: FX.year[1].split(' ').map((p) => p.split(':').map(Number)).map(([month, v]) => ({ month, kwh: v })) };
  if (kind === 'total') return { totalKwh: FX.total[0], operatingDays: FX.total[1], years: [{ year: 2026, kwh: FX.total[0] }] };
  if (kind === 'health') return { configured: true, sessionExpires: '2027-05-20T11:39:02.000Z', lastRefresh: { ok: true, at: now() } };
}

// ---------- routing ----------

const json = (data, status = 200, maxAge = 0) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': maxAge ? `private, max-age=${maxAge}` : 'no-store',
    },
  });

async function handleApi(request, env, ctx) {
  const url = new URL(request.url);
  const route = url.pathname.replace(/^\/api\//, '');
  const q = url.searchParams;
  const today = localToday(env.TZ);

  let kind, param, load;
  if (route === 'live') {
    kind = 'live';
    load = () => getLive(env);
  } else if (route === 'day') {
    param = q.get('date') || today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(param)) throw new HttpError(400, 'bad_date');
    kind = 'day';
    load = () => getDay(env, param);
  } else if (route === 'month') {
    param = q.get('ym') || today.slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(param)) throw new HttpError(400, 'bad_month');
    kind = 'month';
    load = () => getMonth(env, param);
  } else if (route === 'year') {
    param = q.get('y') || today.slice(0, 4);
    if (!/^\d{4}$/.test(param)) throw new HttpError(400, 'bad_year');
    kind = 'year';
    load = () => getYear(env, param);
  } else if (route === 'total') {
    kind = 'total';
    load = () => getTotal(env);
  } else if (route === 'history') {
    kind = 'history';
    param = today;
    load = () => getHistory(env);
  } else if (route === 'device') {
    kind = 'device';
    load = () => getDevice(env);
  } else if (route === 'weather') {
    kind = 'weather';
    param = today;
    load = () => getWeather(env);
  } else if (route === 'bills/pdf') {
    return billPdf(request, env);
  } else if (route === 'kseb/start') {
    if (request.method !== 'POST' || request.headers.get('X-Solar') !== '1') throw new HttpError(403, 'forbidden');
    return json(await ksebStart(env));
  } else if (route === 'kseb/pdf') {
    if (request.method !== 'POST' || request.headers.get('X-Solar') !== '1') throw new HttpError(403, 'forbidden');
    return ksebPdf(env);
  } else if (route === 'kseb/submit') {
    return json(await ksebSubmit(request, env));
  } else if (route === 'bills') {
    // never edge-cached: a read right after saving a bill must see it
    return json(request.method === 'GET' ? await getBills(env) : await writeBills(request, env));
  } else if (route === 'health') {
    if (env.MOCK === '1') return json(mock('health'));
    return json(await getHealth(env, q.get('probe') === '1'));
  } else {
    throw new HttpError(404, 'not_found');
  }

  if (env.MOCK === '1' && kind !== 'weather') return json(mock(kind, param)); // weather is real even in preview

  // Short edge cache so opening the dashboard repeatedly doesn't hammer Solarman.
  const cacheKey = new Request(`https://cache.solar/${kind}/${param || ''}`);
  const cache = caches.default;
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  const res = json(await load(), 200, TTL[kind]);
  ctx.waitUntil(cache.put(cacheKey, res.clone()));
  return res;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const locked = await gate(request, env); // every request, files included, passes the passcode lock first
    if (locked) return locked;
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    // everything is read-only except saving or removing a KSEB bill
    const writable = (['/api/bills', '/api/bills/pdf'].includes(url.pathname) && (request.method === 'POST' || request.method === 'DELETE'))
      || (['/api/kseb/start', '/api/kseb/submit', '/api/kseb/pdf'].includes(url.pathname) && request.method === 'POST');
    if (request.method !== 'GET' && !writable) return json({ error: 'method_not_allowed' }, 405);
    try {
      return await handleApi(request, env, ctx);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.code }, e.status);
      console.error(e);
      return json({ error: 'internal' }, 500);
    }
  },

  // Every 6 hours: keep the access token fresh so the session never lapses unnoticed.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      ensureAccess(env).catch((e) => console.error('scheduled refresh failed', e.code || e.message)),
    );
  },
};
