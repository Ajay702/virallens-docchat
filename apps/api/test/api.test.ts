import fs from "node:fs";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ensureTestDatabase, makeApp, makePdf, resetData, signup, uploadText, waitForIngestion } from "./helpers.js";

let app: any;
let pool: typeof import("../src/db/pool.js")["pool"];
let fake: import("../src/ai/fake.js").FakeAi;

beforeAll(async () => {
  await ensureTestDatabase();
  const db = await import("../src/db/pool.js");
  await db.migrate();
  pool = db.pool;
  const { FakeAi } = await import("../src/ai/fake.js");
  const { setAi } = await import("../src/ai/provider.js");
  fake = new FakeAi();
  setAi(fake);
  app = await makeApp();
});

beforeEach(async () => {
  fake.onJson = null;
  await resetData();
});

afterAll(async () => {
  await pool.end();
});

async function ask(agent: any, content: string, extra: Record<string, unknown> = {}) {
  const conv = await agent.post("/api/conversations").expect(201);
  return agent.post(`/api/conversations/${conv.body.conversation.id}/messages`).send({ content, ...extra });
}

const CONTRACT = `Master Services Agreement
The supplier shall deliver the monthly report by the fifth business day.
Termination requires ninety days written notice from either party.
The annual license fee is 12,000 euros payable in advance.`;

describe("auth", () => {
  it("signs up, reads the session, logs out and back in", async () => {
    const agent = request.agent(app);
    await agent.post("/api/auth/signup").send({ email: "Ana@Example.com", password: "long enough pw" }).expect(201);
    const me = await agent.get("/api/auth/me").expect(200);
    expect(me.body.user.email).toBe("ana@example.com");
    await agent.post("/api/auth/logout").expect(200);
    await agent.get("/api/auth/me").expect(401);
    await agent.post("/api/auth/login").send({ email: "ana@example.com", password: "wrong password" }).expect(401);
    await agent.post("/api/auth/login").send({ email: "ana@example.com", password: "long enough pw" }).expect(200);
    await request(app).post("/api/auth/signup").send({ email: "ana@example.com", password: "another pw 123" }).expect(409);
  });

  it("rejects unauthenticated access and short passwords", async () => {
    await request(app).get("/api/documents").expect(401);
    await request(app).post("/api/auth/signup").send({ email: "x@example.com", password: "short" }).expect(400);
  });
});

describe("privacy: users never see each other's data", () => {
  it("isolates documents, passages, conversations and answers", async () => {
    const alice = await signup(app);
    const bob = await signup(app);
    const up = await uploadText(alice, "contract.txt", CONTRACT).expect(201);
    await waitForIngestion();
    const docId = up.body.documentId;

    // Bob has a document too, so he's allowed to ask questions.
    await uploadText(bob, "recipes.txt", "Bake the bread at 220 degrees for thirty minutes.").expect(201);
    await waitForIngestion();

    expect((await bob.get("/api/documents").expect(200)).body.documents).toHaveLength(1);
    await bob.get(`/api/documents/${docId}`).expect(404);
    await bob.get(`/api/documents/${docId}/chunks/0`).expect(404);
    await bob.delete(`/api/documents/${docId}`).expect(404);
    await uploadText(bob, "x.txt", "new content", { replaceDocumentId: docId }).expect(404);

    // Bob asks about Alice's contract in Alice's exact words: nothing leaks.
    const res = await ask(bob, "What is the annual license fee payable in advance?");
    expect(res.status).toBe(201);
    expect(JSON.stringify(res.body)).not.toMatch(/12,000|license fee is/);
    for (const c of res.body.answer.citations) expect(c.documentId).not.toBe(docId);

    // Bob can't scope a question to Alice's document, nor read her conversations.
    const conv = await bob.post("/api/conversations").expect(201);
    await bob.post(`/api/conversations/${conv.body.conversation.id}/messages`).send({ content: "fee?", documentIds: [docId] }).expect(404);
    const aliceAnswer = await ask(alice, "What is the annual license fee?");
    expect(aliceAnswer.body.answer.status).toBe("answered");
    const aliceConvId = aliceAnswer.body.question.conversation_id ?? (await alice.get("/api/conversations")).body.conversations[0].id;
    await bob.get(`/api/conversations/${aliceConvId}`).expect(404);
    await bob.delete(`/api/conversations/${aliceConvId}`).expect(404);
  });
});

