export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: "same-origin", headers: {} };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
  }
  let res: Response;
  try {
    res = await fetch(`/api${path}`, init);
  } catch {
    throw new ApiError(0, "Can't reach the server. Check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`, data);
  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body),
  del: <T>(path: string) => request<T>("DELETE", path),
};

export interface User {
  id: string;
  email: string;
}

export interface DocumentItem {
  id: string;
  title: string;
  updated_at: string;
  version_id: string | null;
  version: number | null;
  filename: string | null;
  size_bytes: number | null;
  status: "queued" | "processing" | "ready" | "failed" | "superseded" | null;
  error: string | null;
  page_count: number | null;
  chunk_count: number | null;
  summary: string | null;
  suggested_questions: string[];
}

export interface Citation {
  marker: number;
  documentId: string;
  versionId: string;
  version: number;
  title: string;
  pageStart: number | null;
  pageEnd: number | null;
  quote: string;
  context: string;
  isCurrentVersion: boolean;
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: "answered" | "not_found" | "redacted";
  created_at: string;
  citations: Citation[];
}

export interface Conversation {
  id: string;
  title: string;
  updated_at: string;
}

export function pageLabel(start: number | null, end: number | null): string | null {
  if (!start) return null;
  return end && end !== start ? `pp. ${start}–${end}` : `p. ${start}`;
}
