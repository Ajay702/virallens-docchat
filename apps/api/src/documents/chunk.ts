import type { Line } from "./parse.js";

export interface Chunk {
  index: number;
  content: string;
  pageStart: number | null;
  pageEnd: number | null;
  /** Page of each line of `content` (null for formats without pages). */
  linePages: (number | null)[];
}

export interface ChunkOptions {
  /** Target size in characters (~4 chars per token). */
  maxChars?: number;
  /** Characters of trailing context carried into the next chunk. */
  overlapChars?: number;
}

/**
 * Packs whole lines into chunks. Lines are never split (a table row stays intact
 * unless it alone exceeds the limit). When a chunk starts in the middle of a table,
 * the table's header row is repeated so the numbers keep their column names.
 */
export function chunkLines(lines: Line[], opts: ChunkOptions = {}): Chunk[] {
  const maxChars = opts.maxChars ?? 1400;
  const overlapChars = opts.overlapChars ?? 200;
  const chunks: Chunk[] = [];

  let buf: Line[] = [];
  let size = 0;
  let tableHeader: string | null = null; // header of the table we're currently inside
  let fresh = 0; // lines added since the last flush (excludes carried overlap)

  const flush = () => {
    if (!buf.length) return;
    const pages = buf.map((l) => l.page).filter((p): p is number => p !== null);
    chunks.push({
      index: chunks.length,
      content: buf.map((l) => l.text).join("\n"),
      pageStart: pages.length ? Math.min(...pages) : null,
      pageEnd: pages.length ? Math.max(...pages) : null,
      linePages: buf.map((l) => l.page),
    });
    // Carry the tail lines forward as overlap.
    const carry: Line[] = [];
    let carried = 0;
    for (let i = buf.length - 1; i >= 0 && carried + buf[i].text.length <= overlapChars; i--) {
      carry.unshift(buf[i]);
      carried += buf[i].text.length + 1;
    }
    buf = carry;
    size = carried;
    fresh = 0;
  };

  for (const raw of lines) {
    // Hard-split pathological lines (e.g. a text file with no newlines).
    for (const line of splitLong(raw, maxChars)) {
      if (line.table) {
        if (tableHeader === null) tableHeader = line.text;
      } else {
        tableHeader = null;
      }

      if (size + line.text.length + 1 > maxChars && buf.length) {
        flush();
        if (line.table && tableHeader && tableHeader !== line.text && !buf.some((l) => l.text.endsWith(tableHeader!))) {
          const header: Line = { text: `(table continued) ${tableHeader}`, page: line.page, table: true };
          buf.unshift(header);
          size += header.text.length + 1;
        }
      }
      buf.push(line);
      size += line.text.length + 1;
      fresh++;
    }
  }
  // Don't emit a final chunk that is only overlap we already emitted.
  if (fresh > 0) flush();
  return chunks;
}

function splitLong(line: Line, maxChars: number): Line[] {
  if (line.text.length <= maxChars) return [line];
  const parts: Line[] = [];
  const sentences = line.text.match(/[^.!?]+[.!?]*\s*/g) ?? [line.text];
  let cur = "";
  for (const s of sentences) {
    if (cur.length + s.length > maxChars && cur) {
      parts.push({ ...line, text: cur.trim() });
      cur = "";
    }
    if (s.length > maxChars) {
      for (let i = 0; i < s.length; i += maxChars) parts.push({ ...line, text: s.slice(i, i + maxChars).trim() });
    } else cur += s;
  }
  if (cur.trim()) parts.push({ ...line, text: cur.trim() });
  return parts;
}
