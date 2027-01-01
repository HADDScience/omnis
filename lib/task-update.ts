// 업무 수정 — 화면(app/api/tasks/[taskId] PATCH)과 MCP(update_task)가 같은 길을 쓴다.
//
// 라우트에서 그대로 옮겼다(2026-09-14). 완료로 바꾸면 떠 있는 완료 확인 알림을 거두는 것과
// 색인·활동 기록이 여기서 일어난다 — MCP 가 따로 짜면 그중 하나가 조용히 빠진다.
import { syncTaskRoomMembers } from "@/lib/task-room"
import { prisma, prismaAll } from "@/lib/db"
import { createNotification, resolveDoneTaskActions } from "@/lib/notifications"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { syncEmbeddingsSafe } from "@/lib/embeddings"
import { writeActivity } from "@/lib/api"
import { proposeFromTask, proposeFromTaskSafe } from "@/lib/card-proposals"
import { proposeRecordsFromTask, proposeRecordsFromTaskSafe } from "@/lib/record-proposals"
import { recordTaskEvents } from "@/lib/task-events"
import { assignmentTargets } from "@/lib/notify-rules"
import type { TaskEventVia } from "@/lib/schemas/task-event"
import type { Prisma, Priority, TaskStatus } from "@/generated/prisma/client"
import { ACTIVE_MEMBER_WHERE, newlyChosen } from "@/lib/active-members"
import { assigneeDiff } from "@/lib/quick-assign"
import { statusPatch } from "@/lib/task-completion"

export interface UpdateTaskInput {
  status?: TaskStatus
  name?: string
  priority?: Priority
  deadline?: string | null
  archived?: boolean
  background?: string | null
  expectedResult?: string | null
  projectId?: string | null
  productId?: string | null
  workStart?: string
  /** 담당자 전체 교체. 생성 때만 정해지던 값이라 틀리면 DB 를 직접 고쳐야 했다(2026-09-16). */
  assigneeIds?: string[]
  instructorId?: string
}

export const TASK_STATUSES: readonly string[] = ["TODO", "IN_PROGRESS", "REVIEW", "DONE"]

const TASK_INCLUDE = {
  assignees: { select: { user: { select: { id: true, name: true } } } },
  instructor: { select: { id: true, name: true } },
  checklists: true,
} satisfies Prisma.TaskInclude

export type UpdatedTask = Prisma.TaskGetPayload<{ include: typeof TASK_INCLUDE }>

/** 완료로 바뀐 업무의 떠 있는 「완료로 표시할까요?」 · 업무 수락을 거둔다 */
export const afterTaskDone = (taskId: string) => resolveDoneTaskActions(taskId)

/**
 * 상태만 바꾼 뒤에 딸린 일 — updateTask 가 상태를 바꿀 때 하는 것과 같다(색인 · 활동 기록, 완료면 지식 · 연혁 제안).
 * 여러 업무를 한 번에 옮길 때(lib/task-children-move-server.ts) 끝날 때까지 기다릴 수 있게 따로 둔다
 */
export async function afterStatusSaved(taskId: string, userId: string, status: TaskStatus): Promise<void> {
  await syncEmbeddingsSafe("TASK", taskId, userId)
  const task = await prismaAll.task.findUnique({ where: { id: taskId }, select: { name: true } })
  if (task) await writeActivity({ userId, action: "task.updated", entity: "TASK", entityId: taskId, title: `업무 수정: ${task.name}`, metadata: { status } })
  if (status !== "DONE") return
  await proposeFromTask(taskId, { trigger: "task_done", userId }).catch((err) => console.error("[card-proposals] 제안 실패", { taskId, err }))
  await proposeRecordsFromTask(taskId, { userId }).catch((err) => console.error("[record-proposals] 업무 제안 실패", { taskId, err }))
}

