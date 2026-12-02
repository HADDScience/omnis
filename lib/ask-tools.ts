// 질문 경로 도구 고르기(옴니스 코어 P6) — 「핵심 + 검색 상위 N」.
// 계획: mydocs/plans/2026-11-27-ontology-phase1.md §7-3. 시험: lib/ask-tools.test.ts. 회귀 시험: scripts/eval-tools.mts
//
// ASK_TOOL_SELECTION
//   all          — 지금처럼 질문 경로 도구를 전부 싣는다(기본값)
//   core_search  — 핵심(레지스트리 askTier: "core")은 늘 싣고, 나머지는 질문과 도구 설명의 임베딩 코사인 상위 N 개만 싣는다
// env 는 새 배포에만 반영된다. 운영에서 켜는 것은 회귀 시험이 기준을 넘은 뒤 작업지시자가 정한다.
//
// - 도구 임베딩: "이름: 설명" 을 gemini-embedding-001(768, RETRIEVAL_DOCUMENT)로. EmbeddingChunk(source OBJECT · typeKey "tool" ·
//   sourceId "tool:<이름>")에 둔다(새 표를 만들지 않는다). 설명 해시가 같으면 다시 만들지 않는다.
//   이 조각은 검색(search_knowledge)에 나오지 않는다 — OBJECT 조각은 등록 유형 키(types)로만 찾고 "tool" 은 유형이 아니다.
// - 실패하면 전부 싣는다: 임베딩 호출이 실패하거나 고르기 기준(SELECT_BUDGET_MS, 기본 1200ms)을 넘으면 all 과 같다. 첫 질문이 도구 임베딩을 만드는 동안에도 그렇다.
// - 캐시: 회사(currentTenant) + 도구 글 해시를 키로 모듈(함수 인스턴스) 메모리에 둔다. 질문 경로는 요청 처음에 벡터 준비 ·
//   질문 임베딩을 시작하고(사용자 · 권한 읽기와 병렬), 질문 임베딩은 search_knowledge 와 나눠 쓴다(lib/omnis-ask.ts).
import { createHash } from "node:crypto"
import { ASK_CORE_NAMES } from "@/lib/tools/registry"

export type ToolSelection = "all" | "core_search"

export function toolSelectionMode(env: Record<string, string | undefined> = process.env): ToolSelection {
  return env.ASK_TOOL_SELECTION === "core_search" ? "core_search" : "all"
}

/** 검색으로 더 싣는 수 — 핵심 9 + 11 = 20(계획 §7-3) */
export const SEARCH_TOP_N = 11
/**
 * 질문 임베딩 · 도구 벡터 준비에 쓸 시간 — 넘기면 전부 싣는다. env ASK_SELECT_BUDGET_MS 로 덮는다(새 배포에만 반영).
 * 1200ms(작업지시자 승인 2026-12-02): 운영 측정에서 메모리 벡터 읽기 1~2ms · 순위 1~4ms 인데 질문 임베딩(Gemini)이 443~501ms 라
 * 500ms 에 걸렸다. 고른 질문(도구 17개)은 응답 13~16초, 시간 초과로 110개를 실은 질문은 18~30초였다
 */
export const DEFAULT_SELECT_BUDGET_MS = 1200

export function selectBudgetMs(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.ASK_SELECT_BUDGET_MS?.trim())
  return Number.isFinite(n) && n > 0 ? Math.round(n) : DEFAULT_SELECT_BUDGET_MS
}

export const SELECT_BUDGET_MS = selectBudgetMs()

export interface Decl {
  name: string
  description: string
  parameters?: Record<string, unknown>
}

export const toolText = (d: Pick<Decl, "name" | "description">) => `${d.name}: ${d.description}`
export const textHash = (s: string) => createHash("sha256").update(s).digest("hex")

export const cosine = (a: readonly number[], b: readonly number[]) => {
  let d = 0, x = 0, y = 0
  for (let i = 0; i < a.length; i++) {
    d += a[i] * b[i]
    x += a[i] * a[i]
    y += b[i] * b[i]
  }
  return x && y ? d / Math.sqrt(x * y) : 0
}

/** 질문 벡터와 가까운 순으로 도구 이름(벡터가 없는 도구는 뒤로) */
export function rankTools(question: readonly number[], vectors: ReadonlyMap<string, readonly number[]>, names: readonly string[]): string[] {
  return names
    .map((n) => [n, vectors.has(n) ? cosine(question, vectors.get(n)!) : -2] as const)
    .sort((a, b) => b[1] - a[1])
    .map(([n]) => n)
}

/**
 * 핵심 + 순위 상위 N(핵심 밖에서). 원래 순서를 지킨다(모델이 보는 도구 순서가 질문마다 흔들리지 않게).
 * ranking 이 없으면(임베딩 실패 · 시간 초과) 전부.
 */
