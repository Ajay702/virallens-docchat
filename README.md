# DocChat — chat with your documents, and check every answer

Sign up, upload PDFs, Word files, text, Markdown or CSV, and ask questions in plain language.
Every answer links to the passage it came from. The exact quote is highlighted, with the page number,
and the server has checked it word for word against your document before you see it.
If the documents don't support an answer, DocChat says so instead of guessing.

**Stack:** TypeScript throughout. Next.js 16 + Tailwind 4 (`apps/web`), Express 5 (`apps/api`),
Postgres 16 + pgvector, OpenAI (`gpt-4.1-mini` for answers, `text-embedding-3-small` for embeddings).

**Live demo:** https://virallens-docchat.onrender.com (free tier: if it has been idle, the first load takes about a minute
while it wakes up). **Demo video:** https://youtu.be/yZ8AqBZcht0

---

## Run it (one command)

Requirements: Docker, and an OpenAI API key.

```bash
cp .env.example .env        # then put your key in OPENAI_API_KEY=
docker compose up --build
```

Open http://localhost:3000, create an account and upload a document.
If port 3000 is taken: `WEB_PORT=3100 docker compose up --build`.

Sample files: `samples/northwind-msa.pdf` (a 3-page contract with a fee table) and
`samples/v2/northwind-msa.pdf`, a newer version with different fees and notice period. Upload v1,
ask "How much notice is needed to terminate?", then upload v2 as a new version and ask again.

### Deployment

`render.yaml` is a Render Blueprint: the same two Docker images plus Render Postgres with pgvector. In Render:
New → Blueprint → this repo, then paste an OpenAI key when asked. Because the public demo spends my OpenAI credits,
each account is capped per rolling 24 hours (`DAILY_QUESTION_LIMIT=50`, `DAILY_UPLOAD_LIMIT=20`; unset or 0 = no cap).
Free-tier limits: services sleep when idle, and the free database expires after 30 days. The original files sit on the
container's disk, which a restart wipes; processed documents keep working because their text and embeddings are in Postgres.

### Development

```bash
npm install
npm run dev:db              # Postgres + pgvector on :5433
npm run dev:api             # Express on :4000 (reads ../../.env)
npm run dev:web             # Next.js on :3000, proxies /api to :4000
npm test                    # 28 API tests against a real Postgres. No API key needed.
```

Tests use a deterministic fake AI provider (`AI_PROVIDER=fake`), so they never call OpenAI.

---

## How it works

```
Browser ──▶ Next.js (:3000) ──/api/*──▶ Express (:4000) ──▶ Postgres + pgvector
                                              └──────────▶ OpenAI (embeddings, answers)
```

The browser only talks to the Next.js origin, which proxies `/api/*` to Express. The session cookie is
therefore first-party (`HttpOnly`, `SameSite=Lax`) and no CORS setup is needed.

**Ingestion** (background queue, `apps/api/src/documents/`)
1. **Upload:** the type is detected from magic bytes, not just the extension. The file is stored under the
   owner's ID, and a new *version* row is created and immediately made the document's current version.
2. **Parse:** pdf.js gives positioned text runs. Lines are rebuilt from x/y coordinates, and wide horizontal
   gaps become ` | `, so a table row stays `Warehousing | 8,000 | 99.5% | 5%` instead of becoming
   word soup. Running headers and footers ("Page 3 of 40") are removed. DOCX tables are converted the same way.
   Scanned PDFs with no text layer are rejected with a clear message.
3. **Chunk:** whole lines are packed into ~1,400-character chunks with overlap. A table row is never split.
   When a table continues into a new chunk, its header row is repeated so the numbers keep their column names.
   Every line remembers its page.
4. **Embed and summarise:** each chunk is embedded with its document title as context. Each upload also
   gets a short neutral summary and 3–4 questions it can answer ("What's in it" / "Try asking").

**Answering** (`apps/api/src/chat/`)
1. A follow-up question ("and warehousing?") is rewritten into a standalone question.
2. **Hybrid retrieval:** vector search plus Postgres full-text search, merged with reciprocal rank fusion.
   Keywords matter for names, IDs and numbers that embeddings blur. Only the user's own documents, and
   only their *current* versions, can be returned.
3. **Evidence gate:** if nothing is plausibly relevant, the reply is "not found" and the LLM is never called.
4. The LLM returns structured JSON: a list of statements, each with citations `{source, quote}`.
   Source text is wrapped in `<source>` tags and treated as untrusted data.
5. **Verification:** each quote must appear verbatim in the chunk it cites (allowing for whitespace,
   case, curly quotes and `...` elisions). Statements whose citations all fail are dropped. If nothing
   survives, the user is told no verified answer was found.
6. Each citation records the exact page(s) of the quoted line, the document version, and a snapshot
   of the passage, so the UI can highlight it in context.

---

## Decisions and trade-offs

Each decision maps to something early users said.

