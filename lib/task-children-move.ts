// 보드에서 상위 업무를 옮길 때 하위 업무도 같이 옮길지 — 옮길 대상을 가르는 순수 판정과 사람별 선택. 시험: lib/task-children-move.test.ts
// DB 를 읽고 쓰는 쪽은 lib/task-children-move-server.ts
import { z } from "zod"

/** 이 사람의 선택 — ask 매번 묻기(기본) · with 함께 옮기기 · only 이 업무만 */
export const CHILDREN_MOVES = ["ask", "with", "only"] as const
export type ChildrenMove = (typeof CHILDREN_MOVES)[number]
export const CHILDREN_MOVE_LABEL: Record<ChildrenMove, string> = { ask: "매번 묻기", with: "함께 옮기기", only: "이 업무만" }

/** User.workspaceLayout 의 칸 이름 — PATCH /api/workspace-layout 으로 이 칸만 합친다(lib/nav-collapse.ts) */
export const CHILDREN_MOVE_KEY = "boardMoveChildren"

/** 저장된 레이아웃 → 선택. 값이 없거나 이상하면 매번 묻기 */
export function childrenMoveFrom(layout: unknown): ChildrenMove {
  if (!layout || typeof layout !== "object" || Array.isArray(layout)) return "ask"
  const v = (layout as Record<string, unknown>)[CHILDREN_MOVE_KEY]
  return CHILDREN_MOVES.includes(v as ChildrenMove) ? (v as ChildrenMove) : "ask"
}

/** PATCH /api/tasks/[id] 가 status 와 함께 받는 값. 없으면 이 업무만 옮긴다 */
export const ChildrenMoveSchema = z.enum(CHILDREN_MOVES)

/** 「함께 옮길까요」 — 서버가 아직 아무것도 바꾸지 않고 돌려주는 물음 */
export interface ChildrenAsk {
  /** 실제로 옮길 하위 업무 */
  ids: string[]
  /** 권한이 없어 빠지는 하위 업무 수. 이름 · id 는 내보내지 않는다 */
  blocked: number
}

export interface ChildRow {
  id: string
  status: string
  archived: boolean
  /** 이 사람이 이 업무의 상태를 바꿀 수 있나 */
  allowed: boolean
}

/** 옮겨도 되는 상태인가 — 이미 그 상태이거나 끝난 업무는 건드리지 않는다 */
export const movesTo = (from: string, to: string) => from !== to && from !== "DONE"

/** 하위 업무(모든 단계) 가운데 옮길 것과, 권한이 없어 빠지는 수 */
export function planChildren(rows: readonly ChildRow[], to: string): ChildrenAsk {
  const due = rows.filter((r) => !r.archived && movesTo(r.status, to))
  return { ids: due.filter((r) => r.allowed).map((r) => r.id), blocked: due.filter((r) => !r.allowed).length }
}

/** 「리뷰로」 · 「진행 중으로」 — 받침이 없거나 ㄹ 이면 「로」 */
export function toStatus(label: string): string {
  const code = label.charCodeAt(label.length - 1) - 0xac00
  const last = code >= 0 && code < 11172 ? code % 28 : 0
  return `${label}${last === 0 || last === 8 ? "로" : "으로"}`
}
