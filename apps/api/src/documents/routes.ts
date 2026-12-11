import { createHash, randomUUID } from "node:crypto";
import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { uid } from "../auth/auth.js";
import { config } from "../config.js";
import { pool, withTransaction } from "../db/pool.js";
import { HttpError, notFound } from "../lib/http.js";
import { enqueue } from "./ingest.js";
import { detectType } from "./parse.js";
import { deleteFile, saveVersionFile } from "./storage.js";

export const documentsRouter = Router();

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadBytes, files: 1 } });
const MAX_DOCUMENTS_PER_USER = 200;
export const REDACTED_ANSWER = "This answer was removed because a document it was based on was deleted.";

const uuid = z.string().uuid();

const DOC_FIELDS = `
  d.id, d.title, d.created_at, d.updated_at,
  v.id AS version_id, v.version, v.filename, v.size_bytes::int AS size_bytes, v.status, v.error,
  v.page_count, v.chunk_count, v.summary, v.suggested_questions, v.created_at AS version_created_at`;

documentsRouter.get("/", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT ${DOC_FIELDS}
       FROM documents d LEFT JOIN document_versions v ON v.id = d.current_version_id
      WHERE d.user_id = $1
      ORDER BY d.updated_at DESC`,
    [uid(req)],
  );
  res.json({ documents: rows });
});

documentsRouter.get("/:id", async (req, res) => {
  const id = uuid.parse(req.params.id);
  const userId = uid(req);
  const { rows } = await pool.query(
    `SELECT ${DOC_FIELDS}
       FROM documents d LEFT JOIN document_versions v ON v.id = d.current_version_id
      WHERE d.id = $1 AND d.user_id = $2`,
    [id, userId],
  );
  if (!rows[0]) throw notFound("Document not found");
  const versions = await pool.query(
    `SELECT id, version, filename, size_bytes::int AS size_bytes, status, created_at
       FROM document_versions WHERE document_id = $1 AND user_id = $2 ORDER BY version DESC`,
    [id, userId],
  );
  res.json({ document: rows[0], versions: versions.rows });
});

/** Returns the chunk text for a document's current version — used to show a source in context. */
documentsRouter.get("/:id/chunks/:index", async (req, res) => {
  const id = uuid.parse(req.params.id);
  const index = z.coerce.number().int().min(0).parse(req.params.index);
  const { rows } = await pool.query(
    `SELECT c.chunk_index, c.page_start, c.page_end, c.content
       FROM chunks c JOIN documents d ON d.current_version_id = c.version_id
      WHERE d.id = $1 AND d.user_id = $2 AND c.user_id = $2 AND c.chunk_index = $3`,
    [id, uid(req), index],
  );
  if (!rows[0]) throw notFound("Passage not found");
  res.json({ chunk: rows[0] });
});

const uploadFields = z.object({
  // Upload as a new version of this document.
  replaceDocumentId: uuid.optional(),
  // The user confirmed they want a separate document even though the name matches one they have.
  keepBoth: z.enum(["true", "false"]).optional(),
});

documentsRouter.post("/", upload.single("file"), async (req, res) => {
  const userId = uid(req);
  const file = req.file;
  if (!file) throw new HttpError(400, "Choose a file to upload");
  const fields = uploadFields.parse(req.body ?? {});
  const filename = decodeFilename(file.originalname).slice(0, 255);
  const type = detectType(filename, file.buffer);
  if (!type) throw new HttpError(415, "Unsupported file type. Upload a PDF, Word (.docx), text, Markdown or CSV file.");
  if (!file.size) throw new HttpError(400, "This file is empty");
  if (config.dailyUploadLimit > 0) {
    const uploaded = await pool.query(
      "SELECT count(*)::int AS n FROM document_versions WHERE user_id = $1 AND created_at > now() - interval '24 hours'",
      [userId],
    );
    if (uploaded.rows[0].n >= config.dailyUploadLimit) {
      throw new HttpError(429, `This demo allows ${config.dailyUploadLimit} uploads per account per day. Please try again tomorrow.`);
    }
  }
  const sha256 = createHash("sha256").update(file.buffer).digest("hex");
  const versionId = randomUUID();

  const result = await withTransaction(async (tx) => {
    let documentId = fields.replaceDocumentId;
    let previous: { id: string; sha256: string; storage_path: string | null } | null = null;

    if (documentId) {
      const doc = await tx.query<{ id: string }>(
        "SELECT id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE",
        [documentId, userId],
      );
      if (!doc.rows[0]) throw notFound("Document not found");
      const cur = await tx.query(
        `SELECT v.id, v.sha256, v.storage_path, v.status FROM documents d
           JOIN document_versions v ON v.id = d.current_version_id WHERE d.id = $1`,
        [documentId],
      );
      previous = cur.rows[0] ?? null;
      if (previous && previous.sha256 === sha256 && cur.rows[0].status !== "failed") {
        return { kind: "unchanged" as const, documentId };
      }
    } else {
      const count = await tx.query<{ n: string }>("SELECT count(*) AS n FROM documents WHERE user_id = $1", [userId]);
      if (Number(count.rows[0].n) >= MAX_DOCUMENTS_PER_USER) {
        throw new HttpError(400, `You can store up to ${MAX_DOCUMENTS_PER_USER} documents. Delete some to upload more.`);
      }
      if (fields.keepBoth !== "true") {
        const same = await tx.query<{ id: string; title: string }>(
          "SELECT id, title FROM documents WHERE user_id = $1 AND lower(title) = lower($2) LIMIT 1",
          [userId, filename],
        );
        if (same.rows[0]) {
          return { kind: "duplicate" as const, documentId: same.rows[0].id, title: same.rows[0].title };
        }
      }
      const ins = await tx.query<{ id: string }>(
        "INSERT INTO documents(user_id, title) VALUES ($1, $2) RETURNING id",
        [userId, filename],
      );
      documentId = ins.rows[0].id;
    }

    const next = await tx.query<{ n: number }>(
      "SELECT coalesce(max(version), 0) + 1 AS n FROM document_versions WHERE document_id = $1",
      [documentId],
    );
    const storagePath = await saveVersionFile(userId, versionId, file.buffer);
    await tx.query(
      `INSERT INTO document_versions(id, document_id, user_id, version, filename, mime_type, size_bytes, sha256, storage_path)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [versionId, documentId, userId, next.rows[0].n, filename, type, file.size, sha256, storagePath],
    );
    // The new version becomes current immediately, so the old content stops being
    // searchable the moment a newer file is uploaded — never a stale answer.
    await tx.query("UPDATE documents SET current_version_id = $2, updated_at = now() WHERE id = $1", [documentId, versionId]);

    // Older versions keep only their metadata (number, name, date) for the history list.
    const old = await tx.query<{ storage_path: string | null }>(
      "SELECT storage_path FROM document_versions WHERE document_id = $1 AND id <> $2 AND storage_path IS NOT NULL",
      [documentId, versionId],
    );
    await tx.query(
      `UPDATE document_versions SET status = 'superseded', storage_path = NULL, summary = NULL, suggested_questions = '[]'
        WHERE document_id = $1 AND id <> $2`,
      [documentId, versionId],
    );
    await tx.query("DELETE FROM chunks WHERE document_id = $1 AND version_id <> $2", [documentId, versionId]);
    return { kind: "created" as const, documentId, oldPaths: old.rows.map((r) => r.storage_path) };
  }).catch(async (err) => {
    await deleteFile(`${config.uploadDir}/${userId}/${versionId}`);
    throw err;
  });

  if (result.kind === "duplicate") {
    res.status(409).json({
      error: `You already have a document named "${result.title}". Upload this as its new version, or keep both?`,
      code: "duplicate_title",
      documentId: result.documentId,
    });
    return;
  }
  if (result.kind === "unchanged") {
    res.status(200).json({ documentId: result.documentId, unchanged: true });
    return;
  }
  await Promise.all(result.oldPaths.map(deleteFile));
  enqueue(versionId);
  res.status(201).json({ documentId: result.documentId, versionId });
});

