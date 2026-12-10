"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { pageLabel, type Citation, type DocumentItem, type Message } from "@/lib/api";

interface Props {
  messages: Message[];
  pending: string | null;
  error: string | null;
  documents: DocumentItem[];
  readyCount: number;
  scope: string[];
  onClearScope: () => void;
  onAsk: (q: string) => void;
  onCitation: (c: Citation) => void;
}

export function Chat({ messages, pending, error, documents, readyCount, scope, onClearScope, onAsk, onCitation }: Props) {
  const [input, setInput] = useState("");
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, pending]);

  function submit(e?: React.FormEvent) {
    e?.preventDefault();
    const q = input.trim();
    if (!q || pending || !readyCount) return;
    setInput("");
    onAsk(q);
  }

  const suggestions = documents
    .filter((d) => d.status === "ready")
    .flatMap((d) => (d.suggested_questions ?? []).slice(0, 2))
    .slice(0, 4);
  const scopedTitles = documents.filter((d) => scope.includes(d.id)).map((d) => d.title);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-4 py-8">
          {messages.length === 0 && !pending && (
            <EmptyState hasDocuments={documents.length > 0} readyCount={readyCount} suggestions={suggestions} onAsk={onAsk} />
          )}
          <div className="space-y-6">
            {messages.map((m) =>
              m.role === "user" ? <UserBubble key={m.id} text={m.content} /> : <Answer key={m.id} message={m} onCitation={onCitation} />,
            )}
            {pending && (
              <>
                <UserBubble text={pending} />
                <div className="flex items-center gap-2 text-sm text-stone-500" role="status">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-stone-400" />
                  Searching your documents and checking sources…
                </div>
              </>
            )}
            {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          </div>
          <div ref={bottom} />
        </div>
      </div>

      <form onSubmit={submit} className="border-t border-stone-200 bg-white px-4 py-3">
        <div className="mx-auto max-w-3xl">
          {scope.length > 0 && (
            <div className="mb-2 flex items-center gap-2 text-xs text-stone-600">
              <span className="truncate">Searching only: {scopedTitles.join(", ")}</span>
              <button type="button" onClick={onClearScope} className="shrink-0 underline">Search all</button>
            </div>
          )}
          <div className="flex items-end gap-2">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
              rows={1}
              maxLength={2000}
              placeholder={readyCount ? "Ask a question about your documents…" : "Upload a document to start asking questions"}
              disabled={!readyCount}
              className="max-h-40 min-h-[42px] flex-1 resize-none rounded-lg border border-stone-300 px-3 py-2.5 text-sm outline-none field-sizing-content focus:border-stone-900 disabled:bg-stone-50"
              aria-label="Your question"
            />
            <button
              disabled={!input.trim() || !!pending || !readyCount}
              className="rounded-lg bg-stone-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-stone-700 disabled:opacity-40"
            >
              Ask
            </button>
          </div>
          <p className="mt-2 text-xs text-stone-500">
            Answers come only from your documents. Every claim links to the passage it came from — check it before you rely on it.
          </p>
        </div>
      </form>
    </div>
  );
}

