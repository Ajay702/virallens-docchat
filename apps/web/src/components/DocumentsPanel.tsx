"use client";

import { useRef, useState } from "react";
import { api, ApiError, type DocumentItem } from "@/lib/api";
import { ConfirmDialog } from "./ConfirmDialog";

const ACCEPT = ".pdf,.docx,.txt,.md,.csv";
const MAX_BYTES = 25 * 1024 * 1024;

interface Props {
  documents: DocumentItem[];
  scope: string[];
  onScopeChange: (ids: string[]) => void;
  onChanged: () => Promise<void> | void;
  onDeleted: () => Promise<void> | void;
  onAsk: (q: string) => void;
}

interface Duplicate {
  file: File;
  documentId: string;
  message: string;
}

function formatSize(bytes: number | null) {
  if (!bytes) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function DocumentsPanel({ documents, scope, onScopeChange, onChanged, onDeleted, onAsk }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const [versionTarget, setVersionTarget] = useState<DocumentItem | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const [duplicate, setDuplicate] = useState<Duplicate | null>(null);
  const [toDelete, setToDelete] = useState<DocumentItem | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  async function send(file: File, extra: Record<string, string> = {}): Promise<void> {
    if (file.size > MAX_BYTES) {
      setNotice({ kind: "error", text: `${file.name} is larger than 25 MB.` });
      return;
    }
    const form = new FormData();
    form.append("file", file);
    for (const [k, v] of Object.entries(extra)) form.append(k, v);
    setUploading(file.name);
    try {
      const res = await api.post<{ unchanged?: boolean }>("/documents", form);
      if (res.unchanged) setNotice({ kind: "info", text: `${file.name} is identical to the current version — nothing changed.` });
      await onChanged();
    } catch (err) {
      if (err instanceof ApiError && err.body.code === "duplicate_title") {
        setDuplicate({ file, documentId: String(err.body.documentId), message: err.message });
      } else {
        setNotice({ kind: "error", text: `${file.name}: ${err instanceof ApiError ? err.message : "upload failed"}` });
      }
    } finally {
      setUploading(null);
    }
  }

  async function uploadMany(files: FileList | File[]) {
    setNotice(null);
    for (const f of Array.from(files)) await send(f);
  }

  function toggleScope(id: string) {
    onScopeChange(scope.includes(id) ? scope.filter((x) => x !== id) : [...scope, id]);
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer.files.length) uploadMany(e.dataTransfer.files);
      }}
    >
      <div className="border-b border-stone-200 px-4 py-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">Documents</h2>
          <button
            onClick={() => input.current?.click()}
            disabled={!!uploading}
            className="rounded-md bg-stone-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-700 disabled:opacity-60"
          >
            {uploading ? "Uploading…" : "Upload"}
          </button>
        </div>
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files?.length) uploadMany(e.target.files);
            e.target.value = "";
          }}
        />
        <input
          ref={versionInput}
          type="file"
          accept={ACCEPT}
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f && versionTarget) send(f, { replaceDocumentId: versionTarget.id });
            setVersionTarget(null);
            e.target.value = "";
          }}
        />
        {uploading && <p className="mt-2 truncate text-xs text-stone-600">Uploading {uploading}…</p>}
        {notice && (
          <p className={`mt-2 rounded-md px-2 py-1.5 text-xs ${notice.kind === "error" ? "bg-red-50 text-red-700" : "bg-stone-100 text-stone-700"}`} role="status">
            {notice.text}
          </p>
        )}
      </div>

      <div className={`flex-1 overflow-y-auto p-3 ${dragging ? "bg-stone-100 outline-2 -outline-offset-8 outline-dashed outline-stone-400" : ""}`}>
        {documents.length === 0 ? (
          <button
            onClick={() => input.current?.click()}
            className="flex w-full flex-col items-center rounded-lg border-2 border-dashed border-stone-300 px-4 py-10 text-center hover:border-stone-500"
          >
            <span className="text-sm font-medium">Drop files here or click to upload</span>
            <span className="mt-1 text-xs text-stone-500">PDF, Word (.docx), TXT, Markdown, CSV · up to 25 MB</span>
          </button>
        ) : (
          <>
            <p className="mb-2 px-1 text-xs text-stone-500">
              {scope.length ? "Searching only the ticked documents." : "Questions search all ready documents. Tick some to narrow the search."}
            </p>
            <ul className="space-y-2">
              {documents.map((d) => {
                const ready = d.status === "ready";
                const open = expanded === d.id;
                return (
                  <li key={d.id} className="rounded-lg border border-stone-200 bg-white">
                    <div className="flex items-start gap-2 p-3">
                      <input
                        type="checkbox"
                        className="mt-1 accent-stone-900"
                        disabled={!ready}
                        checked={scope.includes(d.id)}
                        onChange={() => toggleScope(d.id)}
                        aria-label={`Search only in ${d.title}`}
                      />
                      <button className="min-w-0 flex-1 text-left" onClick={() => setExpanded(open ? null : d.id)} aria-expanded={open}>
                        <span className="block break-words text-sm font-medium leading-snug">{d.title}</span>
                        <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-stone-500">
                          <StatusBadge status={d.status} />
                          {d.version && <span>v{d.version}</span>}
                          {d.page_count ? <span>{d.page_count} pages</span> : null}
                          <span>{formatSize(d.size_bytes)}</span>
                        </span>
                      </button>
                    </div>
                    {d.status === "failed" && d.error && <p className="mx-3 mb-3 rounded bg-red-50 px-2 py-1.5 text-xs text-red-700">{d.error}</p>}
                    {open && (
                      <div className="border-t border-stone-100 px-3 py-3 text-xs">
                        {d.summary ? (
                          <>
                            <p className="font-medium text-stone-500">What&apos;s in it</p>
                            <p className="mt-1 leading-relaxed text-stone-700">{d.summary}</p>
                          </>
                        ) : ready ? (
                          <p className="text-stone-500">No summary available.</p>
                        ) : null}
                        {ready && d.suggested_questions?.length > 0 && (
                          <div className="mt-3 space-y-1">
                            <p className="font-medium text-stone-500">Try asking</p>
                            {d.suggested_questions.map((q) => (
                              <button
                                key={q}
                                onClick={() => {
                                  onScopeChange([]);
                                  onAsk(q);
                                }}
                                className="block w-full rounded border border-stone-200 px-2 py-1.5 text-left text-stone-700 hover:border-stone-400"
                              >
                                {q}
                              </button>
                            ))}
                          </div>
                        )}
                        <div className="mt-3 flex gap-3">
                          <button
                            onClick={() => {
                              setVersionTarget(d);
                              versionInput.current?.click();
                            }}
                            className="font-medium text-stone-700 hover:underline"
                          >
                            Upload new version
                          </button>
                          <button onClick={() => setToDelete(d)} className="font-medium text-red-600 hover:underline">
                            Delete
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>

      <ConfirmDialog
        open={!!duplicate}
        title="A document with this name exists"
        body={
          <>
            <p>{duplicate?.message}</p>
            <p className="mt-2">Uploading it as a new version replaces the old content: answers will only come from the new file.</p>
          </>
        }
        confirmLabel="Replace with new version"
        secondary={{
          label: "Keep both",
          onClick: async () => {
            const d = duplicate!;
            setDuplicate(null);
            await send(d.file, { keepBoth: "true" });
          },
        }}
        onCancel={() => setDuplicate(null)}
        onConfirm={async () => {
          const d = duplicate!;
          setDuplicate(null);
          await send(d.file, { replaceDocumentId: d.documentId });
        }}
      />

      <ConfirmDialog
        open={!!toDelete}
        title={`Delete “${toDelete?.title}”?`}
        body="This permanently removes the file, all text extracted from it, every earlier version, and any chat answers that were based on it. This can't be undone."
        confirmLabel="Delete"
        danger
        onCancel={() => setToDelete(null)}
        onConfirm={async () => {
          const d = toDelete!;
          try {
            await api.del(`/documents/${d.id}`);
            setToDelete(null);
            setExpanded(null);
            await onDeleted();
          } catch (err) {
            setToDelete(null);
            setNotice({ kind: "error", text: err instanceof ApiError ? err.message : "Delete failed" });
          }
        }}
      />
    </div>
  );
}

function StatusBadge({ status }: { status: DocumentItem["status"] }) {
  const map: Record<string, [string, string]> = {
    queued: ["Queued", "bg-stone-100 text-stone-700"],
    processing: ["Processing…", "bg-blue-50 text-blue-700"],
    ready: ["Ready", "bg-emerald-50 text-emerald-700"],
    failed: ["Failed", "bg-red-50 text-red-700"],
  };
  const [label, cls] = map[status ?? "queued"] ?? map.queued;
  return <span className={`rounded px-1.5 py-0.5 font-medium ${cls}`}>{label}</span>;
}
