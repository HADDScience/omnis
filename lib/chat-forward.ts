// 채팅 글 전달 — 화면(app/api/chat/messages/[messageId]/forward)과 도구(forward_message)가 같은 함수를 쓴다.
// 계획 · 결정 근거: mydocs/plans/2026-12-31-chat-forward.md · 순수 규칙: lib/chat-forward-rules.ts · 보이는 모양: lib/chat-forward-view.ts
//
// 전달은 그 글과 첨부만 연다. 받는 방에 새 글을 만들고 원문을 그대로 담는다(ChatMessageForward) — 원래 방 · 앞뒤 글 · 회의록 행 · 근거 글의
// 권한은 건드리지 않는다. 첨부는 새 File 행이 실물을 함께 쓴다(File.sourceFileId). 권한은 받는 방의 보통 첨부와 같은 규칙이 새 행에 적용된다.
//
// 하지 않는 것: 업무 카드 재구성 · 글마다 처리(수집) · #슬러그 업무 연결 · @옴니스 호출. 원래 글에서 이미 했거나, 하면 전달한 사람의 말로 읽힌다.
import { randomUUID } from "node:crypto"
import { Prisma } from "@/generated/prisma/client"
import { prismaAll } from "@/lib/db"
import { ACTIVE_ACCOUNT_WHERE } from "@/lib/active-members"
import { principalFor } from "@/lib/access/principal"
import { fileWhereFor, messageWhereFor } from "@/lib/access/where"
import { visibleBody } from "@/lib/attachment-text"
import { decideClientId, isUniqueViolation } from "@/lib/chat-client-id"
import { forwardContent, forwardFilePath, forwardRefusal, type ForwardedMeeting } from "@/lib/chat-forward-rules"
import { loadPeopleRoom, notifyPeopleRoom } from "@/lib/chat-people"
import type { PeopleRoomView } from "@/lib/chat-people-rules"
import { queueChatPush } from "@/lib/chat-push"
import { roomAccess } from "@/lib/chat-rooms"
import { syncEmbeddingsSafe } from "@/lib/embeddings"
import { displayAuthor, EXTERNAL_SPEAKER_SELECT } from "@/lib/external-speaker"
import { nasPathOf } from "@/lib/file-source"
import { MEETING_CARD_SELECT, meetingCardOf, meetingCardUserIds, meetingPushText } from "@/lib/meeting-card"
import { describePhotosSafe } from "@/lib/photo-describe"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { canReadTaskId } from "@/lib/task-access-server"
import { ensureTaskRoom, joinTaskRoomByPosting } from "@/lib/task-room"
import { canSeeTask, TASK_ACCESS_SELECT } from "@/lib/task-visibility"

type Fail = { ok: false; status: number; error: string }
const fail = (status: number, error: string): Fail => ({ ok: false, status, error })
const NO_MESSAGE = "글을 찾을 수 없습니다"
const NO_ROOM = "방을 찾을 수 없습니다"

const SOURCE_SELECT = {
  id: true, content: true, kind: true, deletedAt: true, sourceId: true, authorId: true, createdAt: true,
  author: { select: { id: true, name: true } },
  externalSpeaker: EXTERNAL_SPEAKER_SELECT,
  room: { select: { kind: true, members: { select: { userId: true } } } },
  task: { select: TASK_ACCESS_SELECT },
  forward: true,
  meetingNote: { select: { ...MEETING_CARD_SELECT, authorId: true } },
} as const satisfies Prisma.ChatMessageSelect
type Source = Prisma.ChatMessageGetPayload<{ select: typeof SOURCE_SELECT }>

const FILE_SELECT = {
  id: true, name: true, path: true, size: true, mimeType: true, sourceFileId: true,
  description: true, describedAt: true, describedBy: true, extractedText: true, extractedAt: true, extractedBy: true,
} as const satisfies Prisma.FileSelect
type SourceFile = Prisma.FileGetPayload<{ select: typeof FILE_SELECT }>

