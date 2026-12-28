// 회의록 저장(2026-12-09, M1) — 겉은 그 방의 글 한 개, 속은 MeetingNote 한 행.
// 글은 방마다 원래 쓰는 길로만 쓴다: 전사방 · 업무 스레드는 lib/chat-post postChatMessage, 1:1 · 단톡은 lib/chat-people postPeopleMessage.
// 그래서 사진 설명 · 색인 · 알림 · 스레드 연결이 지금 그대로 따라온다. 옴니스 방에는 쓰지 않는다(글이 옴니스에게 가는 질문이 된다).
// 설계: omnis-reports/meeting-notes-form-design-261209.md §3-3
import { prisma, prismaAll } from "@/lib/db"
import { ensureTaskRoom } from "@/lib/task-room"
import { taskVisibleWhere } from "@/lib/task-visibility"
import { postChatMessage, type RebuildJob } from "@/lib/chat-post"
import { loadPeopleRoom, postPeopleMessage } from "@/lib/chat-people"
import { PEOPLE_MESSAGE_MAX } from "@/lib/chat-people-rules"
import { ATTACH_MAX } from "@/lib/file-access"
import { formatMeetingNote, meetingUserIds, meetingVisibility, seoulInstant } from "@/lib/meeting-note-format"
import { meetingPushText } from "@/lib/meeting-card"
import { meetingPressSeed, onMeetingPressPlanned } from "@/lib/meeting-press"
import type { CreateMeetingNote } from "@/lib/schemas/meeting-note"

export type CreateMeetingResult =
  | { ok: true; noteId: string; messageId: string; company: boolean; rebuild: RebuildJob | null }
  | { ok: false; status: number; error: string }

export type MeetingRoomAccess =
  | { ok: true; kind: "COMPANY" | "DM" | "GROUP"; people: Awaited<ReturnType<typeof loadPeopleRoom>> }
  | { ok: false; status: number; error: string }

/**
 * 이 방에 회의록을 남길 수 있나 — 저장(createMeetingNote)과 /회의록 나누기(app/api/ai/structure-meeting)가 같이 본다.
 * 없는 방은 전사방으로 본다(postChatMessage 가 만든다, 채팅 글 API 와 같다). 옴니스 방은 받지 않는다.
 */
export async function meetingRoomAccess(roomId: string, userId: string): Promise<MeetingRoomAccess> {
  const row = await prisma.chatRoom.findUnique({ where: { id: roomId }, select: { kind: true } })
  const kind = row?.kind ?? "COMPANY"
  if (kind !== "COMPANY" && kind !== "DM" && kind !== "GROUP") return { ok: false, status: 403, error: "이 방에는 회의록을 올릴 수 없습니다" }
  const people = kind === "DM" || kind === "GROUP" ? await loadPeopleRoom(roomId, userId) : null
  // 참여자가 아니면 없는 방과 같은 404 — 403 이면 그 id 의 방이 있다는 것이 샌다
  if (kind !== "COMPANY" && !people) return { ok: false, status: 404, error: "방을 찾을 수 없습니다" }
  return { ok: true, kind, people }
}

