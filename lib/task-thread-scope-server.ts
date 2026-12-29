// 상위 업무 스레드의 하위 업무 모음 — DB 로 묻는 쪽. 규칙은 lib/task-thread-scope.ts
import { prismaAll } from "@/lib/db"
import { principalFor } from "@/lib/access/principal"
import { collectThreadTasks, type ThreadTaskScope } from "@/lib/task-thread-scope"

/**
 * 이 업무 스레드에 함께 보일 업무 id(뿌리 + 읽을 수 있는 하위 · 손자 …). 뿌리를 볼 수 있는지는 부르는 쪽이 먼저 본다.
 * 「참여자만」 업무도 읽어야 하므로 prismaAll 로 묻고, 거르기는 collectThreadTasks 가 canSeeTask + 인턴 범위로 한다.
 */
export async function threadTaskScope(taskId: string, userId: string): Promise<ThreadTaskScope> {
  const principal = await principalFor(userId)
  const viewer =
    principal.kind === "none" ? null : { userId, internTaskIds: principal.kind === "intern" ? principal.scope.taskIds : null }
  return collectThreadTasks(taskId, viewer, (parentIds) =>
    prismaAll.task.findMany({
      where: { parentTaskId: { in: parentIds } },
      select: {
        id: true,
        name: true,
        slug: true,
        parentTaskId: true,
        visibility: true,
        instructorId: true,
        assignees: { select: { userId: true } },
      },
    }),
  )
}