/** 전달할 글 — 없는 글과 못 보는 글은 같은 404. 볼 수 있지만 전달하지 않는 글이면 까닭(400) */
async function loadSource(messageId: string, userId: string): Promise<{ ok: true; source: Source; files: SourceFile[] } | Fail> {
  const source = await prismaAll.chatMessage.findFirst({ where: { AND: [{ id: messageId }, await messageWhereFor(userId)] }, select: SOURCE_SELECT })
  if (!source) return fail(404, NO_MESSAGE)
  const files = await prismaAll.file.findMany({
    where: { AND: [{ messageId }, await fileWhereFor(userId)] },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: FILE_SELECT,
  })
  const refused = forwardRefusal(
    { ...source, external: !!source.externalSpeaker, roomKind: source.room.kind, files: files.length },
    userId,
    SYSTEM_USER_ID,
  )
  return refused ? fail(400, refused) : { ok: true, source, files }
}

export type ForwardTarget =
  | { kind: "COMPANY" | "TASK"; id: string; title: string }
  | { kind: "DM" | "GROUP"; id: string; title: string; people: PeopleRoomView }

/** 받는 방 — 이 사람이 글을 쓸 수 있는 방만. 없는 방과 못 쓰는 방은 같은 404. 업무방은 방 행이 없어도 업무 id 로 받는다 */
export async function resolveForwardTarget(roomId: string, userId: string): Promise<{ ok: true; target: ForwardTarget } | Fail> {
  const room = await prismaAll.chatRoom.findUnique({ where: { id: roomId }, select: { kind: true, name: true } })
  if (room?.kind === "DM" || room?.kind === "GROUP") {
    const people = await loadPeopleRoom(roomId, userId)
    // 막힌 계정(끝나는 날 지남)은 참여자여도 쓰지 못한다
    if (!people || (await roomAccess(roomId, userId)) !== "ok") return fail(404, NO_ROOM)
    return { ok: true, target: { kind: people.kind, id: roomId, title: people.title, people } }
  }
  if (room?.kind === "OMNIS_DM") {
    return (await roomAccess(roomId, userId)) === "ok" ? fail(400, "옴니스와의 대화에는 전달할 수 없어요") : fail(404, NO_ROOM)
  }
  if (room?.kind === "COMPANY") {
    return (await roomAccess(roomId, userId)) === "ok" ? { ok: true, target: { kind: "COMPANY", id: roomId, title: room.name } } : fail(404, NO_ROOM)
  }
  // 업무방
  const p = await principalFor(userId)
  if (p.kind === "none" || (p.kind === "intern" && !p.scope.taskIds.has(roomId)) || !(await canReadTaskId(roomId, userId))) return fail(404, NO_ROOM)
  const task = await prismaAll.task.findUnique({ where: { id: roomId }, select: { name: true } })
  return task ? { ok: true, target: { kind: "TASK", id: roomId, title: task.name } } : fail(404, NO_ROOM)
}

/** 받는 방을 읽는 사람 가운데 원래 글을 읽지 못하는 사람이 있는가 */
async function opensToMore(source: Source, target: ForwardTarget): Promise<boolean> {
  const inPeople = target.kind === "DM" || target.kind === "GROUP" ? target.people.members.map((m) => m.id) : null
  const [users, task] = await Promise.all([
    prismaAll.user.findMany({
      where: { ...ACTIVE_ACCOUNT_WHERE, id: { not: SYSTEM_USER_ID, ...(inPeople ? { in: inPeople } : {}) } },
      select: { id: true, role: true },
    }),
    target.kind === "TASK" ? prismaAll.task.findUnique({ where: { id: target.id }, select: TASK_ACCESS_SELECT }) : null,
  ])
  const members = new Set(source.room.members.map((m) => m.userId))
  const shared = source.room.kind === "COMPANY" || source.room.kind === "TASK"
  const staffSees = (id: string) => (shared ? !source.task || canSeeTask(source.task, id) : members.has(id))

  const interns: string[] = []
  for (const u of users) {
    if (u.role === "INTERN") interns.push(u.id)
    else if ((!task || canSeeTask(task, u.id)) && !staffSees(u.id)) return true
  }
  // 인턴은 범위가 사람마다 달라 한 명씩 본다
  for (const id of interns) {
    if (!inPeople && (await roomAccess(target.id, id)) !== "ok") {
      // 업무방 행이 아직 없으면 roomAccess 가 missing 이다 — 범위로 본다
      const p = await principalFor(id)
      if (target.kind !== "TASK" || p.kind !== "intern" || !p.scope.taskIds.has(target.id)) continue
    }
    const sees = await prismaAll.chatMessage.count({ where: { AND: [{ id: source.id }, await messageWhereFor(id)] } })
    if (!sees) return true
  }
  return false
}

