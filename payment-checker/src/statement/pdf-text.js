// Step 1: turn a PDF into plain text data with positions.
//
// Runs fully offline with pdf.js (no AI, no internet). Every piece of text on a
// page comes out as { str, x, y, w }, measured in points from the top-left of
// the page as you would read it (rotated pages are turned upright first).
// The statement reader works only on this text data, never on the PDF itself.

import { getDocument, Util } from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';

// Run pdf.js's worker code in this same process (no separate worker file),
// so the program works as one single .exe.
globalThis.pdfjsWorker ??= pdfjsWorker;

/**
 * @param {Uint8Array|Buffer} bytes  the PDF file
 * @returns {Promise<{ pages: { number:number, width:number, height:number, items:{str:string,x:number,y:number,w:number}[] }[] }>}
 */
export async function pdfToTextData(bytes) {
  const data = bytes instanceof Uint8Array && !(typeof Buffer !== 'undefined' && Buffer.isBuffer(bytes))
    ? bytes
    : new Uint8Array(bytes);
  const task = getDocument({
    data,
    verbosity: 0,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: true,
  });
  try {
    const doc = await task.promise;
    const pages = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent({ disableNormalization: true });
      const items = [];
      for (const it of content.items) {
        if (typeof it.str !== 'string') continue;
        const str = it.str.replace(/\s+/g, ' ').trim();
        if (!str) continue; // pdf.js adds empty spacer items; they carry no data
        const m = Util.transform(viewport.transform, it.transform);
        items.push({ str, x: round1(m[4]), y: round1(m[5]), w: round1(it.width) });
      }
      pages.push({ number: n, width: round1(viewport.width), height: round1(viewport.height), items });
      page.cleanup();
    }
    return { pages };
  } finally {
    await task.destroy();
  }
}

/**
 * Plain-text dump of the text data, one PDF text line per output line, so a
 * person can read exactly what the program saw.
 */
export function textDataToPlainText(textData) {
  const out = [];
  for (const page of textData.pages) {
    out.push(`===== Page ${page.number} =====`);
    const rows = groupRows(page.items);
    for (const row of rows) out.push(row.map(i => i.str).join('  |  '));
  }
  return out.join('\n') + '\n';
}

export function groupRows(items, tolerance = 2) {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = [];
  for (const it of sorted) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(last.y - it.y) <= tolerance) last.items.push(it);
    else rows.push({ y: it.y, items: [it] });
  }
  return rows.map(r => r.items.sort((a, b) => a.x - b.x));
}

function round1(n) { return Math.round(n * 10) / 10; }
