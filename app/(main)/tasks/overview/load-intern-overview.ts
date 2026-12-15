import { prisma } from "@/lib/db"
import { pendingActionWhere } from "@/lib/notification-snooze"
import { scopedPathLabels } from "@/lib/task-tree"
import type { InternScope } from "@/lib/access/principal"
import { stalledOf } from "./load-overview"

/**
 * 인턴 「업무」 탭 — 직원 화면(loadTasksOverview)과 같은 모양을 범위(맡은 업무와 그 하위) 안에서만 만든다.
 *
 * 회사 전체 업무를 읽은 뒤 화면에서 거르지 않는다 — 범위 밖 업무가 한 줄도 브라우저로 가지 않게 DB 에서부터 자른다.
 * 프로젝트 · 제품 이름은 읽지 않고(회사 전체 목록이다), 사람별 통계 · 가점/과제 카드도 만들지 않는다.
 * 위계는 상세 빵부스러기와 같은 꼴(A › B)로, 범위 안 상위만 이어 붙인다.
 */
export async function loadInternTasksOverview(scope: InternScope) {
  const now = new Date()
  const ids = [...scope.taskIds]
  const [rows, pendingActions] = ids.length
    ? await Promise.all([
        prisma.task.findMany({
          where: { id: { in: ids }, archived: false },
          select: {
            id: true,
            name: true,
            slug: true,
            status: true,
            priority: true,
            deadline: true,
            completedAt: true,
            updatedAt: true,
            instructorId: true,
            parentTaskId: true,
            assignees: { select: { user: { select: { id: true, name: true } } } },
            checklists: { select: { done: true } },
          },
          orderBy: { updatedAt: "desc" },
        }),
        prisma.notification.findMany({
          where: { ...pendingActionWhere(now), actionType: { in: ["accept_task", "confirm_done"] }, entityId: { in: ids } },
          select: { entityId: true, actionType: true, createdAt: true },
          orderBy: { createdAt: "asc" },
        }),
      ])
    : [[], []]

  const paths = scopedPathLabels(rows)
  // 직원 화면과 같은 줄 모양 — 프로젝트는 비워 둔다
  const allTasks = rows.map((t) => ({
    ...t,
    // 범위 밖 상위의 id 는 브라우저로 보내지 않는다
    parentTaskId: t.parentTaskId && scope.taskIds.has(t.parentTaskId) ? t.parentTaskId : null,
    productId: null as string | null,
    project: null as { id: string; name: string; product: { id: string; name: string; color: string | null } | null } | null,
    parentPath: paths.get(t.id) ?? null,
  }))
  const { stalledGroups, stalledIds } = stalledOf(allTasks, pendingActions, now)
  return { now, allTasks, stalledGroups, stalledIds }
}
