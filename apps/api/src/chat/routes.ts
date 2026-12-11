import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import type { ChatMessage } from "../ai/provider.js";
import { uid } from "../auth/auth.js";
import { config } from "../config.js";
import { pool, withTransaction } from "../db/pool.js";
import { HttpError, notFound } from "../lib/http.js";
import { answerQuestion } from "./answer.js";

export const chatRouter = Router();
const uuid = z.string().uuid();

const askLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: config.aiProvider === "fake" ? 10_000 : 20,
  keyGenerator: (req) => req.userId ?? "anon",
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "You're asking questions very quickly. Please wait a moment." },
});

async function ownConversation(id: string, userId: string) {
  const { rows } = await pool.query("SELECT id, title, created_at, updated_at FROM conversations WHERE id = $1 AND user_id = $2", [id, userId]);
  if (!rows[0]) throw notFound("Conversation not found");
  return rows[0];
}

chatRouter.get("/", async (req, res) => {
  const { rows } = await pool.query(
    "SELECT id, title, created_at, updated_at FROM conversations WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 100",
    [uid(req)],
  );
  res.json({ conversations: rows });
});

chatRouter.post("/", async (req, res) => {
  const { rows } = await pool.query(
    "INSERT INTO conversations(user_id) VALUES ($1) RETURNING id, title, created_at, updated_at",
    [uid(req)],
  );
  res.status(201).json({ conversation: rows[0] });
});

chatRouter.get("/:id", async (req, res) => {
  const userId = uid(req);
  const conversation = await ownConversation(uuid.parse(req.params.id), userId);
  const messages = await pool.query(
    `SELECT m.id, m.role, m.content, m.status, m.created_at,
            coalesce(json_agg(json_build_object(
              'marker', c.marker, 'documentId', c.document_id, 'versionId', c.version_id, 'version', c.version,
              'title', d.title, 'pageStart', c.page_start, 'pageEnd', c.page_end, 'quote', c.quote, 'context', c.context,
              'isCurrentVersion', d.current_version_id = c.version_id
            ) ORDER BY c.marker) FILTER (WHERE c.id IS NOT NULL), '[]') AS citations
       FROM messages m
       LEFT JOIN citations c ON c.message_id = m.id AND c.user_id = $2
       LEFT JOIN documents d ON d.id = c.document_id AND d.user_id = $2
      WHERE m.conversation_id = $1 AND m.user_id = $2
      GROUP BY m.id
      ORDER BY m.created_at, m.role DESC`,
    [conversation.id, userId],
  );
  res.json({ conversation, messages: messages.rows });
});

chatRouter.delete("/:id", async (req, res) => {
  const { rowCount } = await pool.query("DELETE FROM conversations WHERE id = $1 AND user_id = $2", [uuid.parse(req.params.id), uid(req)]);
  if (!rowCount) throw notFound("Conversation not found");
  res.json({ ok: true });
});

const askBody = z.object({
  content: z.string().trim().min(1, "Ask a question").max(2000),
  // Optionally restrict the search to some documents.
  documentIds: z.array(uuid).max(200).optional(),
});

chatRouter.post("/:id/messages", askLimiter, async (req, res) => {
  const userId = uid(req);
  const conversation = await ownConversation(uuid.parse(req.params.id), userId);
  const { content, documentIds } = askBody.parse(req.body);

  if (documentIds?.length) {
    const owned = await pool.query("SELECT count(*)::int AS n FROM documents WHERE user_id = $1 AND id = ANY($2::uuid[])", [userId, documentIds]);
    if (owned.rows[0].n !== new Set(documentIds).size) throw notFound("Document not found");
  }

  if (config.dailyQuestionLimit > 0) {
    const asked = await pool.query(
      "SELECT count(*)::int AS n FROM messages WHERE user_id = $1 AND role = 'user' AND created_at > now() - interval '24 hours'",
      [userId],
    );
    if (asked.rows[0].n >= config.dailyQuestionLimit) {
      throw new HttpError(429, `This demo allows ${config.dailyQuestionLimit} questions per account per day. Please try again tomorrow.`);
    }
  }

  const ready = await pool.query(
    `SELECT count(*)::int AS n FROM documents d JOIN document_versions v ON v.id = d.current_version_id
      WHERE d.user_id = $1 AND v.status = 'ready'`,
    [userId],
  );
  if (!ready.rows[0].n) throw new HttpError(400, "Upload a document and wait for it to finish processing before asking questions.");

  const prior = await pool.query<{ role: "user" | "assistant"; content: string; status: string }>(
    `SELECT role, content, status FROM messages WHERE conversation_id = $1 AND user_id = $2
      ORDER BY created_at DESC, role ASC LIMIT 8`,
    [conversation.id, userId],
  );
  // Redacted answers must not leak back into the prompt either.
  const history: ChatMessage[] = prior.rows
    .reverse()
    .filter((m) => m.status !== "redacted")
    .map((m) => ({ role: m.role, content: m.content }));

  const answer = await answerQuestion(userId, content, history, documentIds ?? null);

  const saved = await withTransaction(async (tx) => {
    const q = await tx.query(
      "INSERT INTO messages(conversation_id, user_id, role, content, status) VALUES ($1, $2, 'user', $3, 'answered') RETURNING id, role, content, status, created_at",
      [conversation.id, userId, content],
    );
    const a = await tx.query(
      "INSERT INTO messages(conversation_id, user_id, role, content, status, created_at) VALUES ($1, $2, 'assistant', $3, $4, clock_timestamp()) RETURNING id, role, content, status, created_at",
      [conversation.id, userId, answer.content, answer.status],
    );
    // A document deleted while we were answering must not get citations re-attached.
    const live = await tx.query<{ id: string }>(
      "SELECT id FROM documents WHERE user_id = $1 AND id = ANY($2::uuid[]) FOR SHARE",
      [userId, answer.citations.map((c) => c.documentId)],
    );
    const liveIds = new Set(live.rows.map((r) => r.id));
    if (answer.citations.some((c) => !liveIds.has(c.documentId))) {
      throw new HttpError(409, "A document was deleted while answering. Please ask again.");
    }
    for (const c of answer.citations) {
      await tx.query(
        `INSERT INTO citations(message_id, user_id, document_id, version_id, version, marker, page_start, page_end, quote, context)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [a.rows[0].id, userId, c.documentId, c.versionId, c.version, c.marker, c.pageStart, c.pageEnd, c.quote, c.context],
      );
    }
    await tx.query(
      `UPDATE conversations SET updated_at = now(),
              title = CASE WHEN title = 'New chat' THEN left($2, 80) ELSE title END
        WHERE id = $1`,
      [conversation.id, content],
    );
    return { question: q.rows[0], answer: a.rows[0] };
  });

  res.status(201).json({
    question: saved.question,
    answer: { ...saved.answer, citations: answer.citations.map((c) => ({ ...c, isCurrentVersion: true })) },
  });
});
