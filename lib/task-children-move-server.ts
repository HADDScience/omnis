// 상위 업무와 하위 업무의 상태를 한 번에 옮긴다 — DB 를 읽고 쓰는 쪽. 대상 판정은 lib/task-children-move.ts
//
// 상태 · 변경 이력은 한 트랜잭션이라 일부만 바뀌는 일이 없다. 하위 업무를 잠근 뒤 상태와 권한을 다시 읽는다 —
// 물음을 띄운 사이 누가 끝낸 업무를 되돌리지 않게. 상태를 바꾸는 것만으로는 사람에게 알림이 가지 않는다(lib/task-update.ts 와 같다).
import { prismaAll } from "@/lib/db"
import type { Prisma, TaskStatus } from "@/generated/prisma/client"
import type { InternScope } from "@/lib/access/principal"
import { planChildren, type ChildRow, type ChildrenAsk } from "@/lib/task-children-move"
import { recordTaskEvents } from "@/lib/task-events"
import { statusPatch } from "@/lib/task-completion"
import { afterStatusSaved, afterTaskDone } from "@/lib/task-update"

type Db = Prisma.TransactionClient | typeof prismaAll

/** 누가 옮기나 — 인턴이면 범위 안 업무만 */
export interface Mover {
  userId: string
  intern: InternScope | null
}

/** 모든 단계의 하위 업무(UNION 이라 고리가 있어도 끝난다). 권한은 업무마다 본다 — 공개이거나 참여자(lib/task-visibility.ts), 인턴은 범위 안 */
async function childRows(taskId: string, { userId, intern }: Mover, db: Db): Promise<ChildRow[]> {
  const rows = await db.$queryRaw<{ id: string; status: string; archived: boolean; visible: boolean }[]>`
    WITH RECURSIVE down AS (
      SELECT c."id" FROM "Task" c WHERE c."parentTaskId" = ${taskId}
      UNION
      SELECT c."id" FROM "Task" c JOIN down ON c."parentTaskId" = down."id"
    )
    SELECT t."id", t."status"::text AS "status", t."archived",
           (t."visibility" = 'PUBLIC' OR t."instructorId" = ${userId}
             OR EXISTS (SELECT 1 FROM "TaskAssignee" a WHERE a."taskId" = t."id" AND a."userId" = ${userId})) AS "visible"
      FROM "Task" t JOIN down ON down."id" = t."id"
     WHERE t."id" <> ${taskId}
     ORDER BY t."id"`
  return rows.map((r) => ({ id: r.id, status: r.status, archived: r.archived, allowed: r.visible && (!intern || intern.taskIds.has(r.id)) }))
}

/** 같이 옮길 하위 업무 — 아무것도 바꾸지 않는다 */
export async function askChildren(taskId: string, to: TaskStatus, mover: Mover): Promise<ChildrenAsk> {
  return planChildren(await childRows(taskId, mover, prismaAll), to)
}

/** 상위 업무 하나와 옮길 수 있는 하위 업무를 모두 to 로. 부르는 쪽이 상위 업무의 권한을 이미 확인했다 */
export async function moveWithChildren(taskId: string, to: TaskStatus, mover: Mover): Promise<{ movedIds: string[]; background: () => Promise<void> }> {
  const at = new Date()
  const movedIds = await prismaAll.$transaction(
    async (tx) => {
      const lock = [taskId, ...(await childRows(taskId, mover, tx)).map((r) => r.id)]
      await tx.$queryRaw`SELECT "id" FROM "Task" WHERE "id" = ANY(${lock}) ORDER BY "id" FOR UPDATE`
      // 잠근 것만 본다 — 잠그는 사이 새로 매달린 업무는 이번에 옮기지 않는다
      const rows = (await childRows(taskId, mover, tx)).filter((r) => lock.includes(r.id))
      const { ids } = planChildren(rows, to)
      const parent = await tx.task.findUniqueOrThrow({ where: { id: taskId }, select: { status: true } })

      await tx.task.update({ where: { id: taskId }, data: statusPatch(parent.status, to, at) })
      // 옮길 하위 업무는 끝나지 않았고 to 도 아니다(planChildren) — 바뀌는 값이 모두 같다
      if (ids.length) await tx.task.updateMany({ where: { id: { in: ids } }, data: statusPatch(null, to, at) })

      const before = new Map(rows.map((r) => [r.id, r.status]))
      await recordTaskEvents(taskId, mover.userId, "web", [{ field: "status", before: parent.status, after: to }], tx)
      for (const id of ids) await recordTaskEvents(id, mover.userId, "web", [{ field: "status", before: before.get(id), after: to }], tx)
      return ids
    },
    { timeout: 20_000 },
  )

  const all = [taskId, ...movedIds]
  // 끝난 업무의 「완료로 표시할까요?」 · 업무 수락은 응답 전에 거둔다
  if (to === "DONE") await inTurns(all, 4, (id) => afterTaskDone(id))
  return {
    movedIds,
    // 색인 · 활동 기록 · 지식 제안은 업무 수만큼 늘어난다 — 응답 뒤에 몇 개씩 돌린다
    background: () => inTurns(all, 3, (id) => afterStatusSaved(id, mover.userId, to)),
  }
}

/** 몇 개씩 차례로. 하나가 실패해도 나머지는 한다 */
async function inTurns(ids: readonly string[], size: number, run: (id: string) => Promise<void>) {
  for (let i = 0; i < ids.length; i += size) {
    const done = await Promise.allSettled(ids.slice(i, i + size).map(run))
    for (const r of done) if (r.status === "rejected") console.error("[task-children-move] 뒤처리 실패", r.reason)
  }
}
