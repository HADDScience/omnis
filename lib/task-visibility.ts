// 업무 공개 범위 — 누가 업무 카드 · 업무방 대화 · 첨부를 보는가. 판정은 이 파일 한 곳이다(2026-12-28).
//
//   PUBLIC  (기본) 직원 누구나. 인턴은 범위 안 업무만(lib/access/principal.ts)
//   MEMBERS 「참여자만」 — 지시자 · 담당자만. 관리자도 참여자가 아니면 보지 않는다
//
// 기본 클라이언트(lib/db.ts prisma)는 업무를 읽을 때 PUBLIC 만 본다. 참여자에게 「참여자만」 업무를 보여 줄 자리는
// prismaAll 에 taskVisibleWhere(userId) 를 붙여 읽는다. 글 · 파일은 lib/chat-rooms.ts · lib/file-access.ts 가 같은 규칙을 쓴다.
// 업무방 참여자(ChatRoomMember, kind TASK)는 읽기 권한이 아니라 알림 · 안 읽은 수 · 방 목록에 쓴다.
import type { Prisma } from "@/generated/prisma/client"

export type TaskVisibility = "PUBLIC" | "MEMBERS"

/** 업무의 참여자 — 지시자 · 담당자 */
export function taskParticipantWhere(userId: string) {
  return { OR: [{ instructorId: userId }, { assignees: { some: { userId } } }] } satisfies Prisma.TaskWhereInput
}

/** 이 사람이 볼 수 있는 업무 — 공개이거나 참여자. 인턴 범위는 부르는 쪽이 따로 건다 */
export function taskVisibleWhere(userId: string) {
  return { OR: [{ visibility: "PUBLIC" as const }, taskParticipantWhere(userId)] } satisfies Prisma.TaskWhereInput
}

/** 「참여자만」 업무 가운데 이 사람이 참여자가 아닌 것 — 글 · 파일을 거를 때 NOT 으로 쓴다 */
export function taskHiddenWhere(userId: string) {
  return { visibility: "MEMBERS" as const, NOT: taskParticipantWhere(userId) } satisfies Prisma.TaskWhereInput
}

export interface TaskAccessRow {
  visibility: TaskVisibility
  instructorId: string
  assignees: { userId: string }[]
}

export const TASK_ACCESS_SELECT = { visibility: true, instructorId: true, assignees: { select: { userId: true } } } as const

export const isTaskParticipant = (t: Pick<TaskAccessRow, "instructorId" | "assignees">, userId: string) =>
  t.instructorId === userId || t.assignees.some((a) => a.userId === userId)

/** 순수 판정 — taskVisibleWhere 와 같은 규칙 */
export const canSeeTask = (t: TaskAccessRow, userId: string) => t.visibility === "PUBLIC" || isTaskParticipant(t, userId)

/** 이 업무 사람들(지시자 · 담당자) id */
export const taskParticipantIds = (t: Pick<TaskAccessRow, "instructorId" | "assignees">) => [...new Set([t.instructorId, ...t.assignees.map((a) => a.userId)])]