export function pickRouteTools<T extends { name: string }>(all: readonly T[], core: ReadonlySet<string>, ranking: readonly string[] | null, n = SEARCH_TOP_N): T[] {
  if (!ranking) return [...all]
  const offered = new Set(all.map((t) => t.name))
  const chosen = new Set<string>([...core].filter((c) => offered.has(c)))
  let added = 0
  for (const name of ranking) {
    if (added >= n) break
    if (chosen.has(name) || !offered.has(name)) continue
    chosen.add(name)
    added++
  }
  return all.filter((t) => chosen.has(t.name))
}

export const coreSet = (): ReadonlySet<string> => new Set(ASK_CORE_NAMES)

// ─── 도구 벡터(운영) ──────────────────────────────────────────────

type Embed = (texts: string[], task: "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY", userId?: string) => Promise<number[][]>

/**
 * 도구 벡터 캐시 — 회사 + 도구 글 전체의 해시가 키다. 함수 인스턴스가 다음 요청에 재사용되면(Fluid Compute) DB 를 다시 읽지 않는다.
 * 도구 설명이 바뀌면 해시가 바뀌어 새로 읽는다(코드 버전은 키에 넣지 않는다 — 글이 같으면 벡터도 같다).
 */
const vectorCache = new Map<string, { at: number; p: Promise<Map<string, number[]>> }>()
const VECTOR_CACHE_MAX = 4

const TOOL_TYPE_KEY = "tool"
const toolSourceId = (name: string) => `tool:${name}`

/** 도구 벡터 — DB 의 tool 조각에서 읽고, 없거나 설명이 바뀐 것만 임베딩해 넣는다. 벡터는 real[] 로 받는다(글로 받아 파싱하는 것보다 작고 빠르다) */
async function loadToolVectors(decls: readonly Decl[], embed: Embed): Promise<Map<string, number[]>> {
  const { prisma } = await import("@/lib/db")
  const rows = await prisma.$queryRaw<{ sourceId: string; contentHash: string; v: number[] }[]>`
    SELECT "sourceId", "contentHash", "embedding"::real[] AS v FROM "EmbeddingChunk"
    WHERE "source" = 'OBJECT'::"EmbeddingSource" AND "typeKey" = ${TOOL_TYPE_KEY} AND "embedding" IS NOT NULL`
  const have = new Map(rows.map((r) => [r.sourceId, r]))
  const out = new Map<string, number[]>()
  const stale: Decl[] = []
  for (const d of decls) {
    const r = have.get(toolSourceId(d.name))
    if (r && r.contentHash === textHash(toolText(d))) out.set(d.name, r.v)
    else stale.push(d)
  }
  if (stale.length) {
    const vecs = await embed(stale.map(toolText), "RETRIEVAL_DOCUMENT")
    for (let i = 0; i < stale.length; i++) {
      const d = stale[i]
      const text = toolText(d)
      await prisma.$executeRaw`
        INSERT INTO "EmbeddingChunk" ("id", "source", "sourceId", "chunkIndex", "title", "content", "contentHash", "embedding", "typeKey", "visibility", "createdAt", "updatedAt")
        VALUES (gen_random_uuid(), 'OBJECT'::"EmbeddingSource", ${toolSourceId(d.name)}, 0, ${d.name}, ${text}, ${textHash(text)},
                ${`[${vecs[i].join(",")}]`}::vector, ${TOOL_TYPE_KEY}, ARRAY[]::text[], NOW(), NOW())
        ON CONFLICT ("source", "sourceId", "chunkIndex")
        DO UPDATE SET "title" = EXCLUDED."title", "content" = EXCLUDED."content", "contentHash" = EXCLUDED."contentHash",
          "embedding" = EXCLUDED."embedding", "typeKey" = EXCLUDED."typeKey", "updatedAt" = NOW()`
      out.set(d.name, vecs[i])
    }
  }
  return out
}

export const toolVectorKey = (decls: readonly Pick<Decl, "name" | "description">[], tenant: string) => `${tenant}:${textHash(decls.map(toolText).join("\n"))}`

/** 이 인스턴스 메모리에 벡터가 이미 있나(다 읽은 것만) */
export const toolVectorsCached = (decls: readonly Decl[], tenant: string) => vectorCache.has(toolVectorKey(decls, tenant))

export function toolVectors(decls: readonly Decl[], embed: Embed, tenant: string): Promise<Map<string, number[]>> {
  const key = toolVectorKey(decls, tenant)
  const hit = vectorCache.get(key)
  if (hit) return hit.p
  const p = loadToolVectors(decls, embed)
  vectorCache.set(key, { at: Date.now(), p })
  p.catch(() => vectorCache.delete(key))
  // 설명이 바뀐 옛 키는 버린다(인스턴스가 오래 살아도 커지지 않게)
  if (vectorCache.size > VECTOR_CACHE_MAX) {
    const oldest = [...vectorCache.entries()].sort((a, b) => a[1].at - b[1].at)[0][0]
    if (oldest !== key) vectorCache.delete(oldest)
  }
  return p
}

