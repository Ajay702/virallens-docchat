import mammoth from "mammoth";

/** One logical line of document text, with where it came from. */
export interface Line {
  text: string;
  page: number | null;
  /** True when the line looks like a table row (cells separated by " | "). */
  table: boolean;
}

export interface ParsedDocument {
  lines: Line[];
  pageCount: number | null;
}

export class UnsupportedDocumentError extends Error {}

export const SUPPORTED_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
};

export function detectType(filename: string, data: Buffer): keyof typeof SUPPORTED_TYPES | null {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  // Trust magic bytes over the extension where we can.
  if (data.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (ext === "docx" && data.subarray(0, 2).toString("latin1") === "PK") return "docx";
  if (["txt", "md", "csv"].includes(ext) && !data.subarray(0, 8000).includes(0)) return ext as "txt" | "md" | "csv";
  return null;
}

export async function parseDocument(type: string, data: Buffer): Promise<ParsedDocument> {
  switch (type) {
    case "pdf":
      return parsePdf(data);
    case "docx":
      return parseDocx(data);
    case "csv":
      return { lines: parseCsv(data.toString("utf8")), pageCount: null };
    default:
      return { lines: textLines(data.toString("utf8")), pageCount: null };
  }
}

// ---------------------------------------------------------------- PDF

interface PdfItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

let pdfjsPromise: Promise<typeof import("pdfjs-dist/legacy/build/pdf.mjs")> | null = null;
function loadPdfjs() {
  pdfjsPromise ??= import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjsPromise;
}

async function parsePdf(data: Buffer): Promise<ParsedDocument> {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({
    data: new Uint8Array(data),
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  const doc = await task.promise.catch((err: Error) => {
      if (err.name === "PasswordException") throw new UnsupportedDocumentError("This PDF is password-protected. Remove the password and upload it again.");
      throw new UnsupportedDocumentError("This file could not be read as a PDF. It may be damaged.");
    });

  const pages: Line[][] = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const items: PdfItem[] = [];
      for (const it of content.items) {
        if (!("str" in it) || !it.str.trim()) continue;
        items.push({ str: it.str, x: it.transform[4], y: it.transform[5], width: it.width, height: Math.abs(it.transform[3]) || it.height || 10 });
      }
      pages.push(itemsToLines(items, p));
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }

  const lines = removeRepeatedHeadersFooters(pages).flat();
  const chars = lines.reduce((n, l) => n + l.text.length, 0);
  if (chars < Math.max(50, 20 * pages.length)) {
    throw new UnsupportedDocumentError(
      "This PDF has almost no selectable text — it looks like a scanned image. Scanned PDFs need OCR, which isn't supported yet.",
    );
  }
  return { lines, pageCount: pages.length };
}

/**
 * Rebuilds reading-order lines from positioned text items.
 * Items on the same baseline become one line; wide horizontal gaps become " | "
 * so that table rows keep their column boundaries.
 */
export function itemsToLines(items: PdfItem[], page: number): Line[] {
  if (!items.length) return [];
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: PdfItem[][] = [];
  for (const it of sorted) {
    const row = rows[rows.length - 1];
    const tol = Math.max(2, Math.min(it.height, row?.[0].height ?? it.height) * 0.5);
    if (row && Math.abs(row[0].y - it.y) <= tol) row.push(it);
    else rows.push([it]);
  }

  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    let text = "";
    let cells = 1;
    for (let i = 0; i < row.length; i++) {
      const it = row[i];
      if (i > 0) {
        const prev = row[i - 1];
        const gap = it.x - (prev.x + prev.width);
        const size = Math.max(prev.height, 1);
        if (gap > size * 1.8) {
          text += " | ";
          cells++;
        } else if (gap > size * 0.15 && !text.endsWith(" ") && !it.str.startsWith(" ")) {
          text += " ";
        }
      }
      text += it.str;
    }
    return { text: text.replace(/\s+/g, " ").trim(), page, table: cells >= 3 };
  }).filter((l) => l.text.length > 0);
}

/** Drops lines (ignoring digits) that repeat on most pages, like running headers and "Page 3 of 40". */
export function removeRepeatedHeadersFooters(pages: Line[][]): Line[][] {
  if (pages.length < 4) return pages;
  // Exact repeats are headers/footers. Digit-insensitive matching ("Page 3 of 40") is only
  // applied to short lines: long lines that differ only by numbers are real content.
  const key = (l: Line) => {
    const t = l.text.toLowerCase();
    const short = t.split(/\s+/).length <= 5;
    return short ? t.replace(/\d+/g, "#") : t;
  };
  const counts = new Map<string, number>();
  for (const page of pages) {
    const edges = new Set([...page.slice(0, 3), ...page.slice(-3)].map(key));
    for (const k of edges) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const threshold = Math.ceil(pages.length * 0.6);
  return pages.map((page) =>
    page.filter((l, i) => {
      const atEdge = i < 3 || i >= page.length - 3;
      return !(atEdge && (counts.get(key(l)) ?? 0) >= threshold && l.text.length < 120);
    }),
  );
}

// ---------------------------------------------------------------- DOCX / text

async function parseDocx(data: Buffer): Promise<ParsedDocument> {
  let html: string;
  try {
    ({ value: html } = await mammoth.convertToHtml({ buffer: data }));
  } catch {
    throw new UnsupportedDocumentError("This file could not be read as a Word document.");
  }
  return { lines: htmlToLines(html), pageCount: null };
}

const decodeEntities = (s: string) =>
  s.replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

export function htmlToLines(html: string): Line[] {
  const lines: Line[] = [];
  // Tables first: each row becomes "cell | cell | cell".
  const withTables = html.replace(/<table[\s\S]*?<\/table>/g, (table) => {
    const rows = table.match(/<tr[\s\S]*?<\/tr>/g) ?? [];
    return rows
      .map((r) => {
        const cells = (r.match(/<t[dh][\s\S]*?<\/t[dh]>/g) ?? []).map((c) => decodeEntities(c.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim());
        return `<p>\u0001${cells.join(" | ")}</p>`;
      })
      .join("");
  });
  const blocks = withTables.split(/<\/(?:p|h[1-6]|li)>|<br\s*\/?>/);
  for (const b of blocks) {
    const raw = decodeEntities(b.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    if (!raw) continue;
    const table = raw.startsWith("\u0001");
    lines.push({ text: raw.replace(/^\u0001/, ""), page: null, table });
  }
  return lines;
}

export function textLines(text: string): Line[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((t) => t.replace(/\s+$/g, ""))
    .filter((t) => t.trim())
    .map((t) => ({ text: t.trim(), page: null, table: /\|.*\|/.test(t) }));
}

export function parseCsv(text: string): Line[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows
    .filter((r) => r.some((c) => c.trim()))
    .map((r) => ({ text: r.map((c) => c.trim()).join(" | "), page: null, table: true }));
}
