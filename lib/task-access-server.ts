// 업무 공개 범위 — DB 를 읽는 쪽. 규칙은 lib/task-visibility.ts
import { prismaAll } from "@/lib/db"
import { taskVisibleWhere } from "@/lib/task-visibility"

/** 이 사람이 이 업무를 볼 수 있는가(공개이거나 참여자). 없는 업무와 못 보는 업무를 가르지 않는다. 인턴 범위는 부르는 쪽이 따로 본다 */
export async function canReadTaskId(taskId: string, userId: string): Promise<boolean> {
  return (await prismaAll.task.count({ where: { id: taskId, ...taskVisibleWhere(userId) } })) > 0
}
