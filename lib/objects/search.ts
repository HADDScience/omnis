// 옴니스 코어 조각 검색 준비(P6) — search_knowledge 의 types 를 검사하고, 읽기 직전에 밀린 변경을 조금 처리한다.
// 세 검색 경로(질문 경로 lib/omnis-ask.ts · 앱 AI lib/agent/tools.ts · MCP lib/omnis-mcp.ts)가 같은 함수를 쓴다.
// 계획: mydocs/plans/2026-11-27-ontology-phase1.md §6-3 · §7-2
//
// - types 는 등록한 유형 중 보는 사람이 볼 수 있는 것만 받는다. 못 보는 유형은 없는 유형과 같은 말로 거절한다.
// - 조각의 공개 범위는 검색 SQL 이 거른다(visibility <@ 보는 사람 토큰, lib/embeddings.ts chunkScope).
// - 검색 직전 처리: OBJECT 조각을 읽을 때만, 밀린 ObjectChange 를 최대 50건 · 2초 처리한다(설계 Q3 「daily cron + 검색 직전」).
//   2초를 넘기면 기다리지 않고 검색한다 — 처리는 그대로 이어지고, 남은 것은 다음 검색이나 daily cron 이 한다.
import { OBJECT_TYPES } from "./index"
import { canSeeType, type Viewer } from "./access"
import type { TypeDef } from "./define"

export const PRE_SEARCH_LIMIT = 50
export const PRE_SEARCH_BUDGET_MS = 2000

/** search_knowledge 의 types 칸 설명 — 세 경로의 스키마가 같이 쓴다 */
export const TYPES_PROP = {
  type: "array",
  items: { type: "string" },
  description: "옴니스 코어 유형 키(describe_type) — 주면 그 유형의 대상(연혁 · 국가과제 · 기관 …)도 찾는다. sources 없이 주면 그 유형만",
} as const

export type TypesCheck = { types?: string[]; error?: string }

/** types 입력 검사 — 비었으면 undefined(옴니스 코어 조각을 찾지 않는다) */
export function checkSearchTypes(raw: unknown, viewer: Viewer, types: readonly TypeDef[] = OBJECT_TYPES): TypesCheck {
  if (raw === undefined || raw === null) return {}
  if (!Array.isArray(raw)) return { error: "types 는 유형 키 배열입니다(describe_type)." }
  const keys = [...new Set(raw.map((x) => String(x).trim()).filter(Boolean))]
  if (!keys.length) return {}
  const visible = types.filter((t) => canSeeType(viewer, t))
  const bad = keys.filter((k) => !visible.some((t) => t.key === k))
  if (bad.length) return { error: `「${bad.join(", ")}」 유형이 없습니다. 찾을 수 있는 유형: ${visible.map((t) => t.key).join(", ") || "없음"}` }
  return { types: keys }
}

/** 처리 함수 — 시험이 바꾼다. 기본은 소비기(lib/objects/consumer.ts processObjectChanges) */
type Process = (opts: { limit: number; budgetMs: number }) => Promise<unknown>
const defaultProcess: Process = async (opts) => (await import("./consumer")).processObjectChanges(opts)

/**
 * 검색 직전 처리 — 밀린 변경을 최대 50건 · 2초. 실패해도 검색은 막지 않는다(로그만).
 * 돌려주는 값: 기다렸나(false 면 2초를 넘겨 기다리지 않았다) · 걸린 ms
 */
export async function processBeforeSearch(run: Process = defaultProcess, budgetMs = PRE_SEARCH_BUDGET_MS): Promise<{ waited: boolean; ms: number }> {
  const t0 = Date.now()
  const job = run({ limit: PRE_SEARCH_LIMIT, budgetMs }).catch((e) => console.error("[objects] 검색 직전 처리 실패", (e as Error).message))
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<"late">((r) => (timer = setTimeout(() => r("late"), budgetMs)))
  const r = await Promise.race([job.then(() => "done" as const), late])
  clearTimeout(timer)
  return { waited: r === "done", ms: Date.now() - t0 }
}
