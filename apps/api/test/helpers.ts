import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import request from "supertest";
import type TestAgent from "supertest/lib/agent.js";

// Must be set before config.ts is imported.
process.env.UPLOAD_DIR ??= path.join(os.tmpdir(), `docchat-test-${process.pid}`);

export async function ensureTestDatabase() {
  const url = new URL(process.env.DATABASE_URL!);
  const dbName = url.pathname.slice(1);
  url.pathname = "/postgres";
  const admin = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
  const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
  if (!exists.rowCount) await admin.query(`CREATE DATABASE "${dbName}"`);
  await admin.end();
}

export async function resetData() {
  const { pool } = await import("../src/db/pool.js");
  await pool.query("TRUNCATE users, documents, document_versions, chunks, conversations, messages, citations CASCADE");
  await fs.rm(process.env.UPLOAD_DIR!, { recursive: true, force: true });
}

export async function makeApp() {
  const { createApp } = await import("../src/app.js");
  return createApp();
}

let n = 0;
export async function signup(app: Express.Application): Promise<TestAgent> {
  const agent = request.agent(app as any);
  const res = await agent.post("/api/auth/signup").send({ email: `user${++n}-${Date.now()}@example.com`, password: "correct horse battery" });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return agent;
}

export function uploadText(agent: TestAgent, filename: string, text: string, fields: Record<string, string> = {}) {
  let req = agent.post("/api/documents").attach("file", Buffer.from(text), filename);
  for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
  return req;
}

export async function waitForIngestion() {
  const { whenIdle } = await import("../src/documents/ingest.js");
  await whenIdle();
}

/**
 * Builds a small, valid PDF. Each page is a list of [x, y, text] items, so tests
 * can lay out table columns the way real PDFs do (separately positioned text runs).
 */
export function makePdf(pages: Array<Array<[number, number, string]>>): Buffer {
  const objects: string[] = [];
  const add = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  const fontId = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const pagesId = objects.length + 1;
  objects.push(""); // placeholder for /Pages
  const pageIds: number[] = [];
  for (const items of pages) {
    const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
    const stream = items.map(([x, y, t]) => `BT /F1 10 Tf 1 0 0 1 ${x} ${y} Tm (${esc(t)}) Tj ET`).join("\n");
    const contentId = add(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
    pageIds.push(
      add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`),
    );
  }
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  const catalogId = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
