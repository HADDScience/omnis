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
// - 실패하면 전부 싣는다: 임베딩 호출이 실패하거나 500ms 를 넘으면 all 과 같다. 첫 질문이 도구 임베딩을 만드는 동안에도 그렇다.
// - 캐시: 회사(currentTenant) + 도구 글 해시 + 코드 버전(VERCEL_GIT_COMMIT_SHA)을 키로 모듈 안에 둔다.
import { createHash } from "node:crypto"
import { ASK_CORE_NAMES } from "@/lib/tools/registry"

export type ToolSelection = "all" | "core_search"

export function toolSelectionMode(env: Record<string, string | undefined> = process.env): ToolSelection {
  return env.ASK_TOOL_SELECTION === "core_search" ? "core_search" : "all"
}

/** 검색으로 더 싣는 수 — 핵심 9 + 11 = 20(계획 §7-3) */
export const SEARCH_TOP_N = 11
/** 질문 임베딩 · 도구 벡터 준비에 쓸 시간 — 넘기면 전부 싣는다 */
export const SELECT_BUDGET_MS = 500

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

const vectorCache = new Map<string, Promise<Map<string, number[]>>>()

const TOOL_TYPE_KEY = "tool"
const toolSourceId = (name: string) => `tool:${name}`

/** 도구 벡터 — DB 의 tool 조각에서 읽고, 없거나 설명이 바뀐 것만 임베딩해 넣는다 */
async function loadToolVectors(decls: readonly Decl[], embed: Embed): Promise<Map<string, number[]>> {
  const { prisma } = await import("@/lib/db")
  const rows = await prisma.$queryRaw<{ sourceId: string; contentHash: string; v: string }[]>`
    SELECT "sourceId", "contentHash", "embedding"::text AS v FROM "EmbeddingChunk"
    WHERE "source" = 'OBJECT'::"EmbeddingSource" AND "typeKey" = ${TOOL_TYPE_KEY} AND "embedding" IS NOT NULL`
  const have = new Map(rows.map((r) => [r.sourceId, r]))
  const out = new Map<string, number[]>()
  const stale: Decl[] = []
  for (const d of decls) {
    const r = have.get(toolSourceId(d.name))
    if (r && r.contentHash === textHash(toolText(d))) out.set(d.name, JSON.parse(r.v) as number[])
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

export function toolVectors(decls: readonly Decl[], embed: Embed, tenant: string): Promise<Map<string, number[]>> {
  const key = `${tenant}:${process.env.VERCEL_GIT_COMMIT_SHA ?? "dev"}:${textHash(decls.map(toolText).join("\n"))}`
  let p = vectorCache.get(key)
  if (!p) {
    p = loadToolVectors(decls, embed)
    vectorCache.set(key, p)
    p.catch(() => vectorCache.delete(key))
  }
  return p
}

export interface Selection<T> {
  tools: T[]
  mode: ToolSelection
  /** core_search 인데 전부 실은 까닭 */
  fallback?: "embed_failed" | "timeout"
  ms: number
}

/**
 * 질문 경로가 부른다 — mode 가 all 이면 그대로, core_search 면 핵심 + 상위 N.
 * 질문 임베딩 · 도구 벡터 준비가 실패하거나 budgetMs 를 넘으면 전부 싣는다(준비는 뒤에서 이어져 다음 질문부터 쓴다).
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
    /** 도구 벡터 — 시험이 바꾼다. 기본은 DB 의 tool 조각(toolVectors) */
    vectors?: (decls: readonly T[]) => Promise<ReadonlyMap<string, readonly number[]>>
  }
): Promise<Selection<T>> {
  const t0 = performance.now()
  const mode = opts.mode ?? toolSelectionMode()
  if (mode === "all") return { tools: [...all], mode, ms: 0 }
  const ms = () => Math.round(performance.now() - t0)
  const vectors = opts.vectors ? opts.vectors(all) : toolVectors(all, opts.embed, opts.tenant)
  const work = Promise.all([vectors, opts.embed([question], "RETRIEVAL_QUERY", opts.userId).then((v) => v[0])])
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<"timeout">((r) => (timer = setTimeout(() => r("timeout"), opts.budgetMs ?? SELECT_BUDGET_MS)))
  try {
    const r = await Promise.race([work, late])
    if (r === "timeout") {
      work.catch(() => undefined)
      return { tools: [...all], mode, fallback: "timeout", ms: ms() }
    }
    const [vecs, qv] = r
    const ranking = rankTools(qv, vecs, all.map((t) => t.name))
    return { tools: pickRouteTools(all, opts.core ?? coreSet(), ranking), mode, ms: ms() }
  } catch (e) {
    console.error("[ask-tools] 도구 고르기 실패 — 전부 싣는다", (e as Error).message)
    return { tools: [...all], mode, fallback: "embed_failed", ms: ms() }
  } finally {
    clearTimeout(timer)
  }
}
