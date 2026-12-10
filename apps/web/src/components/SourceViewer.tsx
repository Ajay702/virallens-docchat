"use client";

import { useEffect, useRef } from "react";
import { pageLabel, type Citation } from "@/lib/api";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Builds a forgiving regex for the quote: any whitespace, straight/curly quotes, "..." elisions. */
function quotePattern(quote: string): RegExp | null {
  const parts = quote
    .trim()
    .replace(/^["“']|["”']$/g, "")
    .split(/\s*(?:\.\.\.|…)\s*/)
    .map((p) => p.trim().replace(/[.,;:!?]+$/, ""))
    .filter((p) => p.length > 2);
  if (!parts.length) return null;
  const toRe = (p: string) =>
    p
      .split(/\s+/)
      .map((w) => escape(w).replace(/['’‘]/g, "['’‘]").replace(/["“”]/g, '["“”]').replace(/\\\|/g, "\\s*\\|\\s*"))
      .join("\\s+");
  try {
    return new RegExp(parts.map(toRe).join("|"), "gi");
  } catch {
    return null;
  }
}

function highlight(context: string, quote: string) {
  const re = quotePattern(quote);
  if (!re) return context;
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const m of context.matchAll(re)) {
    if (m.index === undefined || !m[0]) continue;
    out.push(context.slice(last, m.index), <mark key={m.index}>{m[0]}</mark>);
    last = m.index + m[0].length;
  }
  out.push(context.slice(last));
  return out;
}

export function SourceViewer({ citation, onClose }: { citation: Citation; onClose: () => void }) {
  const pages = pageLabel(citation.pageStart, citation.pageEnd);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector("mark")?.scrollIntoView({ block: "center" });
  }, [citation]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between border-b border-stone-200 px-4 py-3">
        <h2 className="text-sm font-semibold">Source {citation.marker}</h2>
        <button onClick={onClose} className="text-sm text-stone-600 hover:text-stone-900">
          ← Documents
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-4">
        <p className="break-words text-sm font-medium">{citation.title}</p>
        <p className="mt-0.5 text-xs text-stone-500">
          Version {citation.version}
          {pages && ` · ${pages}`}
        </p>
        {!citation.isCurrentVersion && (
          <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
            This answer was based on an earlier version of the document. A newer version has been uploaded since — ask again to get an
            answer from the current version.
          </p>
        )}
        <p className="mt-4 text-xs font-medium uppercase tracking-wide text-stone-500">Quoted passage, in context</p>
        <div ref={box} className="mt-2 whitespace-pre-wrap rounded-md border border-stone-200 bg-stone-50 p-3 font-mono text-[12.5px] leading-relaxed text-stone-800">
          {highlight(citation.context, citation.quote)}
        </div>
        <p className="mt-3 text-xs text-stone-500">
          The highlighted text was checked word-for-word against your document before the answer was shown.
        </p>
      </div>
    </div>
  );
}
