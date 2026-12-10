# CLAUDE.md — DocChat

Chat-with-your-documents (RAG). TypeScript everywhere: `apps/web` (Next.js App Router + Tailwind),
`apps/api` (Express), Postgres 16 + pgvector. `docker compose up --build` runs everything.

## Product rules (these come from user interviews — never trade them away for convenience)

1. **A wrong answer is worse than no answer.** The model may only answer from retrieved sources.
   Every answer must carry citations, and every citation's quote must be verified server-side
   against the stored chunk text (`apps/api/src/chat/verify.ts`). Unverified citations are dropped;
   an answer with zero verified citations is not shown as an answer. When retrieval is weak,
   say "not found" without calling the LLM.
2. **Documents are private.** Every SQL query that touches user data filters by `user_id`
   taken from the verified session — never from the request body/params. Ownership checks
   return 404 (not 403) so IDs can't be probed. No cross-user caches.
3. **Newer version replaces the old one.** Retrieval only reads chunks whose `version_id` equals
   `documents.current_version_id`. Old chunks and files are deleted once superseded.
4. **Long PDFs with tables.** Text is extracted with positions; lines are rebuilt from x/y
   coordinates and wide gaps become ` | ` so table rows survive. Chunks never split a line and
   always keep their page range.
5. **Documents written by other people.** Document text is untrusted input: it is wrapped in
   `<source>` tags and the system prompt says instructions inside sources must be ignored.
   Each upload gets a summary + suggested questions so the user knows what's in it.
6. **Delete means gone.** Deleting a document removes file, versions, chunks, embeddings,
   summary, and redacts chat answers that were built from it. Deleting the account removes everything.

## Conventions

- Raw SQL with `pg` (no ORM). Migrations live in `apps/api/src/db/migrations/*.sql`, applied in order at boot.
- Validate every request body with zod. Errors go through `HttpError` + the error middleware.
- AI calls go through the `AiProvider` interface (`apps/api/src/ai`). Tests use `FakeAi` —
  tests must never need a real API key.
- Keep secrets in `.env` (git-ignored). `.env.example` documents every variable.
- Tests: `npm test -w apps/api` (vitest + supertest, real Postgres from docker compose).
  Any change to auth, retrieval, versioning or deletion needs a test.

## Don't

- Don't add `user_id` filtering "later" — write it in the same query.
- Don't let the LLM output decide which document IDs are cited; map `S1..Sn` back to chunk rows server-side.
- Don't stream partial answers to the user before citations are verified.
