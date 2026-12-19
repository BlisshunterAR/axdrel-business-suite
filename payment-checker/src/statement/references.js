// Find CRM document numbers that customers typed in their transfer message.
//
// The CRM numbers documents as PREFIX-YYYY-MM-NNNNN (ORD-2026-11-00219,
// INV-2026-12-00525, QUO-2026-11-00089). Customers type them in many ways:
//   "INV 2026 12 00531", "INV20261100090", "Fact 2026-11-00330",
//   "Quo -2026-11-00031", "inv2026-11-00055tnv", "Inv2026120364".
// Each hit keeps the exact text it came from, so a person can check it.

const PREFIXES = [
  ['INV', /^(inv|invoice|fact|factuur|fac|kenmerk inv)$/i],
  ['QUO', /^(quo|quote|offerte|off|ofr)$/i],
  ['ORD', /^(ord|order)$/i],
];

// optional prefix word, then year, month and sequence with optional separators
const PATTERN = /(?:\b([a-z]{2,8})\s*[-.:#]?\s*)?(20\d{2})\s*[-/ .]?\s*(0[1-9]|1[0-2])\s*[-/ .]?\s*(\d{3,5})(?!\d)/gi;

/**
 * @param {string} text
 * @returns {{ prefix:'INV'|'QUO'|'ORD'|null, number:string, normalized:string, matchedText:string }[]}
 */
export function findDocumentNumbers(text) {
  const out = [];
  const seen = new Set();
  for (const m of String(text).matchAll(PATTERN)) {
    const [whole, word, year, month, seq] = m;
    const prefix = word ? (PREFIXES.find(([, re]) => re.test(word))?.[0] ?? null) : null;
    const number = `${year}-${month}-${seq.padStart(5, '0')}`;
    const normalized = prefix ? `${prefix}-${number}` : number;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    out.push({ prefix, number, normalized, matchedText: whole.trim() });
  }
  return out;
}