function EmptyState({ hasDocuments, readyCount, suggestions, onAsk }: { hasDocuments: boolean; readyCount: number; suggestions: string[]; onAsk: (q: string) => void }) {
  return (
    <div className="mb-8 text-center">
      <h2 className="text-xl font-semibold tracking-tight">Ask your documents</h2>
      {!hasDocuments ? (
        <p className="mt-2 text-sm text-stone-600">Upload a PDF, Word, text or CSV file in the Documents panel to get started.</p>
      ) : !readyCount ? (
        <p className="mt-2 text-sm text-stone-600">Your documents are being processed. You can ask questions as soon as one is ready.</p>
      ) : (
        <p className="mt-2 text-sm text-stone-600">Ask in plain language. If the answer isn&apos;t in your documents, you&apos;ll be told so.</p>
      )}
      {suggestions.length > 0 && (
        <div className="mt-6 grid gap-2 sm:grid-cols-2">
          {suggestions.map((q) => (
            <button key={q} onClick={() => onAsk(q)} className="rounded-lg border border-stone-200 bg-white px-3 py-2 text-left text-sm hover:border-stone-400">
              {q}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-stone-900 px-4 py-2.5 text-sm text-white">{text}</div>
    </div>
  );
}

function Answer({ message, onCitation }: { message: Message; onCitation: (c: Citation) => void }) {
  if (message.status === "redacted") {
    return <p className="text-sm italic text-stone-500">{message.content}</p>;
  }
  if (message.status === "not_found") {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <span className="font-medium">Not found in your documents. </span>
        {message.content.replace(/^I couldn't find an answer to that in your documents\.\s*/, "")}
      </div>
    );
  }
  const byMarker = new Map(message.citations.map((c) => [c.marker, c]));
  return (
    <div className="text-sm leading-relaxed">
      <RichText text={message.content} citations={byMarker} onCitation={onCitation} />
      {message.citations.length > 0 && (
        <div className="mt-3 space-y-1.5">
          <p className="text-xs font-medium uppercase tracking-wide text-stone-500">Sources</p>
          {message.citations.map((c) => (
            <button
              key={c.marker}
              onClick={() => onCitation(c)}
              className="flex w-full items-start gap-2 rounded-md border border-stone-200 bg-white px-3 py-2 text-left hover:border-stone-400"
            >
              <span className="mt-0.5 flex h-5 min-w-5 items-center justify-center rounded bg-stone-900 px-1 text-[11px] font-semibold text-white">{c.marker}</span>
              <span className="min-w-0">
                <span className="block truncate text-xs font-medium text-stone-800">
                  {c.title} · v{c.version}
                  {pageLabel(c.pageStart, c.pageEnd) && ` · ${pageLabel(c.pageStart, c.pageEnd)}`}
                  {!c.isCurrentVersion && <span className="ml-1 text-amber-700">(replaced by a newer version)</span>}
                </span>
                <span className="line-clamp-2 text-xs text-stone-600">“{c.quote}”</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Minimal formatting: paragraphs, bullet lists, **bold**, and [n] citation chips. */
function RichText({ text, citations, onCitation }: { text: string; citations: Map<number, Citation>; onCitation: (c: Citation) => void }) {
  const blocks: Array<{ type: "p" | "ul"; lines: string[] }> = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const bullet = /^([-*•]|\d+[.)])\s+/.test(line);
    const last = blocks[blocks.length - 1];
    if (bullet) {
      const item = line.replace(/^([-*•]|\d+[.)])\s+/, "");
      if (last?.type === "ul") last.lines.push(item);
      else blocks.push({ type: "ul", lines: [item] });
    } else blocks.push({ type: "p", lines: [line] });
  }

  const inline = (s: string) =>
    s.split(/(\[\d+\]|\*\*[^*]+\*\*)/g).map((part, i) => {
      const m = part.match(/^\[(\d+)\]$/);
      if (m) {
        const c = citations.get(Number(m[1]));
        if (!c) return null;
        return (
          <button
            key={i}
            onClick={() => onCitation(c)}
            className="mx-0.5 inline-flex h-4 min-w-4 -translate-y-0.5 items-center justify-center rounded bg-stone-200 px-1 align-middle text-[10px] font-semibold text-stone-800 hover:bg-stone-900 hover:text-white"
            title={`${c.title}${pageLabel(c.pageStart, c.pageEnd) ? `, ${pageLabel(c.pageStart, c.pageEnd)}` : ""}`}
            aria-label={`Source ${c.marker}: ${c.title}`}
          >
            {c.marker}
          </button>
        );
      }
      if (part.startsWith("**") && part.endsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
      return <Fragment key={i}>{part}</Fragment>;
    });

  return (
    <div className="space-y-2">
      {blocks.map((b, i) =>
        b.type === "ul" ? (
          <ul key={i} className="list-disc space-y-1 pl-5">
            {b.lines.map((l, j) => <li key={j}>{inline(l)}</li>)}
          </ul>
        ) : (
          <p key={i}>{inline(b.lines[0])}</p>
        ),
      )}
    </div>
  );
}
