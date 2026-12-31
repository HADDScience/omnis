// 업무 완료 시각(Task.completedAt) — 상태를 바꾸는 모든 길이 이 함수로 값을 정한다. 시험: lib/task-completion.test.ts
//
// - 완료가 아니던 업무를 완료로 바꾸면 그 시각
// - 이미 완료인 업무를 다시 완료로 저장하면 그대로(처음 완료한 시각을 지키려고)
// - 완료가 아닌 상태로 바꾸면 비운다
// - 상태를 건드리지 않으면 아무것도 바꾸지 않는다
import type { Prisma, TaskStatus } from "@/generated/prisma/client"

export function completionPatch(
  before: TaskStatus | string | null | undefined,
  after: TaskStatus | string | null | undefined,
  at: Date = new Date(),
): { completedAt?: Date | null } {
  if (!after) return {}
  if (after === "DONE") return before === "DONE" ? {} : { completedAt: at }
  return { completedAt: null }
}

/** 상태와 함께 바뀌는 값 — 완료 시 workEnd, 진행 중이면 workStart. 완료 시각은 completionPatch 가 정한다 */
export function statusPatch(before: TaskStatus | null, status: TaskStatus, at: Date = new Date()) {
  return {
    status,
    ...(status === "DONE" ? { workEnd: at } : {}),
    ...(status === "IN_PROGRESS" ? { workStart: at } : {}),
    ...completionPatch(before, status, at),
  } satisfies Prisma.TaskUncheckedUpdateManyInput
}

const pad = (n: number) => String(n).padStart(2, "0")

/** 「12/15 14:20」 — 서울 시각, 올해가 아니면 「2025/12/15 14:20」 */
export function formatCompletedAt(iso: string | Date, now: Date = new Date()): string {
  const kst = (d: Date) => new Date(d.getTime() + 9 * 60 * 60 * 1000)
  const d = kst(typeof iso === "string" ? new Date(iso) : iso)
  const y = d.getUTCFullYear()
  const md = `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
  return y === kst(now).getUTCFullYear() ? md : `${y}/${md}`
}