describe("answers are grounded and cited", () => {
  it("answers with a verified citation that points at the right page", async () => {
    const agent = await signup(app);
    const pdf = makePdf([
      [[50, 700, "Employee handbook. Welcome to the company and its culture."]],
      [[50, 700, "Remote work is allowed up to three days per week with manager approval."]],
    ]);
    await agent.post("/api/documents").attach("file", pdf, "handbook.pdf").expect(201);
    await waitForIngestion();
    const list = await agent.get("/api/documents").expect(200);
    expect(list.body.documents[0]).toMatchObject({ status: "ready", page_count: 2 });

    fake.onJson = () => ({
      answerable: true,
      statements: [
        { text: "Remote work is allowed up to three days per week with manager approval.", citations: [{ source: "S1", quote: "Remote work is allowed up to three days per week" }] },
      ],
    });
    const res = await ask(agent, "How many days per week is remote work allowed?");
    expect(res.body.answer.status).toBe("answered");
    expect(res.body.answer.content).toMatch(/\[1\]/);
    expect(res.body.answer.citations[0]).toMatchObject({ marker: 1, title: "handbook.pdf" });
    // Both pages share one chunk; the citation still points at the page the quote is on.
    expect(res.body.answer.citations[0]).toMatchObject({ pageStart: 2, pageEnd: 2 });
  });

  it("refuses when nothing relevant is in the documents, without calling the model", async () => {
    const agent = await signup(app);
    await uploadText(agent, "contract.txt", CONTRACT).expect(201);
    await waitForIngestion();
    let called = false;
    fake.onJson = () => {
      called = true;
      return { answerable: true, statements: [] };
    };
    const res = await ask(agent, "Who won the football world cup?");
    expect(res.body.answer.status).toBe("not_found");
    expect(res.body.answer.citations).toEqual([]);
    expect(called).toBe(false);
  });

  it("drops an answer whose quote doesn't exist in the cited source", async () => {
    const agent = await signup(app);
    await uploadText(agent, "contract.txt", CONTRACT).expect(201);
    await waitForIngestion();
    fake.onJson = () => ({
      answerable: true,
      statements: [{ text: "The fee is 15,000 euros.", citations: [{ source: "S1", quote: "The annual license fee is 15,000 euros" }] }],
    });
    const res = await ask(agent, "What is the annual license fee?");
    expect(res.body.answer.status).toBe("not_found");
    expect(res.body.answer.content).not.toMatch(/15,000/);
  });

  it("keeps verified sentences and removes the unsupported one", async () => {
    const agent = await signup(app);
    await uploadText(agent, "contract.txt", CONTRACT).expect(201);
    await waitForIngestion();
    fake.onJson = () => ({
      answerable: true,
      statements: [
        { text: "The fee is 12,000 euros.", citations: [{ source: "S1", quote: "The annual license fee is 12,000 euros payable in advance." }] },
        { text: "It is refundable on request.", citations: [{ source: "S2", quote: "refundable on request" }] },
      ],
    });
    const res = await ask(agent, "What is the annual license fee?");
    expect(res.body.answer.status).toBe("answered");
    expect(res.body.answer.content).toBe("The fee is 12,000 euros [1].");
    expect(res.body.answer.citations).toHaveLength(1);
  });
});

describe("versions: answers only ever come from the newest upload", () => {
  it("replaces the old version's content, file and summary", async () => {
    const agent = await signup(app);
    const v1 = await uploadText(agent, "pricing.txt", "The premium plan costs 40 dollars per month.").expect(201);
    await waitForIngestion();
    const docId = v1.body.documentId;
    const v1Path = (await pool.query("SELECT storage_path FROM document_versions WHERE id = $1", [v1.body.versionId])).rows[0].storage_path;
    expect(fs.existsSync(v1Path)).toBe(true);

    // Same name without a decision: the API asks.
    const dup = await uploadText(agent, "pricing.txt", "The premium plan costs 55 dollars per month.").expect(409);
    expect(dup.body).toMatchObject({ code: "duplicate_title", documentId: docId });

    await uploadText(agent, "pricing.txt", "The premium plan costs 55 dollars per month.", { replaceDocumentId: docId }).expect(201);
    await waitForIngestion();

    const detail = await agent.get(`/api/documents/${docId}`).expect(200);
    expect(detail.body.document).toMatchObject({ version: 2, status: "ready" });
    expect(detail.body.versions.map((v: any) => [v.version, v.status])).toEqual([[2, "ready"], [1, "superseded"]]);

    const chunks = await pool.query("SELECT content FROM chunks WHERE document_id = $1", [docId]);
    expect(chunks.rows.map((r) => r.content).join(" ")).not.toContain("40 dollars");
    expect(fs.existsSync(v1Path)).toBe(false);

    const res = await ask(agent, "How much does the premium plan cost per month?");
    expect(res.body.answer.status).toBe("answered");
    expect(JSON.stringify(res.body.answer)).toContain("55 dollars");
    expect(JSON.stringify(res.body.answer)).not.toContain("40 dollars");
    expect(res.body.answer.citations[0].version).toBe(2);
  });

  it("treats an identical re-upload as unchanged and keeps both when asked", async () => {
    const agent = await signup(app);
    const v1 = await uploadText(agent, "a.txt", "Same content here.").expect(201);
    await waitForIngestion();
    const same = await uploadText(agent, "a.txt", "Same content here.", { replaceDocumentId: v1.body.documentId }).expect(200);
    expect(same.body.unchanged).toBe(true);
    await uploadText(agent, "a.txt", "Different file, same name.", { keepBoth: "true" }).expect(201);
    expect((await agent.get("/api/documents")).body.documents).toHaveLength(2);
  });
});