export async function createMeetingNote(user: { id: string; name: string }, input: CreateMeetingNote): Promise<CreateMeetingResult> {
  const { roomId, taskId, note, fileIds } = input

  const access = await meetingRoomAccess(roomId, user.id)
  if (!access.ok) return access
  const { kind, people } = access
  if (people && taskId) return { ok: false, status: 400, error: "이 방에는 업무 스레드가 없습니다" }
  if (taskId) {
    // 업무를 볼 수 있어야 그 업무에 회의록을 단다. 「참여자만」 업무는 회의록(전사 공개 객체)을 받지 않는다 — 회의록 목록으로 샌다
    const t = await prismaAll.task.findFirst({ where: { id: taskId, ...taskVisibleWhere(user.id) }, select: { visibility: true } })
    if (!t) return { ok: false, status: 404, error: "업무를 찾을 수 없습니다" }
    if (t.visibility === "MEMBERS") return { ok: false, status: 400, error: "「참여자만」 업무에는 회의록을 달 수 없습니다 — 업무방에 글로 남겨 주세요" }
  }
  if (people && fileIds.length > ATTACH_MAX) return { ok: false, status: 400, error: `파일은 한 번에 ${ATTACH_MAX}개까지 붙일 수 있어요` }

  // 사람 — 재직 중인 사내 사람만. 1:1 · 단톡은 그 방 참여자만(방 밖 사람 이름이 방에 남지 않게)
  const ids = meetingUserIds(note)
  const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids }, isActive: true }, select: { id: true, name: true } }) : []
  if (users.length !== ids.length) return { ok: false, status: 400, error: "참석자 중 찾을 수 없는 사람이 있습니다" }
  if (people) {
    const members = new Set(people.members.map((m) => m.id))
    if (ids.some((id) => !members.has(id))) return { ok: false, status: 400, error: "이 방 참여자만 참석자로 넣을 수 있어요" }
  }
  const names = new Map(users.map((u) => [u.id, u.name]))
  const content = formatMeetingNote(note, { nameOf: (id) => names.get(id) ?? "" })
  if (people && content.length > PEOPLE_MESSAGE_MAX) return { ok: false, status: 400, error: `회의록이 너무 길어요 — ${PEOPLE_MESSAGE_MAX}자 이내로 줄여 주세요` }
  // 푸시 · 멘션 알림 미리보기는 제목만 — 본문(일시 · 참석 · 안건 줄)은 채팅 글과 검색에 그대로 남는다
  const pushText = meetingPushText(note)

  let messageId: string
  let rebuild: RebuildJob | null = null
  if (people) {
    const posted = await postPeopleMessage(user, people, { content, fileIds, pushText })
    if (!posted.ok) return posted
    messageId = posted.message.id
  } else {
    // 전사방 글의 첨부는 공개 파일만 붙는다(postChatMessage 의 PUBLIC_FILE_WHERE). 내 파일인지까지는 채팅 글 API 와 같이 보지 않는다
    // 업무를 준 회의록은 업무방 글이다 — 전사방 화면에서 뺀다(업무방 입력창 글과 같은 규칙)
    // 업무를 준 회의록은 업무방(TASK, id = 업무 id)에 저장한다(lib/task-room.ts, 2026-12-28)
    if (taskId) await ensureTaskRoom(taskId)
    const posted = await postChatMessage({ user, roomId: taskId ?? roomId, content, taskId, fileIds, pushText, threadOnly: !!taskId }, { deferRebuild: true })
    if (!posted.message) return { ok: false, status: 500, error: "글을 올리지 못했습니다" }
    messageId = posted.message.id
    rebuild = posted.rebuild
  }

  try {
    const created = await prisma.meetingNote.create({
      data: {
        messageId,
        roomId,
        taskId: people ? null : taskId,
        authorId: user.id,
        kind: note.kind,
        title: note.title,
        // 종일 — 시각 없이 그날 서울 자정, 끝은 비운다(캘린더 종일 일정과 같은 기준점)
        allDay: note.startTime === null,
        startsAt: seoulInstant(note.date, note.startTime),
        endsAt: note.endTime ? seoulInstant(note.date, note.endTime) : null,
        place: note.place,
        orgText: note.kind === "internal" ? null : note.orgText,
        attendees: note.attendees,
        agenda: note.agenda,
        takeaways: note.kind === "internal" ? null : note.takeaways,
        pressPlan: note.pressPlan,
        visibility: meetingVisibility({ id: roomId, kind }),
      },
      select: { id: true },
    })
    // 글을 먼저 읽어 간 화면(폴링)도 카드로 다시 그리게 — 회의록 행은 글보다 늦게 생긴다
    await prisma.chatMessage.update({ where: { id: messageId }, data: { changedAt: new Date() } }).catch(() => {})
    // 기사화로 고른 회의록 — 홈페이지 기사 초안으로 이을 자리(지금은 만들지 않는다)
    if (note.pressPlan === "planned") await onMeetingPressPlanned(meetingPressSeed(created.id, messageId, note)).catch(() => {})
    return { ok: true, noteId: created.id, messageId, company: !people, rebuild }
  } catch (err) {
    // 속을 못 남겼으면 겉 글을 거둔다 — 회의록 없는 「회의록」 글이 남지 않게(첨부는 글과 함께 지워진 것으로 보인다)
    await prisma.chatMessage.update({ where: { id: messageId }, data: { deletedAt: new Date(), changedAt: new Date() } }).catch(() => {})
    throw err
  }
}