/** 단계별 시간(ms) — meta.tools.ms 에 남는다. 다 끝나지 않은 단계는 없다(시간 초과) */
export interface SelectionMs {
  /** 고르기를 기다린 시간(예산 SELECT_BUDGET_MS 와 견준다) */
  total: number
  /** 질문 임베딩 — 시작부터 끝까지(고르기보다 먼저 시작했으면 그때부터) */
  embed?: number
  /** 도구 벡터 준비 — memory 면 이 인스턴스 캐시 */
  load?: number
  loadFrom?: "memory" | "db"
  rank?: number
}

export interface Selection<T> {
  tools: T[]
  mode: ToolSelection
  /** core_search 인데 전부 실은 까닭 */
  fallback?: "embed_failed" | "timeout"
  ms: SelectionMs
}

/** 미리 시작한 질문 임베딩 — 끝난 시각을 함께 잰다 */
export interface StartedEmbed {
  vector: Promise<number[]>
  /** 끝났으면 걸린 시간 */
  ms: () => number | undefined
}

export function startQueryEmbed(run: () => Promise<number[]>): StartedEmbed {
  const t0 = performance.now()
  let took: number | undefined
  const vector = run().then((v) => ((took = Math.round(performance.now() - t0)), v))
  vector.catch(() => undefined)
  return { vector, ms: () => took }
}

/**
 * 질문 경로가 부른다 — mode 가 all 이면 그대로, core_search 면 핵심 + 상위 N.
 * 질문 임베딩 · 도구 벡터 준비가 실패하거나 budgetMs 를 넘으면 전부 싣는다(준비는 뒤에서 이어져 다음 질문부터 쓴다).
 * queryEmbed 를 주면 그 임베딩을 쓴다(질문 경로가 요청 처음에 시작해 search_knowledge 와 나눠 쓴다).
 */
export async function selectRouteTools<T extends Decl>(
  question: string,
  all: readonly T[],
  opts: {
    mode?: ToolSelection
    embed: Embed
    tenant: string
    userId?: string
    budgetMs?: number
    core?: ReadonlySet<string>
    queryEmbed?: StartedEmbed
    /** 도구 벡터 — 시험이 바꾼다. 기본은 DB 의 tool 조각(toolVectors) */
    vectors?: (decls: readonly T[]) => Promise<ReadonlyMap<string, readonly number[]>>
  }
): Promise<Selection<T>> {
  const t0 = performance.now()
  const mode = opts.mode ?? toolSelectionMode()
  if (mode === "all") return { tools: [...all], mode, ms: { total: 0 } }
  const since = () => Math.round(performance.now() - t0)
  const loadFrom = opts.vectors ? undefined : toolVectorsCached(all, opts.tenant) ? ("memory" as const) : ("db" as const)
  let loadMs: number | undefined
  const vectors = (opts.vectors ? opts.vectors(all) : toolVectors(all, opts.embed, opts.tenant)).then((v) => ((loadMs = since()), v))
  const q = opts.queryEmbed ?? startQueryEmbed(() => opts.embed([question], "RETRIEVAL_QUERY", opts.userId).then((v) => v[0]))
  const work = Promise.all([vectors, q.vector])
  const stages = (): SelectionMs => ({
    total: since(),
    ...(q.ms() !== undefined ? { embed: q.ms() } : {}),
    ...(loadMs !== undefined ? { load: loadMs } : {}),
    ...(loadFrom ? { loadFrom } : {}),
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<"timeout">((r) => (timer = setTimeout(() => r("timeout"), opts.budgetMs ?? SELECT_BUDGET_MS)))
  try {
    const r = await Promise.race([work, late])
    if (r === "timeout") {
      const at = stages()
      // 끝까지 간 시간은 로그로 남긴다(응답 meta 에는 시간 초과 때까지 끝난 단계만 있다)
      work.then(
        () => console.info("[ask-tools] 시간 초과 뒤 준비 끝", { ...at, embedDone: q.ms(), loadDone: loadMs, loadFrom }),
        () => undefined
      )
      return { tools: [...all], mode, fallback: "timeout", ms: at }
    }
    const [vecs, qv] = r
    const r0 = performance.now()
    const ranking = rankTools(qv, vecs, all.map((t) => t.name))
    const rank = Math.round(performance.now() - r0)
    return { tools: pickRouteTools(all, opts.core ?? coreSet(), ranking), mode, ms: { ...stages(), rank } }
  } catch (e) {
    console.error("[ask-tools] 도구 고르기 실패 — 전부 싣는다", (e as Error).message)
    return { tools: [...all], mode, fallback: "embed_failed", ms: stages() }
  } finally {
    clearTimeout(timer)
  }
}
