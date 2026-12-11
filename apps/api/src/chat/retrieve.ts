import { ai } from "../ai/provider.js";
import { config } from "../config.js";
import { pool, toVector } from "../db/pool.js";

export interface RetrievedChunk {
  id: string;
  documentId: string;
  versionId: string;
  version: number;
  title: string;
  chunkIndex: number;
  pageStart: number | null;
  pageEnd: number | null;
  content: string;
  linePages: (number | null)[] | null;
  similarity: number | null;
  keywordRank: number | null;
  score: number;
}

export interface Retrieval {
  chunks: RetrievedChunk[];
  /** True when at least one passage is plausibly relevant. */
  hasEvidence: boolean;
}

// Every retrieval query joins through documents.current_version_id and filters by user_id
// on both tables: only the owner's *current* versions can ever be returned.
const BASE = `
  FROM chunks c
  JOIN documents d ON d.id = c.document_id AND d.current_version_id = c.version_id
  JOIN document_versions v ON v.id = c.version_id AND v.status = 'ready'
 WHERE c.user_id = $1 AND d.user_id = $1
   AND ($2::uuid[] IS NULL OR d.id = ANY($2::uuid[]))`;

const COLUMNS = `c.id, c.document_id, c.version_id, v.version, d.title, c.chunk_index, c.page_start, c.page_end, c.content, c.line_pages`;

// hnsw.iterative_scan exists from pgvector 0.8. Hosted Postgres can ship an older version, where setting it is an error.
let iterativeScan: boolean | null = null;
async function hasIterativeScan(client: { query: typeof pool.query }): Promise<boolean> {
  if (iterativeScan === null) {
    const r = await client.query<{ v: string }>("SELECT extversion AS v FROM pg_extension WHERE extname = 'vector'");
    const [major, minor] = (r.rows[0]?.v ?? "0.0").split(".").map(Number);
    iterativeScan = major > 0 || minor >= 8;
  }
  return iterativeScan;
}

export async function retrieve(userId: string, query: string, documentIds: string[] | null): Promise<Retrieval> {
  const { candidates, contextChunks, minSimilarity } = config.retrieval;
  const [embedding] = await ai().embed([query]);
  const docs = documentIds?.length ? documentIds : null;

  const client = await pool.connect();
  let vectorRows: any[];
  let keywordRows: any[] = [];
  try {
    await client.query("BEGIN");
    // With a user filter, HNSW must keep scanning until enough rows pass the filter.
    await client.query("SET LOCAL hnsw.ef_search = 100");
    if (await hasIterativeScan(client)) await client.query("SET LOCAL hnsw.iterative_scan = relaxed_order");
    const vec = await client.query(
      `SELECT ${COLUMNS}, 1 - (c.embedding <=> $3::vector) AS similarity
       ${BASE}
       ORDER BY c.embedding <=> $3::vector
       LIMIT $4`,
      [userId, docs, toVector(embedding), candidates],
    );
    vectorRows = vec.rows;

    const tsquery = toOrQuery(query);
    if (tsquery) {
      const kw = await client.query(
        `SELECT ${COLUMNS}, ts_rank_cd(c.tsv, q) AS rank
         ${BASE.replace("WHERE", "CROSS JOIN to_tsquery('english', $3) q WHERE")}
           AND c.tsv @@ q
         ORDER BY rank DESC
         LIMIT $4`,
        [userId, docs, tsquery, candidates],
      );
      keywordRows = kw.rows;
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // Reciprocal rank fusion: robust to the two retrievers' scores being on different scales.
  // Keyword search matters for tables, IDs, names and numbers that embeddings blur.
  const fused = new Map<string, RetrievedChunk>();
  const K = 60;
  vectorRows.forEach((r, i) => {
    fused.set(r.id, { ...mapRow(r), similarity: Number(r.similarity), score: 1 / (K + i + 1) });
  });
  keywordRows.forEach((r, i) => {
    const existing = fused.get(r.id);
    if (existing) {
      existing.keywordRank = i + 1;
      existing.score += 1 / (K + i + 1);
    } else {
      fused.set(r.id, { ...mapRow(r), keywordRank: i + 1, score: 1 / (K + i + 1) });
    }
  });

  const ranked = [...fused.values()].sort((a, b) => b.score - a.score).slice(0, contextChunks);
  const strongVector = vectorRows.some((r) => Number(r.similarity) >= minSimilarity);
  // A keyword match only counts if it covers more than one distinct query term, or the query is short.
  const strongKeyword = keywordRows.length > 0 && keywordCoverage(query, keywordRows[0].content) >= 0.5;
  return { chunks: ranked, hasEvidence: ranked.length > 0 && (strongVector || strongKeyword) };
}

function mapRow(r: any): RetrievedChunk {
  return {
    id: r.id,
    documentId: r.document_id,
    versionId: r.version_id,
    version: r.version,
    title: r.title,
    chunkIndex: r.chunk_index,
    pageStart: r.page_start,
    pageEnd: r.page_end,
    content: r.content,
    linePages: r.line_pages,
    similarity: null,
    keywordRank: null,
    score: 0,
  };
}

const STOP = new Set("a an and are as at be by can do does for from how i in is it me my of on or our the this that to was what when where which who why will with you your".split(" "));

function terms(text: string): string[] {
  return [...new Set((text.toLowerCase().match(/[a-z0-9][a-z0-9.\-]*[a-z0-9]|[a-z0-9]/g) ?? []).filter((t) => !STOP.has(t)))];
}

/** "What is the notice period?" -> "notice | period" (OR semantics; ranking rewards matching more terms). */
export function toOrQuery(text: string): string | null {
  const words = [...new Set(text.toLowerCase().match(/[a-z0-9]+/g) ?? [])]
    .filter((w) => w.length > 1 && !STOP.has(w))
    .slice(0, 16);
  return words.length ? words.join(" | ") : null;
}

function keywordCoverage(query: string, content: string): number {
  const q = terms(query);
  if (!q.length) return 0;
  const c = content.toLowerCase();
  return q.filter((t) => c.includes(t)).length / q.length;
}
