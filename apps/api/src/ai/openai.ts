import OpenAI from "openai";
import { config } from "../config.js";
import type { AiProvider, JsonRequest } from "./provider.js";

const EMBED_BATCH = 96;

export class OpenAiProvider implements AiProvider {
  private client = new OpenAI({ apiKey: config.openaiApiKey, maxRetries: 3, timeout: 60_000 });

  async embed(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += EMBED_BATCH) {
      const batch = texts.slice(i, i + EMBED_BATCH).map((t) => t.slice(0, 24_000) || " ");
      const res = await this.client.embeddings.create({
        model: config.embeddingModel,
        input: batch,
        dimensions: config.embeddingDims,
      });
      // The API returns items with an index; don't rely on ordering.
      const sorted = [...res.data].sort((a, b) => a.index - b.index);
      out.push(...sorted.map((d) => d.embedding));
    }
    return out;
  }

  async completeJson<T>(req: JsonRequest): Promise<T> {
    const res = await this.client.chat.completions.create({
      model: config.chatModel,
      temperature: 0,
      max_completion_tokens: req.maxTokens ?? 1200,
      messages: req.messages,
      response_format: {
        type: "json_schema",
        json_schema: { name: req.name, schema: req.schema, strict: true },
      },
    });
    const choice = res.choices[0];
    if (choice?.message.refusal) throw new Error(`Model refused: ${choice.message.refusal}`);
    const text = choice?.message.content;
    if (!text) throw new Error("Empty model response");
    return JSON.parse(text) as T;
  }
}
