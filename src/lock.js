// Passcode lock: one shared 4-digit code (Worker secret APP_PASSCODE) for the family.
// A correct code sets a long-lived HttpOnly cookie. Changing the secret signs everyone out.
// With no valid secret the whole app stays locked (fails closed).

const COOKIE = 'solom';
const YEAR = 365 * 86400;
const MAX_FAILS = 10; // per IP per hour
const MAX_FAILS_DAY = 100; // all IPs together: 4 digits is only 10,000 codes. Phones already unlocked are unaffected.

// Files the lock screen and the home-screen icon need before anyone has unlocked.
const OPEN = new Set(['/manifest.webmanifest', '/icon.svg', '/icon-180.png', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/fonts/roboto-var.woff2']);

const enc = new TextEncoder();
const ready = (env) => /^\d{4}$/.test(env.APP_PASSCODE || '');

async function mac(env, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.APP_PASSCODE), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}
const b64 = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sameBytes = (a, b) => a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b);

async function unlocked(request, env) {
  if (!ready(env)) return false;
  const m = (request.headers.get('Cookie') || '').match(/(?:^|;\s*)solom=([A-Za-z0-9_-]+)/);
  if (!m) return false;
  return sameBytes(enc.encode(m[1]), enc.encode(b64(await mac(env, 'solom-session-v1'))));
}

const reply = (data, status, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra } });

async function unlock(request, env) {
  if (request.method !== 'POST' || request.headers.get('X-Solar') !== '1') return reply({ error: 'forbidden' }, 403);
  if (!ready(env)) return reply({ error: 'not_set' }, 503);
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const key = `lock:fails:${ip}`;
  const dayKey = `lock:fails:day:${new Date().toISOString().slice(0, 10)}`;
  const [fails, dayFails] = (await Promise.all([env.TOKENS.get(key), env.TOKENS.get(dayKey)])).map((v) => Number(v) || 0);
  if (fails >= MAX_FAILS || dayFails >= MAX_FAILS_DAY) return reply({ error: 'too_many_tries' }, 429);
  let code = '';
  try { code = String((await request.json()).code || ''); } catch {}
  const ok = /^\d{4}$/.test(code) && sameBytes(await mac(env, 'code:' + code), await mac(env, 'code:' + env.APP_PASSCODE));
  if (!ok) {
    await Promise.all([env.TOKENS.put(key, String(fails + 1), { expirationTtl: 3600 }), env.TOKENS.put(dayKey, String(dayFails + 1), { expirationTtl: 2 * 86400 })]);
    return reply({ error: 'wrong_code', left: MAX_FAILS - fails - 1 }, 401);
  }
  if (fails) await env.TOKENS.delete(key);
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return reply({ ok: true }, 200, {
    'Set-Cookie': `${COOKIE}=${b64(await mac(env, 'solom-session-v1'))}; Path=/; Max-Age=${YEAR}; HttpOnly; SameSite=Lax${secure}`,
  });
}

// Returns a Response when the request must stop at the lock, or null to let it through.
export async function gate(request, env) {
  const { pathname } = new URL(request.url);
  if (pathname === '/api/unlock') return unlock(request, env);
  if (OPEN.has(pathname) && request.method === 'GET') return null;
  if (await unlocked(request, env)) return null;
  if (pathname.startsWith('/api/')) return reply({ error: 'locked' }, 401);
  const page = request.headers.get('Sec-Fetch-Dest') === 'document' || (request.headers.get('Accept') || '').includes('text/html');
  if (!page) return new Response('Locked', { status: 401, headers: { 'Cache-Control': 'no-store' } });
  // 401 so the offline cache never keeps the lock screen in place of the app.
  return new Response(lockPage(ready(env)), {
    status: 401,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' },
  });
}