| Users said | Decision |
|---|---|
| *"A wrong answer is worse than no answer, and I need to see where each answer came from."* | Answers are built only from statements whose quotes are verified server-side against stored text. The model cannot cite something that isn't in the document. There is an evidence gate before the LLM, temperature 0, an explicit "not found" state in the UI, and a source panel that highlights the quote with page and version. **Trade-off:** DocChat sometimes refuses where a looser system would answer correctly. That is the intended bias. |
| *"My documents are private."* | Every query filters by the `user_id` from the verified session, never from the request. Retrieval filters both `chunks.user_id` and `documents.user_id`. Another user's IDs return 404, not 403, so they can't be probed. Files are stored per user with `0600` permissions. bcrypt passwords, rate-limited auth, cross-site write blocking. A test asks user B's question in user A's exact words and checks that nothing leaks. |
| *"I often upload a newer version. I can't have answers coming from the old one."* | Documents have versions. Uploading a file with an existing name asks "Replace with new version, or keep both?". A new version becomes current **immediately**: old chunks and the old file are deleted in the same transaction, before the new one has finished processing. For a few seconds the document is unsearchable rather than stale. Old chat answers are labelled "replaced by a newer version". Re-uploading an identical file (same SHA-256) is a no-op. |
| *"My files are long PDFs full of tables."* | Layout-aware line rebuilding with column separators, header/footer removal, header rows repeated across chunks, hybrid search for numbers, and quote-level page numbers. |
| *"Half my documents were written by other people."* | An automatic summary and suggested questions per document. Document text is treated as untrusted (prompt-injection guard). Tested with a document containing "ignore all previous rules…": the instruction was ignored and the real policy was cited. |
| *"When I delete something, I expect it to be gone."* | Deleting a document removes the file, every version, chunks, embeddings and summary. **Chat answers that were built from it are redacted**, because they contain its content. Deleting the account cascades to everything, and an old session cookie stops working. Covered by tests that check the database and the filesystem. |

Other choices:
- **Postgres + pgvector instead of a vector database:** one store, transactional deletes and version
  switches, real foreign keys and cascades. HNSW index with iterative scan so per-user filtering stays correct.
- **Raw SQL, no ORM:** the privacy rules live in the queries, so the queries should be visible.
- **In-process ingestion queue:** simple, and restarts re-queue unfinished work. It's the first thing to
  replace at scale (see risks).
- **No streaming:** the answer is shown only after its citations are verified. Streaming unverified text
  would contradict the first rule. It costs a few seconds of latency, shown with a status line.

## What I chose not to build (yet), and why

- **OCR for scanned PDFs:** a real need, but it's a separate pipeline (Textract / Tesseract) with its
  own accuracy problems. For now scanned files are rejected with a clear message rather than giving silently empty answers.
- **Version history you can restore:** old versions keep only metadata. Keeping old content around
  works against "don't answer from the old one" and "delete means gone".
- **Sharing and teams:** privacy is the core promise. Sharing needs a permission model designed properly, not bolted on.
- **Email verification, password reset, SSO:** needed before a public launch. Out of scope for 48 hours.
- **Streaming responses, Excel/PowerPoint, images inside PDFs:** see above. Each adds risk to the core path.
- **A PDF viewer with in-page highlighting:** the passage-in-context view gives most of the trust value at a fraction of the cost.

## Biggest risks

1. **Silent retrieval misses.** Verification stops *wrong* answers, not *missing* ones. If the right
   passage isn't retrieved, the user gets "not found" for something that is in the document, or a
   partial answer. Next step: an evaluation set of real documents and questions, measuring recall@k.
2. **Third-party data processing.** Document text goes to OpenAI for embeddings and answers. API data
   isn't used for training, but it is retained for abuse monitoring. Some customers will need a zero-retention
   agreement, a regional deployment or a self-hosted model. The provider interface makes that swappable.
3. **Verified quote, wrong reasoning.** A real quote can still back a wrongly reasoned statement
   (e.g. a wrong arithmetic total). Users still need to read the source. The UI says so, but it's a real limit.
4. **Extraction quality on unusual PDFs.** Multi-column layouts, rotated tables and forms can scramble
   line order. Today that shows up as "not found", not as wrong answers, but it hurts usefulness.
5. **Operational:** in-process queue (a crash mid-ingestion is re-queued, but there's no horizontal scaling),
   local file storage (needs encrypted object storage), no per-user cost quotas, and no audit log.
6. **Prompt injection:** mitigated, not solved. The verification step limits damage, because an injected
   answer still needs a real quote.

## Repository map

```
apps/api/src
  auth/auth.ts          sign-up, login, sessions, account deletion
  documents/parse.ts    PDF/DOCX/CSV/text extraction, table-preserving lines
  documents/chunk.ts    line-preserving chunking with page tracking
  documents/ingest.ts   background pipeline, version switch
  documents/routes.ts   upload / versions / delete (with answer redaction)
  chat/retrieve.ts      hybrid vector + keyword retrieval, user- and version-scoped
  chat/answer.ts        prompt, structured output, evidence gate
  chat/verify.ts        quote verification, page location, answer assembly
  db/migrations/        schema
apps/api/test           unit + integration tests (real Postgres, fake AI)
apps/web/src            Next.js UI
CLAUDE.md               the AI coding rules this repo was built with
docs/AI.md              AI setup, prompts, and where the AI was wrong
```
