// 업무 위계 — 업무 아래에 업무를 둔다(P1 → A → B → C → D, 깊이 제한 없음). 2026-12-10 정우창 결정.
//
// 고리는 만들지 않는다 — 자기 자신이나 자기 하위 업무 아래로는 옮길 수 없다.
// 인턴은 자기 뿌리(D)와 그 하위만 본다(lib/access/principal.ts). 그래서 빵부스러기도 범위 안 조상부터 시작한다.
import { prisma } from "@/lib/db"
import type { Prisma } from "@/generated/prisma/client"

export interface TaskRef {
  id: string
  name: string
  slug: string
}

export interface TaskChild extends TaskRef {
  status: string
  assignees: string[]
}

/** 위로 따라갈 최대 깊이 — 혹시 고리가 남아 있어도 질의가 끝나게 */
const MAX_DEPTH = 64

export const CYCLE_ERROR = "자기 하위 업무 아래로는 옮길 수 없습니다"
export const SELF_PARENT_ERROR = "자기 자신 아래로는 옮길 수 없습니다"

/** 순수 판정 — taskId 를 newParentId 아래로 옮기면 고리가 생기나. parentOf 는 id → 상위 id */
export function wouldCreateCycle(
  taskId: string,
  newParentId: string | null,
  parentOf: (id: string) => string | null | undefined,
): boolean {
  if (!newParentId) return false
  const seen = new Set<string>()
  let cur: string | null | undefined = newParentId
  while (cur) {
    if (cur === taskId) return true
    // 이미 고리가 있는 자료라도 멈춘다
    if (seen.has(cur)) return true
    seen.add(cur)
    cur = parentOf(cur)
  }
  return false
}

/**
 * 빵부스러기 — 위에서부터 바로 위까지. 범위(인턴)가 있으면 끝에서부터 범위 안인 것만 이어 남긴다.
 * 그래서 인턴에게는 자기 뿌리(D)부터 보이고, 그 위(A·B·C)는 이름도 나오지 않는다.
 */
export function breadcrumbFor<T extends { id: string }>(
  ancestors: readonly T[],
  scope?: { taskIds: ReadonlySet<string> } | null,
): T[] {
  if (!scope) return [...ancestors]
  const kept: T[] = []
  for (let i = ancestors.length - 1; i >= 0; i--) {
    if (!scope.taskIds.has(ancestors[i].id)) break
    kept.unshift(ancestors[i])
  }
  return kept
}

/**
 * 인턴이 업무를 옮겨도 되나 — 순수 판정. 옮길 업무와 새 상위가 모두 범위 안이어야 한다.
 * 맨 위로 빼는 것은 자기가 지시자 · 담당인 업무만 — 아니면 범위 밖으로 사라진다.
 */
export function internMoveError(args: {
  scope: { taskIds: ReadonlySet<string> }
  taskId: string
  parentId: string | null
  ownsTask: boolean
}): string | null {
  const { scope, taskId, parentId, ownsTask } = args
  if (!scope.taskIds.has(taskId)) return "업무를 찾을 수 없습니다"
  if (parentId === null) return ownsTask ? null : "맡은 업무가 아니어서 맨 위로 옮길 수 없습니다"
  if (!scope.taskIds.has(parentId)) return "상위 업무를 찾을 수 없습니다"
  return null
}

type Db = Prisma.TransactionClient | typeof prisma

/** 조상 — 맨 위부터 바로 위까지(id · 이름 · 슬러그) */
export async function ancestorsOf(taskId: string, db: Db = prisma): Promise<TaskRef[]> {
  const rows = await db.$queryRaw<(TaskRef & { depth: number })[]>`
    WITH RECURSIVE up AS (
      SELECT p."id", p."name", p."slug", p."parentTaskId", 1 AS depth
        FROM "Task" c JOIN "Task" p ON p."id" = c."parentTaskId"
       WHERE c."id" = ${taskId}
      UNION ALL
      SELECT p."id", p."name", p."slug", p."parentTaskId", up.depth + 1
        FROM "Task" p JOIN up ON p."id" = up."parentTaskId"
       WHERE up.depth < ${MAX_DEPTH}
    )
    SELECT "id", "name", "slug", depth FROM up ORDER BY depth DESC
  `
  return rows.map((r) => ({ id: r.id, name: r.name, slug: r.slug }))
}

