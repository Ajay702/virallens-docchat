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

/**
 * Removes sentences whose citation markers all point at unverified sources, renumbers
 * the remaining markers [S3] -> [1] in order of first use, and reports the mapping.
 */
export function rewriteAnswer(answer: string, verified: Set<string>): { text: string; order: string[] } {
  const order: string[] = [];
  const marker = /\[(S\d+)\]/g;

  const keep = (sentence: string) => {
    const refs = [...sentence.matchAll(marker)].map((m) => m[1]);
    return refs.length === 0 || refs.some((r) => verified.has(r));
  };

  const lines = answer.split("\n").map((line) => {
    const sentences = line.match(/[^.!?]+(?:[.!?]+(?:\s*\[S\d+\])*|$)\s*/g) ?? [line];
    return sentences.filter(keep).join("").trimEnd();
  });

  const text = lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(marker, (_m, ref: string) => {
      if (!verified.has(ref)) return "";
      if (!order.includes(ref)) order.push(ref);
      return `[${order.indexOf(ref) + 1}]`;
    })
    .replace(/\s+([.,;:])/g, "$1")
    .replace(/(\[\d+\])(?:\s*\1)+/g, "$1")
    .trim();
  return { text, order };
}