const lockPage = (isSet) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Solom</title>
<meta name="theme-color" content="#f3f3f6" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Solom">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" type="image/svg+xml" href="/icon.svg">
<link rel="apple-touch-icon" href="/icon-180.png">
<link rel="preload" href="/fonts/roboto-var.woff2" as="font" type="font/woff2" crossorigin>
<style>
@font-face { font-family: "Roboto"; src: url(/fonts/roboto-var.woff2) format("woff2"); font-weight: 300 700; font-display: swap; }
:root {
  --bg: #f3f3f6; --label: #0b0b0f; --label-2: rgba(60, 60, 67, .62); --key: rgba(120, 120, 128, .12); --key-down: rgba(120, 120, 128, .28);
  --dot: rgba(60, 60, 67, .3); --accent: #3f8f12; --red: #ff3b30;
  --grad: linear-gradient(135deg, #e4fbae 0%, #a3e635 48%, #22c55e 100%);
  --font: "Roboto", -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
}
@media (prefers-color-scheme: dark) { :root {
  --bg: #000; --label: #f5f5f7; --label-2: rgba(235, 235, 245, .6); --key: rgba(120, 120, 128, .24); --key-down: rgba(120, 120, 128, .45);
  --dot: rgba(235, 235, 245, .3); --accent: #a3e635; --red: #ff453a; } }
* { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
html, body { height: 100%; margin: 0; }
body { background: var(--bg); color: var(--label); font: 400 17px/1.3 var(--font); -webkit-font-smoothing: antialiased;
  display: grid; place-items: center; padding: max(24px, var(--safe-top, env(safe-area-inset-top))) 16px max(24px, var(--safe-bottom, env(safe-area-inset-bottom)));
  user-select: none; -webkit-user-select: none; overflow: hidden; }
main { width: 100%; max-width: 320px; display: grid; justify-items: center; }
.logo { width: 64px; height: 64px; border-radius: 15px; box-shadow: 0 8px 24px rgba(101, 163, 13, .28); }
h1 { font-size: 20px; font-weight: 400; margin: 22px 0 0; }
.dots { display: flex; gap: 22px; margin: 22px 0 10px; height: 14px; }
.dots span { width: 13px; height: 13px; border-radius: 50%; box-shadow: inset 0 0 0 1.5px var(--dot); transition: background .15s, box-shadow .15s, transform .2s var(--spring, ease); }
.dots span.on { background: var(--label); box-shadow: none; }
.ok .dots span { background: var(--accent); box-shadow: none; transform: scale(1.15); }
.msg { min-height: 20px; font-size: 14px; color: var(--label-2); text-align: center; }
.msg.bad { color: var(--red); }
.shake .dots { animation: shake .42s cubic-bezier(.36, .07, .19, .97); }
@keyframes shake { 15%, 55% { transform: translateX(-10px); } 35%, 75% { transform: translateX(10px); } 90% { transform: translateX(-3px); } }
.pad { display: grid; grid-template-columns: repeat(3, 78px); gap: 16px 24px; margin-top: 30px; }
.pad button { width: 78px; height: 78px; border-radius: 50%; border: 0; background: var(--key); color: var(--label);
  font: 300 34px/1 var(--font); cursor: pointer; display: grid; place-items: center; transition: background .25s; touch-action: manipulation; }
.pad button:active, .pad button.down { background: var(--key-down); transition: none; }
.pad button:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.pad .plain { background: none; font-size: 17px; font-weight: 400; color: var(--label-2); }
.pad .plain:active, .pad .plain.down { background: none; color: var(--label); }
.pad .plain svg { width: 26px; height: 26px; }
.pad .gap { visibility: hidden; }
.busy .pad { pointer-events: none; opacity: .5; transition: opacity .2s; }
@media (max-height: 640px) { .pad { grid-template-columns: repeat(3, 68px); gap: 12px 22px; margin-top: 22px; } .pad button { width: 68px; height: 68px; font-size: 30px; } h1 { margin-top: 14px; } .logo { width: 52px; height: 52px; border-radius: 12px; } }
@media (prefers-reduced-motion: reduce) { .shake .dots { animation: none; } .dots span { transition: none; } }
</style>
</head>
<body>
<main id="m">
  <img class="logo" src="/icon.svg" alt="" width="64" height="64">
  <h1>${isSet ? 'Enter passcode' : 'Solom is locked'}</h1>
  <div class="dots" aria-hidden="true"><span></span><span></span><span></span><span></span></div>
  <p class="msg" id="msg" role="status" aria-live="polite">${isSet ? '' : 'Passcode not set up yet'}</p>
  ${isSet ? `<div class="pad" id="pad">
    ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button type="button" data-k="${n}">${n}</button>`).join('')}
    <span class="gap"></span><button type="button" data-k="0">0</button>
    <button type="button" class="plain" data-k="del" aria-label="Delete"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M10.05 6.5h8.2A1.75 1.75 0 0 1 20 8.25v7.5a1.75 1.75 0 0 1-1.75 1.75h-8.2a1.75 1.75 0 0 1-1.29-.57l-3.4-3.75a1.75 1.75 0 0 1 0-2.36l3.4-3.75a1.75 1.75 0 0 1 1.29-.57Zm0 1.5a.25.25 0 0 0-.18.08l-3.4 3.75a.25.25 0 0 0 0 .34l3.4 3.75c.05.05.11.08.18.08h8.2a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25h-8.2Zm2.17 2.22a.75.75 0 0 1 1.06 0l1.22 1.22 1.22-1.22a.75.75 0 1 1 1.06 1.06L15.56 12l1.22 1.22a.75.75 0 1 1-1.06 1.06l-1.22-1.22-1.22 1.22a.75.75 0 1 1-1.06-1.06L13.44 12l-1.22-1.22a.75.75 0 0 1 0-1.06Z"/></svg></button>
  </div>` : ''}
</main>
${isSet ? `<script>
(() => {
  const m = document.getElementById('m'), msg = document.getElementById('msg'), dots = [...document.querySelectorAll('.dots span')];
  let code = '', busy = false;
  const show = () => dots.forEach((d, i) => d.classList.toggle('on', i < code.length));
  const say = (t, bad) => { msg.textContent = t; msg.classList.toggle('bad', !!bad); };
  async function send() {
    busy = true; m.classList.add('busy');
    let r, j = {};
    try { r = await fetch('/api/unlock', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Solar': '1' }, body: JSON.stringify({ code }), credentials: 'same-origin' }); j = await r.json().catch(() => ({})); }
    catch { r = null; }
    if (r && r.ok) { m.classList.add('ok'); setTimeout(() => location.reload(), 220); return; }
    code = ''; m.classList.remove('busy'); busy = false;
    m.classList.remove('shake'); void m.offsetWidth; m.classList.add('shake');
    navigator.vibrate?.(60);
    setTimeout(show, 120);
    if (!r) say('No connection', true);
    else if (r.status === 429) say('Too many tries. Try again later', true);
    else if (j.error === 'wrong_code') say(j.left <= 3 ? 'Wrong passcode · ' + j.left + ' tries left' : 'Wrong passcode', true);
    else say('Something went wrong', true);
  }
  function key(k) {
    if (busy) return;
    if (k === 'del') { code = code.slice(0, -1); show(); return; }
    if (code.length >= 4) return;
    code += k; show();
    if (code.length === 1) say('');
    if (code.length === 4) setTimeout(send, 120);
  }
  document.getElementById('pad').addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (b) key(b.dataset.k); });
  addEventListener('keydown', (e) => {
    const k = /^[0-9]$/.test(e.key) ? e.key : e.key === 'Backspace' ? 'del' : null;
    if (!k) return;
    e.preventDefault(); key(k);
    const b = document.querySelector('[data-k="' + k + '"]'); b?.classList.add('down'); setTimeout(() => b?.classList.remove('down'), 120);
  });
})();
</script>` : ''}
</body>
</html>`;
