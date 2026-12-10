import { describe, expect, it } from "vitest";
import { buildAnswer, quoteAppearsIn, quotePages } from "../src/chat/verify.js";
import { toOrQuery } from "../src/chat/retrieve.js";
import { chunkLines } from "../src/documents/chunk.js";
import { htmlToLines, itemsToLines, parseCsv, parseDocument, removeRepeatedHeadersFooters, type Line } from "../src/documents/parse.js";
import { makePdf } from "./helpers.js";

const item = (x: number, y: number, str: string) => ({ x, y, str, width: str.length * 5, height: 10 });

describe("PDF line reconstruction", () => {
  it("joins items on one baseline and turns wide gaps into column separators", () => {
    const lines = itemsToLines(
      [item(300, 700, "Fee"), item(50, 700, "Plan"), item(450, 700, "Users"), item(50, 685, "Basic"), item(300, 685, "$10"), item(450, 685, "5")],
      1,
    );
    expect(lines.map((l) => l.text)).toEqual(["Plan | Fee | Users", "Basic | $10 | 5"]);
    expect(lines.every((l) => l.table && l.page === 1)).toBe(true);
  });

  it("keeps ordinary prose as one line without separators", () => {
    const lines = itemsToLines([item(50, 700, "The notice"), item(102, 700, "period is 30 days.")], 3);
    expect(lines).toEqual([{ text: "The notice period is 30 days.", page: 3, table: false }]);
  });

  it("removes running headers and page numbers repeated on most pages", () => {
    const pages: Line[][] = [1, 2, 3, 4, 5].map((p) => [
      { text: "ACME Corp — Confidential", page: p, table: false },
      { text: `Body text unique to page ${p} with more words`, page: p, table: false },
      { text: `Page ${p} of 5`, page: p, table: false },
    ]);
    const cleaned = removeRepeatedHeadersFooters(pages).flat();
    expect(cleaned.map((l) => l.text)).toEqual([1, 2, 3, 4, 5].map((p) => `Body text unique to page ${p} with more words`));
  });

  it("parses a real PDF with pages and table rows", async () => {
    const pdf = makePdf([
      [[50, 700, "Annual report 2024. Revenue grew strongly this year."]],
      [
        [50, 700, "Region"], [250, 700, "Revenue"], [400, 700, "Growth"],
        [50, 685, "North"], [250, 685, "1,200"], [400, 685, "12%"],
      ],
    ]);
    const doc = await parseDocument("pdf", pdf);
    expect(doc.pageCount).toBe(2);
    expect(doc.lines).toContainEqual({ text: "North | 1,200 | 12%", page: 2, table: true });
  });

  it("rejects a PDF with no text layer (scanned)", async () => {
    await expect(parseDocument("pdf", makePdf([[], []]))).rejects.toThrow(/scanned/);
  });
});

describe("DOCX/CSV text", () => {
  it("turns HTML tables into pipe-separated rows", () => {
    const lines = htmlToLines("<h1>Prices</h1><table><tr><th>Item</th><th>Cost</th></tr><tr><td>Widget &amp; Co</td><td>5</td></tr></table><p>End.</p>");
    expect(lines.map((l) => l.text)).toEqual(["Prices", "Item | Cost", "Widget & Co | 5", "End."]);
    expect(lines[1].table).toBe(true);
  });

  it("parses quoted CSV", () => {
    expect(parseCsv('name,notes\n"Smith, J","said ""hi"""\n').map((l) => l.text)).toEqual(["name | notes", 'Smith, J | said "hi"']);
  });
});

