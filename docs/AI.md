# AI setup

## Tools

- **Claude Code** (Claude Opus) for most of the code, tests and this documentation, working in the
  repo with the rules in [`CLAUDE.md`](../CLAUDE.md).
- **OpenAI** inside the product: `gpt-4.1-mini` for answers, `text-embedding-3-small` for embeddings.

## How I worked with it

1. I wrote the six user quotes from the brief into `CLAUDE.md` as product rules before any code.
   Every module is checked against them ("filter by `user_id` in the same query, never later",
   "never stream an answer before citations are verified").
2. I asked for tests at the risky boundaries (privacy, versioning, deletion, citation verification)
   rather than for coverage, and ran them against a real Postgres, with a fake AI provider so they're
   deterministic and free.
3. I ran the whole stack with the real model on sample documents, including a contract with a fee table,
   a v2 of it, unanswerable questions, a follow-up question, and a document containing a prompt injection.

## Main prompts in the product

- Answering: `SYSTEM_PROMPT` in [`apps/api/src/chat/answer.ts`](../apps/api/src/chat/answer.ts), with a
  strict JSON schema of `statements[]`, each with `citations[{source, quote}]`.
- Follow-up rewriting and document overview: same file and
  [`apps/api/src/documents/ingest.ts`](../apps/api/src/documents/ingest.ts).

## Where the AI was wrong, and how I caught it

### 1. Citation markers: the verifier rejected every real answer

The first answer design (written with Claude Code) asked the model to put `[S1]` markers inline in a
free-text answer, and to list quotes separately. All tests passed, because the fake provider produced
perfectly formatted markers.

When I ran the stack against the real model, **every answer came back as "couldn't verify"**. I turned
on raw-output logging (`DEBUG_ANSWERS=1`) and saw that the quotes were exact, but `gpt-4.1-mini` had
simply left out the `[S1]` markers. With no markers, the verifier saw sentences with no citations and
(correctly, by its rules) refused them.

The safety mechanism did its job: it failed closed. But the design depended on the model following a
*formatting* instruction. The fix was structural: citations now live in the JSON schema, attached to each
statement, so the model can't "forget" them without breaking the schema. Lesson: a fake provider that
behaves ideally hides exactly the failure modes that matter, so the end-to-end run against the real model is required.

### 2. Header/footer removal deleted real content

To strip running headers like "Page 3 of 40", the generated code compared lines across pages after
replacing digits with `#`. A unit test I asked for (five pages, each with a body line
"Body text unique to page N…") failed: **all the body lines were deleted**, because once the digits were
masked they looked identical on every page. In a real contract that would silently remove rows such as
"Clause 4.2 applies to Region 1" … "Region 5". Fixed by masking digits only for short lines (≤ 5 words),
and comparing longer lines exactly.

### 3. Smaller ones

- A test helper declared `async` wrapped supertest's request builder in a Promise, which broke `.expect()`.
- The first `docker compose` config failed for anyone without a key in `.env`, even just to start the
  database. Changed to fail with a clear message at API startup instead.
- pdf.js v6 changed its API (`destroy()` moved to the loading task, `isEvalSupported` was removed). The code
  was written from memory of older versions, and the type-checker caught it.