/** 바로 아래 업무 — 보관한 것은 뺀다 */
export async function childrenOf(taskId: string, db: Db = prisma): Promise<TaskChild[]> {
  const rows = await db.task.findMany({
    where: { parentTaskId: taskId, archived: false },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      assignees: { select: { user: { select: { name: true } } } },
    },
  })
  return rows.map((r) => ({ id: r.id, name: r.name, slug: r.slug, status: r.status, assignees: r.assignees.map((a) => a.user.name) }))
}

export type SetParentResult =
  | { ok: true; parentTaskId: string | null }
  | { ok: false; status: 400 | 404; error: string }

/**
 * 상위 업무 바꾸기(null 이면 맨 위로). 존재 · 고리 판정과 저장을 한 트랜잭션에서 한다 —
 * 두 사람이 동시에 서로를 상대 아래로 옮겨도 고리가 생기지 않게 Serializable 로 돈다.
 */
export async function setParent(taskId: string, parentId: string | null): Promise<SetParentResult> {
  if (parentId === taskId) return { ok: false, status: 400, error: SELF_PARENT_ERROR }
  return prisma.$transaction(
    async (tx) => {
      const task = await tx.task.findUnique({ where: { id: taskId }, select: { id: true, parentTaskId: true } })
      if (!task) return { ok: false, status: 404, error: "업무를 찾을 수 없습니다" } as const
      if (parentId) {
        const parent = await tx.task.findUnique({ where: { id: parentId }, select: { id: true } })
        if (!parent) return { ok: false, status: 400, error: "상위 업무를 찾을 수 없습니다" } as const
        const above = await ancestorsOf(parentId, tx)
        if (above.some((a) => a.id === taskId)) return { ok: false, status: 400, error: CYCLE_ERROR } as const
      }
      if (task.parentTaskId !== parentId) {
        await tx.task.update({ where: { id: taskId }, data: { parentTaskId: parentId } })
      }
      return { ok: true, parentTaskId: parentId } as const
    },
    { isolationLevel: "Serializable" },
  )
}

/**
 * 목록 카드의 위치 줄 — 업무마다 범위 안 상위들의 이름을 위에서부터 「›」 로 잇는다(상세 빵부스러기와 같은 꼴).
 * 상위가 범위 밖(또는 받은 줄에 없음)이면 거기서 끊는다 — 그 위 이름은 만들지 않는다. 뿌리는 null.
 */
export function scopedPathLabels(rows: readonly { id: string; name: string; parentTaskId: string | null }[]): Map<string, string | null> {
  const byId = new Map(rows.map((r) => [r.id, r]))
  const out = new Map<string, string | null>()
  for (const r of rows) {
    const names: string[] = []
    const seen = new Set([r.id])
    let p = r.parentTaskId ? byId.get(r.parentTaskId) : undefined
    while (p && !seen.has(p.id)) {
      seen.add(p.id)
      names.unshift(p.name)
      p = p.parentTaskId ? byId.get(p.parentTaskId) : undefined
    }
    out.set(r.id, names.length ? names.join(" › ") : null)
  }
  return out
}

/** 인턴이 업무를 만들 때 — 상위는 반드시 범위 안 업무. 상위 없이 만들면 범위 밖 뿌리가 생긴다 */
export function internCreateParentError(scope: { taskIds: ReadonlySet<string> }, parentTaskId: string | null): string | null {
  if (!parentTaskId) return "상위 업무를 골라야 합니다 — 맡은 업무의 하위로만 만들 수 있습니다"
  if (!scope.taskIds.has(parentTaskId)) return "상위 업무를 찾을 수 없습니다"
  return null
}
