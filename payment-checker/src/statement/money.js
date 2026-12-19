// Money is kept in whole cents (integers) everywhere, so sums are always exact.

const AMOUNT = /^(\d{1,3}(?:,\d{3})*|\d+)\.(\d{2})$/;

/** "1,591.76" -> 159176. Returns null if the text is not exactly an amount. */
export function parseAmount(text) {
  const m = AMOUNT.exec(String(text).trim());
  if (!m) return null;
  const cents = Number(m[1].replace(/,/g, '')) * 100 + Number(m[2]);
  return Number.isSafeInteger(cents) ? cents : null;
}

/** "359,504.63 CR" -> 35950463, "12.00 DR" -> -1200. Null if not that shape. */
export function parseBalance(text) {
  const m = /^(\S+)\s*(CR|DR)$/.exec(String(text).replace(/\s+/g, ' ').trim());
  if (!m) return null;
  const cents = parseAmount(m[1]);
  if (cents === null) return null;
  return m[2] === 'DR' ? -cents : cents;
}

/** 159176 -> "1,591.76" (negative -> "-1,591.76") */
export function formatCents(cents) {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${whole}.${String(abs % 100).padStart(2, '0')}`;
}

/** "18/12/2026" -> "2026-12-18". Null if not a real calendar date. */
export function parseDmy(text) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(text).trim());
  if (!m) return null;
  const [, d, mo, y] = m;
  const dt = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  if (dt.getUTCFullYear() !== Number(y) || dt.getUTCMonth() !== Number(mo) - 1 || dt.getUTCDate() !== Number(d)) return null;
  return `${y}-${mo}-${d}`;
}