describe("chunking", () => {
  it("tracks page ranges and never splits lines", () => {
    const lines: Line[] = Array.from({ length: 40 }, (_, i) => ({ text: `Sentence number ${i} on this page has some words.`, page: Math.floor(i / 10) + 1, table: false }));
    const chunks = chunkLines(lines, { maxChars: 300, overlapChars: 60 });
    expect(chunks.length).toBeGreaterThan(4);
    for (const c of chunks) {
      for (const l of c.content.split("\n")) expect(l).toMatch(/^Sentence number \d+ on this page has some words\.$/);
      expect(c.pageStart).toBeLessThanOrEqual(c.pageEnd!);
    }
    expect(chunks[0].pageStart).toBe(1);
    expect(chunks.at(-1)!.pageEnd).toBe(4);
    // Every line is covered.
    const all = chunks.map((c) => c.content).join("\n");
    for (const l of lines) expect(all).toContain(l.text);
  });

  it("repeats the table header when a table continues into a new chunk", () => {
    const rows: Line[] = [{ text: "Region | Revenue | Growth", page: 1, table: true }];
    for (let i = 0; i < 30; i++) rows.push({ text: `Region ${i} | ${1000 + i} | ${i}%`, page: 1, table: true });
    const chunks = chunkLines(rows, { maxChars: 200, overlapChars: 0 });
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks.slice(1)) expect(c.content.split("\n")[0]).toBe("(table continued) Region | Revenue | Growth");
  });
});

describe("citation verification", () => {
  const source = "Termination.  Either party may terminate this Agreement with 30 days’ written notice.\nFee | Amount\nSetup | $1,500";

  it("accepts exact quotes despite whitespace, case and typographic quotes", () => {
    expect(quoteAppearsIn("either party may terminate this agreement with 30 days' written notice", source)).toBe(true);
    expect(quoteAppearsIn("Setup |  $1,500", source)).toBe(true);
    expect(quoteAppearsIn("Either party may terminate ... 30 days’ written notice.", source)).toBe(true);
  });

  it("rejects paraphrases, invented text and trivially short quotes", () => {
    expect(quoteAppearsIn("Either party can end the agreement with a month's notice", source)).toBe(false);
    expect(quoteAppearsIn("Setup | $2,500", source)).toBe(false);
    expect(quoteAppearsIn("Fee", source)).toBe(false);
  });

  it("locates the exact page of a quote inside a chunk that spans pages", () => {
    const content = "Intro on page one.\nThe fee is 100 euros.\nTerm is two years.\nNotice is 30 days.";
    const pages = [1, 1, 2, 3];
    expect(quotePages("Term is two years", content, pages)).toEqual({ pageStart: 2, pageEnd: 2 });
    expect(quotePages("two years. Notice is 30", content, pages)).toEqual({ pageStart: 2, pageEnd: 3 });
    expect(quotePages("The fee ... two years", content, pages)).toEqual({ pageStart: 1, pageEnd: 2 });
    expect(quotePages("not there", content, pages)).toBeNull();
  });

  it("drops statements whose citations all fail, numbers markers, keeps fact-free notes", () => {
    const real = new Set(["S3|the fee is $1,500", "S1|term is 2 years"]);
    const verify = (s: string, q: string) => real.has(`${s}|${q}`);
    const out = buildAnswer(
      [
        { text: "The fee is $1,500.", citations: [{ source: "S3", quote: "the fee is $1,500" }] },
        { text: "It is refundable within 14 days.", citations: [{ source: "S2", quote: "refundable within 14 days" }] },
        { text: "- The term is 2 years", citations: [{ source: "S1", quote: "term is 2 years" }, { source: "S3", quote: "the fee is $1,500" }] },
        { text: "The documents don't say who pays VAT.", citations: [] },
        { text: "Late fees are 5%.", citations: [] },
      ],
      verify,
    );
    expect(out.text).toBe("The fee is $1,500 [1].\n- The term is 2 years [2][1]\nThe documents don't say who pays VAT.");
    expect(out.citations).toEqual([{ source: "S3", quote: "the fee is $1,500" }, { source: "S1", quote: "term is 2 years" }]);
  });

  it("returns no answer when nothing verifies", () => {
    const out = buildAnswer([{ text: "Made up.", citations: [{ source: "S1", quote: "made up words here" }] }], () => false);
    expect(out).toEqual({ text: "", citations: [] });
  });
});

describe("keyword query", () => {
  it("builds an OR query without stopwords or tsquery syntax", () => {
    expect(toOrQuery("What is the notice-period & (fee)?")).toBe("notice | period | fee");
    expect(toOrQuery("what is the")).toBeNull();
  });
});
