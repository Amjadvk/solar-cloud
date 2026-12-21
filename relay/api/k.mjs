// Solom KSEB relay. kseb.in only answers Indian addresses and Cloudflare's servers aren't one,
// so the Worker sends its kseb.in requests here (Vercel, Mumbai) and this function makes them.
// It only fetches three kseb.in paths, only for a caller holding RELAY_KEY, and logs nothing.
import { timingSafeEqual } from 'node:crypto';

const ALLOWED = /^https:\/\/kseb\.in\/(knowyourbill|knowyourbilldetail|captcha\/[A-Za-z0-9_\-\/]*)(\?[^#]*)?$/;
const PASS = ['user-agent', 'accept', 'cookie', 'referer', 'x-csrf-token', 'x-requested-with'];

function keyOk(got) {
  const want = process.env.RELAY_KEY || '';
  if (want.length < 32 || typeof got !== 'string' || got.length !== want.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

export async function POST(request) {
  if (!keyOk(request.headers.get('x-relay-key'))) return new Response('no', { status: 403 });
  const { url, headers = {} } = await request.json().catch(() => ({}));
  if (typeof url !== 'string' || !ALLOWED.test(url)) return new Response('no', { status: 400 });
  const out = {};
  for (const k of PASS) if (typeof headers[k] === 'string') out[k] = headers[k];
  let res;
  try {
    res = await fetch(url, { headers: out, redirect: 'manual', signal: AbortSignal.timeout(12000) });
  } catch {
    return new Response('kseb unreachable', { status: 504, headers: { 'x-relay': 'fail' } });
  }
  const h = new Headers({ 'x-relay': 'ok', 'cache-control': 'no-store' });
  const ct = res.headers.get('content-type'); if (ct) h.set('content-type', ct);
  const loc = res.headers.get('location'); if (loc) h.set('location', loc);
  h.set('x-set-cookie', JSON.stringify(res.headers.getSetCookie()));
  return new Response(await res.arrayBuffer(), { status: res.status, headers: h });
}

export function GET() {
  return new Response('Solom relay', { headers: { 'content-type': 'text/plain' } });
}
