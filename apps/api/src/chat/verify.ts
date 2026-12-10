/**
 * Citation verification. The model is asked to copy an exact supporting quote for every
 * source it cites; we check that quote really appears in that source's text. A model can
 * invent a citation, but it cannot make an invented quote appear in our database.
 */

export function normalize(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’‚‛`´]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/\s*\|\s*/g, " | ")
    .replace(/[\s ]+/g, " ")
    .trim();
}

const MIN_QUOTE_CHARS = 8;

/** True if `quote` (allowing "..." elisions) appears verbatim, in order, in `source`. */
export function quoteAppearsIn(quote: string, source: string): boolean {
  const src = normalize(source);
  const parts = normalize(quote)
    .replace(/^["']|["']$/g, "")
    .split(/\s*(?:\.\.\.|…)\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length || parts.join("").length < MIN_QUOTE_CHARS) return false;
  let from = 0;
  for (const part of parts) {
    // Ignore trailing punctuation differences ("...the fee." vs "...the fee;")
    const needle = part.replace(/[.,;:!?]+$/, "");
    if (!needle) continue;
    const at = src.indexOf(needle, from);
    if (at < 0) return false;
    from = at + needle.length;
  }
  return true;
}

/**
 * Finds the pages the quote sits on, given the page of each line of the source.
 * Returns null when it can't tell (caller falls back to the chunk's page range).
 */
export function quotePages(quote: string, source: string, linePages: (number | null)[] | null): { pageStart: number; pageEnd: number } | null {
  if (!linePages?.length) return null;
  const lines = source.split("\n");
  if (lines.length !== linePages.length) return null;
  const parts = normalize(quote)
    .split(/\s*(?:\.\.\.|…)\s*/)
    .map((p) => p.replace(/^["']/, "").replace(/[.,;:!?"']+$/, "").trim())
    .filter(Boolean);
  if (!parts.length) return null;
  const first = parts[0];
  const last = parts[parts.length - 1];
  const joined = (from: number, to: number) => normalize(lines.slice(from, to).join("\n"));
  // Latest line from which the remaining text still contains the start of the quote.
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (joined(i, lines.length).includes(first)) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  // Earliest line by which the text from `start` contains the end of the quote.
  let end = start;
  while (end < lines.length && !joined(start, end + 1).includes(last)) end++;
  if (end >= lines.length) end = start;
  const pages = linePages.slice(start, end + 1).filter((p): p is number => p !== null);
  if (!pages.length) return null;
  return { pageStart: Math.min(...pages), pageEnd: Math.max(...pages) };
}

export interface Statement {
  text: string;
  citations: { source: string; quote: string }[];
}

/**
 * Keeps statements that have at least one verified citation, plus citation-free statements
 * that carry no numbers (e.g. "The documents don't cover X"). A statement whose citations
 * all fail verification is dropped. Each distinct verified (source, quote) gets a marker [n].
 */
export function buildAnswer(
  statements: Statement[],
  verify: (source: string, quote: string) => boolean,
): { text: string; citations: { source: string; quote: string }[] } {
  const citations: { source: string; quote: string }[] = [];
  const parts: string[] = [];
  for (const st of statements) {
    const text = st.text.trim().replace(/\s*\[S?\d+\]/g, "");
    if (!text) continue;
    const ok = st.citations.filter((c) => c.quote.trim() && verify(c.source.trim(), c.quote.trim()));
    if (st.citations.length && !ok.length) continue;
    if (!st.citations.length && /\d/.test(text)) continue;
    const markers = ok.map((c) => {
      const key = { source: c.source.trim().toUpperCase().replace(/^(\d)/, "S$1"), quote: c.quote.trim() };
      let i = citations.findIndex((x) => x.source === key.source && x.quote === key.quote);
      if (i < 0) i = citations.push(key) - 1;
      return `[${i + 1}]`;
    });
    const unique = [...new Set(markers)].join("");
    const m = text.match(/^(.*?)([.!?:;]*)$/s)!;
    parts.push(unique ? `${m[1]} ${unique}${m[2]}` : text);
  }
  // Bullets go on their own line; sentences flow as a paragraph.
  const text = parts
    .map((p, i) => (/^[-*•]\s/.test(p) ? `${i ? "\n" : ""}${p}\n` : `${p} `))
    .join("")
    .replace(/ \n/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
  return { text: citations.length ? text : "", citations };
}