export interface ForwardCheck {
  target: ForwardTarget
  /** 원래 글을 못 보던 사람이 보게 되는가 — 보내기 전에 알린다 */
  wider: boolean
  source: { authorName: string; sentAt: Date; body: string; files: string[]; meetingTitle: string | null }
}

/** 보내기 전 확인 — 화면의 안내와 도구의 계획이 쓴다. 저장하지 않는다 */
export async function checkForward(userId: string, messageId: string, roomId: string): Promise<{ ok: true; value: ForwardCheck } | Fail> {
  const s = await loadSource(messageId, userId)
  if (!s.ok) return s
  const t = await resolveForwardTarget(roomId, userId)
  if (!t.ok) return t
  const o = originOf(s.source)
  return {
    ok: true,
    value: {
      target: t.target,
      wider: await opensToMore(s.source, t.target),
      source: {
        ...o,
        files: s.files.map((f) => f.name),
        meetingTitle: s.source.meetingNote?.title ?? (s.source.forward?.meeting as unknown as ForwardedMeeting | null)?.card.title ?? null,
      },
    },
  }
}

/** 원래 쓴 사람 · 시각 · 글. 이미 전달된 글을 다시 전달하면 맨 처음 것을 잇고, 앞사람의 한마디는 뺀다 */
function originOf(s: Source): { authorName: string; sentAt: Date; body: string } {
  if (s.forward) return { authorName: s.forward.authorName, sentAt: s.forward.sentAt, body: s.forward.body }
  return { authorName: displayAuthor(s.author, s.externalSpeaker).name, sentAt: s.createdAt, body: visibleBody(s.content).trim() }
}

/** 회의록이면 카드 · PDF 를 그릴 내용을 뜬다 — 회의록 id · 업무 · 근거 글은 담지 않는다 */
async function meetingSnapshot(s: Source): Promise<ForwardedMeeting | null> {
  if (s.forward) return s.forward.meeting as unknown as ForwardedMeeting | null
  const row = s.meetingNote
  if (!row) return null
  const users = await prismaAll.user.findMany({ where: { id: { in: [row.authorId, ...meetingCardUserIds(row)] } }, select: { id: true, name: true } })
  const names = new Map(users.map((u) => [u.id, u.name]))
  const { id: _id, ...card } = meetingCardOf(row, (id) => names.get(id))
  void _id
  const people = (Array.isArray(row.attendees) ? row.attendees : []).flatMap((a) => {
    const o = (a ?? {}) as Record<string, unknown>
    if (typeof o.userId === "string" && o.userId) {
      const name = names.get(o.userId)
      return name ? [{ name, affiliation: null, inside: true }] : []
    }
    if (typeof o.name !== "string" || !o.name) return []
    return [{ name: o.name, affiliation: typeof o.affiliation === "string" && o.affiliation ? o.affiliation : null, inside: false }]
  })
  return { card, author: names.get(row.authorId) ?? "", startsAt: row.startsAt.toISOString(), people }
}

export interface ForwardInput {
  messageId: string
  roomId: string
  comment?: string | null
  /** 화면이 만든 id — 다시 보내도 한 번만 저장한다 */
  clientId?: string | null
}

