// KSEB bills: read the PDF, keep only the numbers, and work out what solar actually saved.
// Nothing identifying (name, address, consumer, bill or meter numbers) leaves parseBill().

// LT-1 domestic tariff, in force from 1 April 2025 (KSEB tariff revision circular 2025-27).
// Checked against a real bill: 101 units of home use → ₹105 fixed charge (single phase).
export const TARIFF = {
  from: '2025-04-01',
  // [up to units, single phase, three phase] in ₹ per month
  fixed: [[50, 50, 130], [100, 85, 175], [150, 105, 205], [200, 140, 215], [250, 160, 235], [300, 220, 240], [350, 240, 250], [400, 260, 260], [500, 285, 285], [Infinity, 310, 310]],
  telescopic: [[50, 3.35], [50, 4.25], [50, 5.35], [50, 7.2], [50, 8.5]], // up to 250 units a month, slab by slab
  flat: [[300, 6.75], [350, 7.6], [400, 7.95], [500, 8.25], [Infinity, 9.2]], // above 250 units, every unit at one rate
  tod: { n: 0.9, p: 1.25, o: 1 }, // above 250 units: day 6 AM–6 PM, peak 6–10 PM, off-peak
  duty: 0.1, // electricity duty on the energy charge
};

const num = (s) => (s == null ? null : Number(String(s).replace(/,/g, '')));
const iso = (dmy) => (dmy ? dmy.replace(/^(\d{2})-(\d{2})-(\d{4})$/, '$3-$2-$1') : null);