describe("delete means gone", () => {
  it("removes the file, chunks, citations and the answers built from it", async () => {
    const agent = await signup(app);
    const up = await uploadText(agent, "contract.txt", CONTRACT).expect(201);
    await waitForIngestion();
    const docId = up.body.documentId;
    const path = (await pool.query("SELECT storage_path FROM document_versions WHERE document_id = $1", [docId])).rows[0].storage_path;

    const res = await ask(agent, "What is the annual license fee?");
    expect(res.body.answer.status).toBe("answered");
    const convId = (await agent.get("/api/conversations")).body.conversations[0].id;

    await agent.delete(`/api/documents/${docId}`).expect(200);

    expect(fs.existsSync(path)).toBe(false);
    for (const table of ["chunks", "document_versions", "citations"]) {
      const r = await pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE document_id = $1`, [docId]);
      expect(r.rows[0].n, table).toBe(0);
    }
    const conv = await agent.get(`/api/conversations/${convId}`).expect(200);
    const answer = conv.body.messages.find((m: any) => m.role === "assistant");
    expect(answer.status).toBe("redacted");
    expect(answer.citations).toEqual([]);
    expect(JSON.stringify(conv.body)).not.toContain("12,000");
  });

  it("deleting the account removes everything and invalidates the session", async () => {
    const agent = await signup(app);
    await uploadText(agent, "contract.txt", CONTRACT).expect(201);
    await waitForIngestion();
    await ask(agent, "What is the annual license fee?");
    await agent.delete("/api/auth/me").expect(200);
    for (const table of ["users", "documents", "chunks", "messages", "citations"]) {
      const r = await pool.query(`SELECT count(*)::int AS n FROM ${table}`);
      expect(r.rows[0].n, table).toBe(0);
    }
  });
});

describe("uploads", () => {
  it("rejects unsupported and disguised files with a clear message", async () => {
    const agent = await signup(app);
    const exe = await agent.post("/api/documents").attach("file", Buffer.from("MZ\0\0binary"), "virus.pdf").expect(415);
    expect(exe.body.error).toMatch(/Unsupported file type/);
    await agent.post("/api/documents").attach("file", Buffer.from("hello"), "notes.exe").expect(415);
  });

  it("marks a scanned PDF as failed with an explanation", async () => {
    const agent = await signup(app);
    await agent.post("/api/documents").attach("file", makePdf([[], [], []]), "scan.pdf").expect(201);
    await waitForIngestion();
    const doc = (await agent.get("/api/documents")).body.documents[0];
    expect(doc.status).toBe("failed");
    expect(doc.error).toMatch(/scanned/);
  });
});

describe("daily caps for a public deployment", () => {
  it("stops a user after the daily question and upload limits", async () => {
    const { config } = await import("../src/config.js");
    const caps = config as { dailyQuestionLimit: number; dailyUploadLimit: number };
    caps.dailyQuestionLimit = 1;
    caps.dailyUploadLimit = 1;
    try {
      const agent = await signup(app);
      await uploadText(agent, "contract.txt", CONTRACT).expect(201);
      const second = await uploadText(agent, "other.txt", "Another document about something else.").expect(429);
      expect(second.body.error).toMatch(/uploads per account per day/);
      await waitForIngestion();
      expect((await ask(agent, "How much notice is needed to terminate?")).status).toBe(201);
      const again = await ask(agent, "What is the annual license fee?");
      expect(again.status).toBe(429);
      expect(again.body.error).toMatch(/questions per account per day/);
      // Another user is not affected.
      const other = await signup(app);
      await uploadText(other, "contract.txt", CONTRACT).expect(201);
    } finally {
      caps.dailyQuestionLimit = 0;
      caps.dailyUploadLimit = 0;
    }
  });
});
