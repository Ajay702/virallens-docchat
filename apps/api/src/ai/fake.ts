import { createHash } from "node:crypto";
import { config } from "../config.js";
import type { AiProvider, JsonRequest } from "./provider.js";

/**
 * Deterministic provider for tests and offline development.
 * Embeddings are bag-of-words hashed into the vector space, so texts that share
 * words get high cosine similarity — enough to exercise retrieval for real.
 */
export class FakeAi implements AiProvider {
  /** Optional hook for tests to script JSON completions. */
  onJson: ((req: JsonRequest) => unknown) | null = null;

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((t) => fakeEmbedding(t));
  }

  async completeJson<T>(req: JsonRequest): Promise<T> {
    if (this.onJson) return this.onJson(req) as T;
    if (req.name === "document_overview") {
      return { summary: "A test document.", suggested_questions: ["What is this document about?"] } as T;
    }
    if (req.name === "standalone_question") {
      const last = [...req.messages].reverse().find((m) => m.role === "user");
      const q = last?.content.match(/Follow-up question:\s*([\s\S]*)$/)?.[1]?.trim() ?? last?.content ?? "";
      return { question: q } as T;
    }
    // grounded_answer: quote the first sentence of source S1, if any.
    const user = req.messages.find((m) => m.role === "user")?.content ?? "";
    const m = user.match(/<source id="S1"[^>]*>\n([\s\S]*?)\n<\/source>/);
    if (!m) return { answerable: false, answer: "", citations: [] } as T;
    const quote = m[1].split(/(?<=[.!?])\s/)[0].slice(0, 200);
    return { answerable: true, answer: `According to the document, ${quote} [S1]`, citations: [{ source: "S1", quote }] } as T;
  }
}

export function fakeEmbedding(text: string): number[] {
  const v = new Array<number>(config.embeddingDims).fill(0);
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  for (const w of words) {
    const h = createHash("md5").update(w).digest();
    v[h.readUInt32BE(0) % v.length] += 1;
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}