documentsRouter.delete("/:id", async (req, res) => {
  const id = uuid.parse(req.params.id);
  const userId = uid(req);
  const paths = await withTransaction(async (tx) => {
    const doc = await tx.query("SELECT id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE", [id, userId]);
    if (!doc.rows[0]) throw notFound("Document not found");
    // Answers built from this document contain its content: remove them, not just the links.
    const msgs = await tx.query<{ message_id: string }>(
      "SELECT DISTINCT message_id FROM citations WHERE document_id = $1 AND user_id = $2",
      [id, userId],
    );
    const ids = msgs.rows.map((r) => r.message_id);
    if (ids.length) {
      await tx.query(
        "UPDATE messages SET content = $3, status = 'redacted' WHERE id = ANY($1::uuid[]) AND user_id = $2",
        [ids, userId, REDACTED_ANSWER],
      );
      await tx.query("DELETE FROM citations WHERE message_id = ANY($1::uuid[]) AND user_id = $2", [ids, userId]);
    }
    const files = await tx.query<{ storage_path: string | null }>(
      "SELECT storage_path FROM document_versions WHERE document_id = $1",
      [id],
    );
    await tx.query("DELETE FROM documents WHERE id = $1 AND user_id = $2", [id, userId]); // cascades versions + chunks
    return files.rows.map((r) => r.storage_path);
  });
  await Promise.all(paths.map(deleteFile));
  res.json({ ok: true });
});

/** Busboy hands us latin1-decoded filenames; recover UTF-8 names like "Résumé.pdf". */
function decodeFilename(name: string): string {
  const utf8 = Buffer.from(name, "latin1").toString("utf8");
  const clean = utf8.includes("�") ? name : utf8;
  return clean.replace(/[\u0000-\u001f\\/]/g, "_").trim() || "untitled";
}
