import { config } from "../config.js";
import { FakeAi } from "./fake.js";
import { OpenAiProvider } from "./openai.js";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** JSON-schema constrained completion. The provider guarantees the output parses as JSON. */
export interface JsonRequest {
  name: string;
  schema: Record<string, unknown>;
  messages: ChatMessage[];
  maxTokens?: number;
}

export interface AiProvider {
  embed(texts: string[]): Promise<number[][]>;
  completeJson<T>(req: JsonRequest): Promise<T>;
}

let instance: AiProvider | null = null;

export function ai(): AiProvider {
  if (!instance) {
    instance = config.aiProvider === "fake" ? new FakeAi() : new OpenAiProvider();
  }
  return instance;
}

/** Tests swap in a scripted provider. */
export function setAi(provider: AiProvider): void {
  instance = provider;
}