export async function forwardMessage(
  me: { id: string; name: string },
  input: ForwardInput,
): Promise<{ ok: true; messageId: string; target: ForwardTarget; replayed: boolean } | Fail> {
  const s = await loadSource(input.messageId, me.id)
  if (!s.ok) return s
  const t = await resolveForwardTarget(input.roomId, me.id)
  if (!t.ok) return t
  const { target } = t

  const replay = async () => {
    if (!input.clientId) return null
    const prior = await prismaAll.chatMessage.findUnique({ where: { clientId: input.clientId }, select: { id: true, authorId: true, roomId: true } })
    const d = decideClientId(prior, { userId: me.id, roomId: target.id })
    if (d === "new") return null
    return d === "conflict" ? fail(409, "이미 쓰인 clientId 입니다") : { ok: true as const, messageId: prior!.id, target, replayed: true }
  }
  const before = await replay()
  if (before) return before

  const comment = input.comment?.trim() || null
  const origin = originOf(s.source)
  const meeting = await meetingSnapshot(s.source)
  const content = forwardContent({ comment, authorName: origin.authorName, body: origin.body })
  const taskId = target.kind === "TASK" ? target.id : null
  const isPeople = target.kind === "DM" || target.kind === "GROUP"
  const files = s.files.map(({ id, sourceFileId, path, ...f }) => {
    const newId = randomUUID()
    // NAS 연결은 경로가 곧 실물이다. 올린 파일은 실물을 가진 맨 처음 파일을 가리킨다
    const linked = nasPathOf(path) !== null
    return {
      ...f,
      id: newId,
      path: linked ? path : forwardFilePath(newId),
      sourceFileId: linked ? null : (sourceFileId ?? id),
      taskId,
      privateToUserId: isPeople ? me.id : null,
    }
  })

  if (taskId) await ensureTaskRoom(taskId)
  let messageId: string
  try {
    messageId = await prismaAll.$transaction(async (tx) => {
      const m = await tx.chatMessage.create({
        data: {
          roomId: target.id,
          authorId: me.id,
          content,
          taskId,
          threadOnly: !!taskId,
          clientId: input.clientId ?? null,
          forward: {
            create: {
              sourceMessageId: s.source.forward?.sourceMessageId ?? s.source.id,
              authorId: s.source.forward ? s.source.forward.authorId : s.source.externalSpeaker ? null : s.source.authorId,
              authorName: origin.authorName,
              sentAt: origin.sentAt,
              comment,
              body: origin.body,
              ...(meeting ? { meeting: meeting as unknown as Prisma.InputJsonValue } : {}),
            },
          },
        },
        select: { id: true },
      })
      if (files.length) await tx.file.createMany({ data: files.map((f) => ({ ...f, messageId: m.id })) })
      if (isPeople) await tx.chatRoom.update({ where: { id: target.id }, data: { lastMessageAt: new Date() } })
      return m.id
    })
  } catch (err) {
    // 같은 글을 동시에 두 번 보냈다 — 먼저 들어간 글로 답한다
    const raced = isUniqueViolation(err) ? await replay() : null
    if (raced) return raced
    throw err
  }

  // 알림은 받는 방의 보통 글과 같다. 부르기(@이름)는 한마디에 적은 것만 — 원문 속 이름을 다시 부르지 않는다
  const pushText = meeting ? meetingPushText(meeting.card) : content
  if (target.kind === "DM" || target.kind === "GROUP") {
    await notifyPeopleRoom(me, target.people, { mentionText: comment ?? "", pushText })
  } else {
    if (taskId) await joinTaskRoomByPosting(taskId, me.id)
    queueChatPush({ room: { kind: target.kind, id: target.id, name: target.title }, author: me, content: pushText })
    void syncEmbeddingsSafe("CHAT_MESSAGE", messageId, me.id)
    // 이미 설명이 있는 사진은 색인만, 없는 사진은 보통 글처럼 설명부터
    for (const f of files) if (f.description) void syncEmbeddingsSafe("PHOTO", f.id, me.id)
    const undescribed = files.filter((f) => !f.describedAt).map((f) => f.id)
    if (undescribed.length) describePhotosSafe(undescribed, me.id)
  }
  return { ok: true, messageId, target, replayed: false }
}
