import path from "node:path";

function required(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (!v) {
    const hint = name === "OPENAI_API_KEY" ? " Copy .env.example to .env and add your OpenAI key." : "";
    console.error(`[api] Missing required environment variable ${name}.${hint}`);
    process.exit(1);
  }
  return v;
}

const aiProvider = (process.env.AI_PROVIDER ?? "openai") as "openai" | "fake";

export const config = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: required("DATABASE_URL", "postgres://docchat:docchat@localhost:5433/docchat"),
  jwtSecret: required("JWT_SECRET", process.env.NODE_ENV === "production" ? undefined : "dev-only-secret-change-me-in-production-0123456789"),
  uploadDir: path.resolve(process.env.UPLOAD_DIR ?? "./uploads"),
  maxUploadBytes: 25 * 1024 * 1024,
  aiProvider,
  openaiApiKey: aiProvider === "openai" ? required("OPENAI_API_KEY") : "",
  chatModel: process.env.OPENAI_CHAT_MODEL ?? "gpt-4.1-mini",
  embeddingModel: process.env.OPENAI_EMBEDDING_MODEL ?? "text-embedding-3-small",
  embeddingDims: 1536,
  isProd: process.env.NODE_ENV === "production",
  // Per-user caps over a rolling 24 hours, so a public deployment can't run up the OpenAI bill. 0 = no cap.
  dailyQuestionLimit: Number(process.env.DAILY_QUESTION_LIMIT ?? 0),
  dailyUploadLimit: Number(process.env.DAILY_UPLOAD_LIMIT ?? 0),
  // Retrieval tuning
  retrieval: {
    candidates: 24, // per retriever (vector, keyword)
    contextChunks: 8, // sent to the LLM
    // Below this cosine similarity, a vector hit alone is not trusted as evidence.
    minSimilarity: 0.3,
  },
} as const;

if (config.jwtSecret.length < 32) {
  throw new Error("JWT_SECRET must be at least 32 characters");
}
