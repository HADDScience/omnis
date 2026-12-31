// 업무를 지시한 방 — 지시 글 · 업무 카드를 어디에 올릴지 정하고 올린다(2026-12-30). 화면(POST /api/tasks) · MCP create_task · 반복 업무가 같이 쓴다.
//
// 규칙
//   - 방을 주면(전사방 · 단톡방 · 1:1 · 나와의 대화) 지시 글과 카드는 그 방에 올라간다. 부른 사람이 그 방을 읽을 수 있어야 한다.
//   - 방이 없으면(업무 탭 · 방을 안 준 MCP) 예전처럼 업무방에 올린다.
//   - 단톡방 · 1:1 의 지시 글에는 taskId 를 달지 않는다 — taskId 로 글을 모으는 곳(업무 상세 · 재구성 · 분류 · 인턴 범위)으로 방 안의 말이 새지 않게.
//     카드에는 단다(카드 그림이 업무를 읽는다). 카드 본문은 표식뿐이다.
//   - 방 밖 담당자는 업무방으로 받는다. 업무방 목록은 글이 있는 업무만 보이므로 업무방에도 카드 하나를 둔다(지시 글은 넣지 않는다).
//   - 「참여자만」 업무는 1:1 에서 두 사람이 모두 참여자일 때만 그 방에 올린다. 전사방 · 단톡방이면 업무방에만 — 방의 다른 사람 · 나중에 초대된 사람이 카드를 본다.
import { prisma } from "@/lib/db"
import { queueChatPush } from "@/lib/chat-push"
import { loadPeopleRoom } from "@/lib/chat-people"
import { roomAccess } from "@/lib/chat-rooms"
import { persistMentions } from "@/lib/mentions"
import { queueCollect } from "@/lib/objects/collect"
import type { TaskVisibility } from "@/lib/task-visibility"

export interface TaskOrigin {
  id: string
  kind: "COMPANY" | "DM" | "GROUP"
  name: string
  /** 전사방은 참여자 행이 없어 비어 있다 */
  memberIds: string[]
}

/** 지시할 수 있는 방인가 — 읽을 수 없는 방 · 없는 방 · 옴니스 방 · 업무방은 모두 null(있는지조차 알리지 않는다) */
export async function loadTaskOrigin(roomId: string, userId: string): Promise<TaskOrigin | null> {
  const room = await prisma.chatRoom.findUnique({ where: { id: roomId }, select: { id: true, kind: true, name: true } })
  if (!room) return null
  if (room.kind === "COMPANY") return (await roomAccess(roomId, userId)) === "ok" ? { id: room.id, kind: "COMPANY", name: room.name, memberIds: [] } : null
  if (room.kind !== "DM" && room.kind !== "GROUP") return null
  const people = await loadPeopleRoom(roomId, userId)
  return people ? { id: people.id, kind: people.kind, name: people.title, memberIds: people.members.map((m) => m.id) } : null
}

/** 이 업무의 글을 지시한 방에 올려도 되는가 — 아니면 업무방에 올린다 */
export function canPostInOrigin(origin: Pick<TaskOrigin, "kind" | "memberIds">, visibility: TaskVisibility, participantIds: string[]): boolean {
  if (visibility === "PUBLIC") return true
  return origin.kind === "DM" && origin.memberIds.every((id) => participantIds.includes(id))
}

export interface TaskInstruction {
  task: { id: string; slug: string; visibility: TaskVisibility }
  author: { id: string; name: string }
  assigneeIds: string[]
  /** 지시 글. 비우면 카드만 올린다 */
  text: string | null
  origin: TaskOrigin | null
  /** 방 사람에게 푸시하지 않는다 — 새벽 크론이 만드는 반복 업무 */
  quiet?: boolean
}

/** 지시 글 · 카드를 올린다. 업무방(ensureTaskRoom)은 부르는 쪽이 먼저 만든다. 어디에 올렸는지 돌려준다 */
export async function postTaskInstruction({ task, author, assigneeIds, text, origin, quiet }: TaskInstruction): Promise<"origin" | "task"> {
  const inOrigin = !!origin && canPostInOrigin(origin, task.visibility, [author.id, ...assigneeIds])
  const room = inOrigin ? origin : null
  const isPrivate = !!room && room.kind !== "COMPANY"
  const roomId = room?.id ?? task.id
  const post = (to: string, content: string, kind: "NORMAL" | "TASK_CREATED", taskId: string | null) =>
    prisma.chatMessage.create({
      // threadOnly — 업무방 글이라는 표시. 지시한 방에 올린 글은 그 방의 보통 글이다
      data: { roomId: to, authorId: author.id, content, taskId, kind, threadOnly: to === task.id },
      select: { id: true },
    })

  const raw = text ? await post(roomId, text, "NORMAL", isPrivate ? null : task.id) : null
  const card = await post(roomId, `__TASK_CREATED__:${task.id}`, "TASK_CREATED", task.id)
  if (isPrivate) {
    await post(task.id, `__TASK_CREATED__:${task.id}`, "TASK_CREATED", task.id)
    await prisma.chatRoom.update({ where: { id: roomId }, data: { lastMessageAt: new Date() } })
  } else {
    // 사람끼리 방 글은 ChatMention 을 남기지 않는다(lib/chat-people.ts postPeopleMessage 와 같다)
    if (raw && text) await persistMentions(raw.id, text).catch(() => {})
    await persistMentions(card.id, `#${task.slug}`).catch(() => {})
  }
  if (room && !quiet) {
    // 그 방의 보통 글처럼 알린다 — 담당자는 업무 알림(task_assigned)을 따로 받으므로 뺀다
    queueChatPush({
      room: room.kind === "COMPANY" ? { kind: "COMPANY", id: room.id, name: room.name } : { kind: room.kind, id: room.id, name: room.name, memberIds: room.memberIds },
      author,
      content: text ?? `__TASK_CREATED__:${task.id}`,
      mentionedUserIds: assigneeIds,
    })
  }
  // 수집 입구 — 업무 지시 원문도 채팅 글이다. 읽을 방인지는 수집이 거른다
  if (raw) queueCollect(raw.id)
  return room ? "origin" : "task"
}
