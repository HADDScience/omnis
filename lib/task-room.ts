// 업무방 — 업무마다 하나씩 있는 방(ChatRoom kind TASK, id = 업무 id). 2026-12-28 업무방 분리 2 · 3단계.
//
// 새로 쓰는 업무 글(지시 원문 · 업무 카드 · 업무방 입력창 · MCP post_message(task) · 회의록 · 재구성 🤖)은 이 방에 저장한다.
// 옛 업무 글 · 카톡 이식은 전사방(default-room)에 taskId 로 남아 있고, 업무 스레드 보기는 두 방을 함께 읽는다(lib/chat-rooms.ts roomViewWhere).
// 글에는 taskId 도 함께 채운다(= roomId) — taskId 로 업무 글을 읽는 곳(재구성 · 업무 상세 · get_task)이 그대로 돈다.
//
// 참여자(ChatRoomMember)는 읽기 권한이 아니라 알림 · 안 읽은 수 · 방 목록용이다. 읽기는 업무 공개 범위(lib/task-visibility.ts)가 정한다.
//   via INSTRUCTOR · ASSIGNEE — 업무의 지시자 · 담당자와 맞춘다(syncTaskRoomMembers). 담당이 빠지면 그 행만 지운다
//   via POSTED — 공개 업무에서 참여자가 아닌 사람이 글을 쓰면 들어온다. via INVITED — 초대(화면은 아직 없음)
import type { Prisma } from "@/generated/prisma/client"
import { prismaAll } from "@/lib/db"

type Db = Prisma.TransactionClient | typeof prismaAll

/** 업무방이 없으면 만든다(옛 업무에 처음 쓰는 글). 있으면 그대로 */
export async function ensureTaskRoom(taskId: string, db: Db = prismaAll): Promise<string> {
  const task = await db.task.findUnique({ where: { id: taskId }, select: { id: true, name: true } })
  if (!task) throw new Error(`업무 없음: ${taskId}`)
  await db.chatRoom.upsert({
    where: { id: taskId },
    update: {},
    create: { id: taskId, kind: "TASK", name: task.name },
  })
  await syncTaskRoomMembers(taskId, db)
  return taskId
}

/** 지시자 · 담당자를 업무방 참여자로 맞춘다. 초대 · 글쓰기로 들어온 행은 건드리지 않는다 */
export async function syncTaskRoomMembers(taskId: string, db: Db = prismaAll): Promise<void> {
  const [task, room] = await Promise.all([
    db.task.findUnique({ where: { id: taskId }, select: { instructorId: true, assignees: { select: { userId: true } } } }),
    db.chatRoom.findUnique({ where: { id: taskId }, select: { kind: true, members: { select: { userId: true, via: true } } } }),
  ])
  if (!task || !room || room.kind !== "TASK") return
  const want = new Map<string, "INSTRUCTOR" | "ASSIGNEE">()
  for (const a of task.assignees) want.set(a.userId, "ASSIGNEE")
  want.set(task.instructorId, "INSTRUCTOR")
  const have = new Map(room.members.map((m) => [m.userId, m.via]))
  // 빠진 지시 · 담당 — 자동으로 넣은 행만 지운다
  const gone = room.members.filter((m) => (m.via === "INSTRUCTOR" || m.via === "ASSIGNEE") && !want.has(m.userId)).map((m) => m.userId)
  if (gone.length) await db.chatRoomMember.deleteMany({ where: { roomId: taskId, userId: { in: gone } } })
  for (const [userId, via] of want) {
    const cur = have.get(userId)
    if (cur === via) continue
    if (cur === undefined) await db.chatRoomMember.create({ data: { roomId: taskId, userId, via } })
    // 글쓰기 · 초대로 먼저 들어와 있던 사람이 담당이 되면 자동 행으로 바꾼다(담당이 빠질 때 함께 빠지도록)
    else await db.chatRoomMember.update({ where: { roomId_userId: { roomId: taskId, userId } }, data: { via } })
  }
}

/** 공개 업무에서 참여자가 아닌 사람이 글을 쓰면 참여자로 넣는다(알림 · 안 읽은 수를 받게) */
export async function joinTaskRoomByPosting(taskId: string, userId: string): Promise<void> {
  await prismaAll.chatRoomMember.upsert({
    where: { roomId_userId: { roomId: taskId, userId } },
    update: {},
    create: { roomId: taskId, userId, via: "POSTED" },
  }).catch(() => {})
}