export function parseBill(raw) {
  const t = raw.replace(/\s+/g, ' ');
  const m = (re) => t.match(re);
  const period = m(/Billing Period\s*(\d{1,2})\/(\d{4})/);
  const b = {
    month: period ? `${period[2]}-${period[1].padStart(2, '0')}` : null,
    billDate: iso(m(/Bill Date\s*(\d{2}-\d{2}-\d{4})/)?.[1]),
    due: iso(m(/Due Date\s*(\d{2}-\d{2}-\d{4})/)?.[1]),
    phase: /LT-?1\/Three/i.test(t) ? 'three' : 'single',
    imp: { n: 0, o: 0, p: 0 }, exp: { n: 0, o: 0, p: 0 },
    gen: null, bankOpen: null, bankClose: null, billedUnits: null, fixed: null, total: null, surcharge: 0,
  };
  const rd = m(/Status\s*(\d{2}-\d{2}-\d{4})\s*(\d{2}-\d{2}-\d{4})\s*\S+\s*(\d{2}-\d{2}-\d{4})/);
  if (rd) { b.from = iso(rd[2]); b.to = iso(rd[3]); }
  const Z = { Normal: 'n', 'Off Peak': 'o', Peak: 'p' };
  for (const r of t.matchAll(/KWH\s+(Normal|Off Peak|Peak)\s+(Import|Export)\s+[\d.]+\s+[\d.]+\s+[\d.]+\s+([\d.]+)/g)) b[r[2] === 'Import' ? 'imp' : 'exp'][Z[r[1]]] = num(r[3]);
  let gen = null;
  for (const r of t.matchAll(/\d{2}-\d{2}-\d{4}\s+W(?:NL|OP|PK)\s+I\s+[\d.]+\s+[\d.]+\s+[\d.]+\s+([\d.]+)/g)) gen = (gen || 0) + num(r[1]);
  b.gen = gen;
  b.bankOpen = num(m(/Bank Opening\s*(\d+)/)?.[1]);
  b.bankClose = num(m(/Bank Closing\s*(\d+)/)?.[1]);
  b.billedUnits = num(m(/Billed Consumption\s*(\d+)/)?.[1]);
  b.fixed = num(m(/Fixed Charge\s*\[FC\]\s*([\d.,]+)/)?.[1]);
  b.total = num(m(/Total Amt\.?\s*\(Bill#[^)]*\)\s*(?:\([a-z]\)\s*)?([\d.,]+)/i)?.[1]);
  b.surcharge = num(m(/Surcharge\s*([\d.,]+)/)?.[1]) || 0;
  return b;
}

export function billMissing(b) {
  return ['month', 'billDate', 'gen', 'bankOpen', 'bankClose', 'total'].filter((k) => b[k] == null || Number.isNaN(b[k]));
}

// The PDF reader (pdf.js, legacy build so older iPhones cope) loads only when a bill is chosen.
export async function readBillPdf(file) {
  const pdfjs = await import('/vendor/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.mjs';
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  let text = '';
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    text += tc.items.map((x) => x.str + (x.hasEOL ? '\n' : ' ')).join('') + '\n';
  }
  return parseBill(text);
}

// ---------- the money ----------
const sum = (z) => (z.n || 0) + (z.o || 0) + (z.p || 0);
export function fixedCharge(units, phase = 'single') {
  const row = TARIFF.fixed.find(([u]) => units <= u);
  return phase === 'three' ? row[2] : row[1];
}
export function energyCharge(units, zones) {
  if (units <= 0) return 0;
  if (units <= 250) {
    let left = units, e = 0;
    for (const [size, rate] of TARIFF.telescopic) { const u = Math.min(left, size); e += u * rate; left -= u; if (left <= 0) break; }
    return e;
  }
  const rate = TARIFF.flat.find(([u]) => units <= u)[1];
  const z = zones || { n: units, o: 0, p: 0 };
  return rate * (z.n * TARIFF.tod.n + z.p * TARIFF.tod.p + z.o * TARIFF.tod.o);
}
export const withDuty = (e) => e * (1 + TARIFF.duty);

// One bill → what the home used, what it would have cost without solar, and what solar was worth.
// Exported units are valued at the bank rate when they go into the bank; when they come back out to
// cover imports they are worth the full tariff instead, so that difference is credited then.
export function billMath(b, bankRate) {
  const imp = sum(b.imp), exp = sum(b.exp);
  const self = Math.max(0, (b.gen || 0) - exp);
  const home = imp + self;
  const zones = { n: (b.imp.n || 0) + self, o: b.imp.o || 0, p: b.imp.p || 0 };
  const without = fixedCharge(home, b.phase) + withDuty(energyCharge(home, zones));
  const actual = (b.total || 0) + (b.surcharge || 0);
  const fromBank = Math.max(0, Math.min(imp, (b.bankOpen || 0) + exp - (b.bankClose || 0)));
  const banked = exp - fromBank;
  const saved = without - actual + banked * bankRate;
  return { imp, exp, self, home, without, actual, fromBank, banked, saved, perKwh: b.gen ? saved / b.gen : null };
}

// ₹ per kWh of generation, from the bills on file (up to a year)
export function valuePerKwh(bills, bankRate) {
  const recent = [...bills].sort((a, b) => (a.month < b.month ? 1 : -1)).slice(0, 12);
  let s = 0, g = 0;
  for (const b of recent) { if (!b.gen) continue; s += billMath(b, bankRate).saved; g += b.gen; }
  return g > 0 ? s / g : null;
}

export function nextBill(bills) {
  if (!bills.length) return null;
  const sorted = [...bills].sort((a, b) => (a.month < b.month ? -1 : 1));
  const last = sorted[sorted.length - 1], recent = sorted.slice(-3);
  const avg = (f) => recent.reduce((s, b) => s + f(b), 0) / recent.length;
  const imp = avg((b) => sum(b.imp)), home = avg((b) => sum(b.imp) + Math.max(0, (b.gen || 0) - sum(b.exp)));
  const billed = Math.max(0, imp - (last.bankClose || 0));
  const amount = fixedCharge(home, last.phase) + withDuty(energyCharge(billed)) + avg((b) => b.surcharge || 0);
  const [y, mo, d] = last.billDate.split('-').map(Number);
  const date = new Date(Date.UTC(y, mo, d)).toISOString().slice(0, 10); // same day next month
  return { date, amount, covered: billed === 0, bankMonths: imp > 0 ? (last.bankClose || 0) / imp : null };
}

// ---------- the yearly payout ----------
const dayAdd = (s, n) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
const dayDiff = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

// What the panels made over a bill's period, from the inverter's own daily totals. KSEB's generation
// meter agrees with the inverter over months, but how a reading splits between two bills can be
// off by hundreds of units, so the inverter wins whenever it covers the period.
export function inverterGen(b, days) {
  const from = b.from, to = b.billDate || b.to;
  if (!from || !to || !days?.length) return null;
  const n = dayDiff(from, to); if (n <= 0) return null;
  let s = 0, have = 0;
  for (const d of days) if (d.d >= from && d.d < to && d.kwh != null) { s += d.kwh; have++; }
  return have >= n * 0.8 ? Math.round(s * n / have) : null;
}

// KSERC (Renewable Energy and Related Matters) Regulations 2025, 28.4 (viii): units still in the bank
// at the end of the financial year (31 March) are paid at the settlement rate before 30 April.
// The bank grows by exports minus imports, which is simply what the panels make minus what the home
// uses. Home use a day comes from the last bill; the panels' days are the inverter's, and for days
// still to come the same month's average where there is one, else the last 30 days' pace.
// Not modelled: the 2% monthly banking charge and the time-of-day factors in 28.4 (v), which KSEB
// hasn't applied on the bills so far.
export function projectPayout(bills, days, bankRate, today) {
  if (!bills.length) return null;
  const last = [...bills].sort((a, b) => (a.month < b.month ? 1 : -1))[0];
  const to = last.billDate || last.to;
  if (last.bankClose == null || !to) return null;
  const from = last.from || dayAdd(to, -30), n = Math.max(1, dayDiff(from, to));
  const gen = inverterGen(last, days) ?? last.gen;
  if (gen == null) return null;
  const imp = sum(last.imp), exp = sum(last.exp);
  const home = (Math.max(0, gen - exp) + imp) / n;
  const [ty, tm] = to.split('-').map(Number);
  const fyEnd = `${tm >= 4 ? ty + 1 : ty}-03-31`;
  const byDay = new Map(days.filter((d) => d.kwh != null).map((d) => [d.d, d.kwh]));
  const past = days.filter((d) => d.d < today && d.kwh != null).slice(-30);
  const pace = past.length ? past.reduce((s, d) => s + d.kwh, 0) / past.length : 0;
  const monthAvg = {};
  for (const d of days) {
    if (d.kwh == null || d.d >= today) continue;
    const k = d.d.slice(5, 7); (monthAvg[k] ||= [0, 0]); monthAvg[k][0] += d.kwh; monthAvg[k][1]++;
  }
  const est = (d) => { const a = monthAvg[d.slice(5, 7)]; return a && a[1] >= 20 ? a[0] / a[1] : pace; };
  let units = last.bankClose, solar = 0;
  for (let d = to; d <= fyEnd; d = dayAdd(d, 1)) {
    const g = d < today && byDay.has(d) ? byDay.get(d) : est(d);
    solar += g;
    units = Math.max(0, units + g - home);
  }
  return { units: Math.round(units), amount: units * bankRate, rate: bankRate, fyEnd, payBy: `${fyEnd.slice(0, 4)}-04-30`, home, solar, from: to };
}