export async function updateTask(
  taskId: string,
  userId: string,
  body: UpdateTaskInput,
  via: TaskEventVia = "web"
): Promise<{ error: string } | { task: UpdatedTask }> {
  // categoryId는 #12에서 폐기 (UI/AI 미사용). DB 컬럼은 Phase 4 drop 예정.
  const { status, name, priority, deadline, archived, background, expectedResult, projectId, productId, assigneeIds, instructorId } = body

  if (status !== undefined && !TASK_STATUSES.includes(status)) {
    return { error: `지원하지 않는 상태 값: ${status}` }
  }

  const data: Prisma.TaskUncheckedUpdateInput = {}
  if (name !== undefined) data.name = name
  if (priority !== undefined) data.priority = priority
  if (deadline !== undefined) data.deadline = deadline ? new Date(deadline) : null
  if (archived !== undefined) data.archived = archived
  if (background !== undefined) data.background = background
  if (expectedResult !== undefined) data.expectedResult = expectedResult
  if (projectId !== undefined) data.projectId = projectId
  if (productId !== undefined) data.productId = productId

  // 바꾸기 전 값 — 변경 이력(TaskEvent)이 「무엇에서 무엇으로」를 남기려면 먼저 읽어야 한다
  // 부르는 쪽(화면 PATCH · MCP update_task)이 업무를 볼 수 있는지 이미 확인했다 — 「참여자만」 업무도 고친다
  const before = await prismaAll.task.findUnique({
    where: { id: taskId },
    select: { status: true, deadline: true, archived: true, instructorId: true, assignees: { select: { userId: true } } },
  })
  if (!before) return { error: "업무를 찾을 수 없습니다" }

  // 사람 바꾸기 — 지시자와 담당자를 반대로 넣어도 고칠 길이 없었다(2026-09-16).
  // 요청은 담당자 전체 목록 하나다(화면 · MCP 가 한 가지 모양만 보낸다). 저장은 이전과의 차이만 — 아래 assigneeDiff.
  let nextAssigneeIds: string[] = []
  const previousAssigneeIds = before.assignees.map((a) => a.userId)

  if (assigneeIds !== undefined) {
    // 🤖 시스템 계정은 사람이 아니다 — 담당자 후보에서 뺀다(구조화 AI 와 같은 규칙).
    nextAssigneeIds = [...new Set(assigneeIds)].filter((id) => id !== SYSTEM_USER_ID)
    if (nextAssigneeIds.length === 0) return { error: "담당자는 최소 1명이 필요합니다" }
    // 새로 고른 사람만 재직을 본다 — 이미 담당인 퇴사자를 남긴 채 다른 칸을 고쳐도 막히지 않게
    const added = newlyChosen(nextAssigneeIds, previousAssigneeIds)
    const found = await prisma.user.count({ where: { id: { in: added }, ...ACTIVE_MEMBER_WHERE } })
    if (found !== added.length) return { error: "담당자 중에 없거나 재직 중이 아닌 사람이 있습니다" }
    // 차이만 반영한다 — 남는 사람의 행(assignedAt)은 그대로 둔다. 통째로 지우고 다시 만들면 언제 맡았는지가 저장할 때마다 지워졌다
    const diff = assigneeDiff(previousAssigneeIds, nextAssigneeIds)
    if (diff.added.length || diff.removed.length) {
      data.assignees = {
        ...(diff.removed.length ? { deleteMany: { userId: { in: diff.removed } } } : {}),
        ...(diff.added.length ? { create: diff.added.map((userId) => ({ userId })) } : {}),
      }
    }
  }

  if (instructorId !== undefined) {
    if (instructorId === SYSTEM_USER_ID) return { error: "시스템 계정은 지시자가 될 수 없습니다" }
    // 지시자가 퇴사했어도 그대로 두면 저장된다 — 화면은 담당과 지시자를 늘 함께 보낸다
    if (instructorId !== before.instructorId) {
      const found = await prisma.user.count({ where: { id: instructorId, ...ACTIVE_MEMBER_WHERE } })
      if (found === 0) return { error: "없거나 재직 중이 아닌 사람을 지시자로 지정했습니다" }
    }
    data.instructorId = instructorId
  }

  // 완료 시 workEnd 설정 · 완료 시각은 완료가 아니던 것을 완료로 바꿀 때만 적고, 풀면 비운다
  if (status !== undefined) Object.assign(data, statusPatch(before.status, status))
  if (body.workStart) delete data.workStart

  const task = await prisma.task.update({
    where: { id: taskId },
    data,
    include: TASK_INCLUDE,
  })
  // 업무방 참여자(알림 · 안 읽은 수)를 지시 · 담당과 맞춘다 — 업무방이 아직 없는 옛 업무는 건너뛴다(lib/task-room.ts)
  if (data.assignees || data.instructorId) await syncTaskRoomMembers(task.id)

  await recordTaskEvents(task.id, userId, via, [
    { field: "status", before: before.status, after: task.status },
    { field: "deadline", before: before.deadline, after: task.deadline },
    { field: "archived", before: before.archived, after: task.archived },
    { field: "assignees", before: previousAssigneeIds, after: task.assignees.map((a) => a.user.id) },
  ])

  // 담당자가 알림을 거치지 않고 상세에서 바로 완료했다면, 떠 있는 "완료로 표시할까요?"와 업무 수락을 거둔다.
  // 그러지 않으면 이미 끝난 업무를 알림이 계속 재촉한다.
  if (status === "DONE") {
    await afterTaskDone(taskId)
    // 업무가 끝나면 그 대화에서 회사 지식을 뽑아 카드 갱신을 제안한다 (실패해도 완료는 그대로).
    // 화면과 MCP(update_task)가 모두 여기를 지난다.
    proposeFromTaskSafe(taskId, { trigger: "task_done", userId })
    // 같은 자리에서 연혁 후보도 찾는다 — 수상 · 선정 · 협약은 대개 업무 대화 끝에 확정된다
    proposeRecordsFromTaskSafe(taskId, { userId })
  }

  // 새로 담당이 된 사람에게만 알린다 — 빠진 사람에게 "당신은 빠졌다"를 보내지 않는다.
  // 생성 때와 같은 accept_task 알림이라, 받은 사람이 수락할 때까지 남는다.
  if (assigneeIds !== undefined) {
    const added = assignmentTargets({ previous: previousAssigneeIds, next: nextAssigneeIds, actorId: userId, systemUserId: SYSTEM_USER_ID })
    if (added.length > 0) {
      const actor = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } })
      for (const id of added) {
        await createNotification(
          id,
          "task_assigned",
          `새 업무: ${task.name}`,
          `${actor?.name ?? "누군가"}님이 담당자로 지정했습니다.`,
          task.id,
          "accept_task"
        )
      }
    }
  }

  // archived 처리 시 syncEmbeddings가 임베딩을 삭제, 그 외에는 갱신
  await syncEmbeddingsSafe("TASK", taskId, userId)
  await writeActivity({
    userId,
    action: "task.updated",
    entity: "TASK",
    entityId: task.id,
    title: `업무 수정: ${task.name}`,
    metadata: {
      status: task.status,
      // 사람이 바뀐 것은 나중에 "누가 언제 바꿨나"를 묻게 된다 — 기록에 남긴다
      ...(assigneeIds !== undefined ? { assigneeIds: nextAssigneeIds } : {}),
      ...(instructorId !== undefined ? { instructorId } : {}),
    },
  })

  return { task }
}
