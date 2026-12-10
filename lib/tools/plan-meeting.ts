// 회의록 만들기 도구(2026-12-10, 노혜린 요청 29f81268) — 채팅 글 여러 개 · 대화 내용으로 회의록(meeting)을 만든다.
//
// 채팅 「＋ › 회의록」 시트와 같은 칸 · 같은 검증(lib/schemas/meeting-note.ts MeetingNoteInputSchema) · 같은 저장 함수(lib/meeting-notes.ts createMeetingNote)를 쓴다.
//   작성자    요청한 사람(caller) — 화면에서 쓴 것과 같다
//   근거 글   source_messages — 요청한 사람이 볼 수 있는 글만. 저장 뒤 그 회의록의 근거(Evidence, chat_message)로 잇는다
//   첨부      file_ids — 아직 글에 붙지 않은 파일(upload_file 로 올린 것)만 이 회의록 글에 붙는다.
//             근거 글에 이미 붙은 파일은 옮기지 않는다(원래 글에서 빠진다) — 근거 글로 이어져 있어 그 글에서 연다
//   날짜 확인 근거 글 · 첨부 시각(파일 이름)과 회의록 날짜가 하루도 맞지 않으면 #347 시트와 같은 규칙으로 멈춘다 —
//             사용자에게 묻고 date 를 고치거나, 입력 날짜가 맞다고 하면 date_confirmed=true 로 다시 부른다
// MCP 는 confirm=true 일 때만 쓰고(계획 쓰기 공통), 앱 AI 는 이 계획이 확인 카드(초안 미리보기)가 된다.
import { prisma } from "@/lib/db"
import { COMPANY_ROOM_ID } from "@/lib/chat-rooms"
import { createMeetingNote, meetingRoomAccess } from "@/lib/meeting-notes"
import { formatMeetingNote } from "@/lib/meeting-note-format"
import { attachKindLabel, fileNameTime, fileTimeLabel, meetingTimeMismatch, type StampedFile } from "@/lib/meeting-file-time"
import {
  MEETING_FILES_MAX, MEETING_KIND_LABEL, MEETING_PRESS_LABEL, MeetingNoteInputSchema,
  type MeetingAttendee, type MeetingNoteInput,
} from "@/lib/schemas/meeting-note"
import { chatVisibility, messageEvidence } from "@/lib/objects/evidence"
import { canSee } from "@/lib/objects/access"
import { viewerForCaller } from "@/lib/objects/viewer"
import type { Caller } from "@/lib/omnis-mcp"
import { blocked, clip, str, type Planner, type PlanChange } from "./planned"
import { SOURCE_MESSAGES_MAX } from "./defs-work"

const T = "회의록 만들기"


const list = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => str(x)).filter(Boolean) : [])
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const kst = (d: Date) => d.toLocaleString("sv-SE", { timeZone: "Asia/Seoul" })

/** 모델이 준 칸 → 시트와 같은 입력. 사내 사람 이름은 id 로 바꾼다(재직 중인 사람만, 이름이 겹치면 막는다) */
export function meetingInputOf(args: Record<string, unknown>, idOf: (name: string) => string | null): { input: unknown; unknown: string[] } {
  const unknownNames: string[] = []
  const idFor = (name: string) => {
    const id = idOf(name)
    if (!id) unknownNames.push(name)
    return id
  }
  const attendees: MeetingAttendee[] = []
  for (const raw of Array.isArray(args.attendees) ? args.attendees : []) {
    const a = obj(raw)
    if (str(a.member)) {
      const id = idFor(str(a.member))
      if (id) attendees.push({ userId: id })
    } else if (str(a.name)) attendees.push({ name: str(a.name), affiliation: str(a.affiliation) || null })
  }
  const agenda = (Array.isArray(args.agenda) ? args.agenda : []).map((raw) => {
    const a = obj(raw)
    return { title: str(a.title), notes: list(a.notes), ownerUserId: str(a.owner) ? idFor(str(a.owner)) : null }
  })
  return {
    input: {
      kind: str(args.kind),
      title: str(args.title),
      date: str(args.date),
      startTime: str(args.start_time) || null,
      endTime: str(args.end_time) || null,
      place: str(args.place) || null,
      orgText: str(args.org) || null,
      attendees,
      agenda,
      takeaways: str(args.takeaways) || null,
      ...(str(args.press_plan) ? { pressPlan: str(args.press_plan) } : {}),
    },
    unknown: unknownNames,
  }
}

/** 근거 글 · 첨부의 시각 — 회의록 시트(#347)와 같은 규칙으로 날짜를 견준다. 글은 올린 시각, 파일은 이름의 시각만(바이트는 읽지 않는다) */
export function stampsOf(messages: { createdAt: Date; files: { name: string; mimeType: string }[] }[], files: { name: string; mimeType: string }[]): StampedFile[] {
  const out: StampedFile[] = []
  for (const m of messages) {
    const [date, time] = kst(m.createdAt).split(" ")
    out.push({ name: "", kindLabel: "글", time: { date, time: time.slice(0, 5), source: "name" } })
    for (const f of m.files) out.push({ name: f.name, kindLabel: attachKindLabel(f.name, f.mimeType), time: fileNameTime(f.name) })
  }
  for (const f of files) out.push({ name: f.name, kindLabel: attachKindLabel(f.name, f.mimeType), time: fileNameTime(f.name) })
  return out
}

/** 「근거 글 2026.12.09 18:20」 · 「첨부 사진 2026.12.09 10:02」 */
export const stampLabel = (s: StampedFile & { time: NonNullable<StampedFile["time"]> }) =>
  s.kindLabel === "글" ? `근거 글 ${s.time.date.replaceAll("-", ".")} ${s.time.time}` : fileTimeLabel(s)

export const planCreateMeetingNote: Planner = async (args, caller: Caller) => {
  const title = str(args.title) || "(제목 없음)"
  if (caller.intern) return blocked(T, title, "인턴 계정은 회의록 만들기 도구를 쓸 수 없습니다 — 채팅 「＋ › 회의록」 에서 직접 써 주세요")

  // 방 — 없으면 전사방. 옴니스 방에는 올리지 않는다(lib/meeting-notes.ts)
  const roomId = str(args.room) || COMPANY_ROOM_ID
  const access = await meetingRoomAccess(roomId, caller.userId)
  if (!access.ok) return blocked(T, title, `${access.error} — room 에 전사방(비우면 전사방) · 내가 든 1:1 · 단톡방 ID(list_rooms)를 주세요`)
  const room = await prisma.chatRoom.findUnique({ where: { id: roomId }, select: { name: true } })
  const roomLabel = access.kind === "COMPANY" ? (room?.name ?? "전사방") : `${room?.name ?? "대화방"}(참여자만)`

  let taskId: string | null = null
  if (str(args.task)) {
    if (access.kind !== "COMPANY") return blocked(T, title, "업무 스레드는 전사방에만 있습니다 — task 를 빼거나 room 을 비우세요")
    const { findTask } = await import("@/lib/omnis-mcp")
    const t = await findTask(str(args.task))
    if ("error" in t) return blocked(T, title, t.error)
    taskId = t.id
  }

  // 사내 사람 이름 → id. 같은 이름이 둘이면 고르지 않는다
  const names = new Set<string>()
  for (const raw of Array.isArray(args.attendees) ? args.attendees : []) if (str(obj(raw).member)) names.add(str(obj(raw).member))
  for (const raw of Array.isArray(args.agenda) ? args.agenda : []) if (str(obj(raw).owner)) names.add(str(obj(raw).owner))
  const users = names.size ? await prisma.user.findMany({ where: { name: { in: [...names] }, isActive: true }, select: { id: true, name: true } }) : []
  const byName = new Map<string, string | null>()
  for (const u of users) byName.set(u.name, byName.has(u.name) ? null : u.id)
  const { input, unknown } = meetingInputOf(args, (n) => byName.get(n) ?? null)
  if (unknown.length) return blocked(T, title, `사내 사람을 찾지 못했습니다(또는 이름이 겹칩니다): ${[...new Set(unknown)].join(", ")} — list_members 의 정식 이름으로, 바깥 사람이면 name 칸으로 주세요`)
  const parsed = MeetingNoteInputSchema.safeParse(input)
  if (!parsed.success) {
    const i = parsed.error.issues[0]
    return blocked(T, title, `${i.message}${i.path.length ? ` (${i.path.join(".")})` : ""}`)
  }
  const note: MeetingNoteInput = parsed.data

  // 근거 글 — 요청한 사람이 볼 수 있는 살아 있는 글만
  const sourceIds = [...new Set(list(args.source_messages))]
  if (sourceIds.length > SOURCE_MESSAGES_MAX) return blocked(T, title, `근거 글은 ${SOURCE_MESSAGES_MAX}개까지입니다`)
  const viewer = await viewerForCaller(caller)
  const found = sourceIds.length
    ? await prisma.chatMessage.findMany({
        where: { id: { in: sourceIds }, deletedAt: null },
        select: {
          id: true, content: true, createdAt: true, author: { select: { name: true } },
          room: { select: { id: true, kind: true } }, files: { select: { name: true, mimeType: true } },
        },
        orderBy: { createdAt: "asc" },
      })
    : []
  const sources = found.filter((m) => canSee(viewer, chatVisibility(m.room)))
  if (sources.length !== sourceIds.length) {
    const ok = new Set(sources.map((m) => m.id))
    return blocked(T, title, `근거 글을 찾지 못했습니다: ${sourceIds.filter((id) => !ok.has(id)).join(", ")} — list_chat · search_knowledge 의 글 ID 를 주세요`)
  }

  // 붙일 파일 — 아직 글에 붙지 않은 것만(근거 글의 첨부를 옮기면 원래 글에서 빠진다)
  const fileIds = [...new Set(list(args.file_ids))]
  if (fileIds.length > MEETING_FILES_MAX) return blocked(T, title, `파일은 ${MEETING_FILES_MAX}개까지 붙일 수 있어요`)
  const files = fileIds.length
    ? await prisma.file.findMany({ where: { id: { in: fileIds } }, select: { id: true, name: true, mimeType: true, messageId: true, privateToUserId: true } })
    : []
  const attachable = files.filter((f) => f.messageId === null && (f.privateToUserId === null || f.privateToUserId === caller.userId))
  if (attachable.length !== fileIds.length) {
    const ok = new Set(attachable.map((f) => f.id))
    return blocked(T, title, `붙일 수 없는 파일입니다: ${fileIds.filter((id) => !ok.has(id)).join(", ")} — 이미 다른 글에 붙은 파일은 근거 글(source_messages)로 잇습니다`)
  }

  // 날짜 확인(#347 시트와 같은 규칙 — 시각이 있는 것 가운데 회의록 날짜와 같은 날이 하나도 없으면)
  const mismatch = meetingTimeMismatch(stampsOf(sources, attachable), note.date)
  if (mismatch && args.date_confirmed !== true) {
    return blocked(
      T, title,
      `날짜 확인이 필요합니다 — ${stampLabel(mismatch)}인데 회의록 날짜는 ${note.date.replaceAll("-", ".")} 입니다. ` +
        "사용자에게 어느 날짜가 맞는지 물어 date 를 고치거나, 입력한 날짜가 맞다고 하면 date_confirmed=true 로 다시 부르세요",
    )
  }

  const nameOf = new Map(users.map((u) => [u.id, u.name]))
  const body = formatMeetingNote(note, { nameOf: (id) => nameOf.get(id) ?? "" })
  const when = `${note.date}${note.startTime ? ` ${note.startTime}${note.endTime ? `~${note.endTime}` : ""}` : " (종일)"}`
  const changes: PlanChange[] = [
    { label: "종류", before: null, after: MEETING_KIND_LABEL[note.kind] },
    { label: "일시", before: null, after: when },
    ...(note.place ? [{ label: "장소", before: null, after: note.place }] : []),
    ...(note.orgText && note.kind !== "internal" ? [{ label: "기관", before: null, after: note.orgText }] : []),
    { label: "안건", before: null, after: `${note.agenda.length}개 — ${clip(note.agenda.map((a) => a.title).join(" · "), 200)}` },
    { label: "기사화", before: null, after: MEETING_PRESS_LABEL[note.pressPlan] },
    { label: "작성자", before: null, after: caller.name },
    { label: "올릴 곳", before: null, after: taskId ? `${roomLabel} · 업무 스레드` : roomLabel },
    ...(sources.length
      ? [{ label: "근거 글", before: null, after: `${sources.length}개 — ${clip(sources.map((m) => `${m.author.name} ${kst(m.createdAt).slice(5, 16)}`).join(" · "), 200)}` }]
      : []),
    ...(attachable.length ? [{ label: "첨부", before: null, after: attachable.map((f) => f.name).join(", ") }] : []),
    ...(mismatch ? [{ label: "날짜 확인", before: null, after: `${stampLabel(mismatch)} — 사용자가 ${note.date} 가 맞다고 함` }] : []),
  ]

  return {
    title: T,
    target: `${MEETING_KIND_LABEL[note.kind]} · ${note.title}`,
    changes,
    confirmLabel: "회의록 저장",
    draft: { body },
    risk:
      `${roomLabel}에 회의록 글이 올라가고(방 사람에게 알림) 회의록 목록에 ${caller.name} 이름으로 남습니다. ` +
      (sources.length ? "근거 글은 이 회의록의 근거로 이어집니다. " : "") +
      "지우려면 그 회의록 글을 지웁니다.",
    run: async () => {
      const r = await createMeetingNote({ id: caller.userId, name: caller.name }, { roomId, taskId, note, fileIds: attachable.map((f) => f.id) })
      if (!r.ok) return { ok: false, error: r.error }
      // 근거 — 그 글 전체(앞부분 인용)를 가리킨다. 글의 공개 범위를 그대로 싣는다
      const drafts = sources.flatMap((m) => {
        const ev = messageEvidence({ id: m.id, content: m.content }, chatVisibility(m.room))
        return ev ? [{ ...ev, typeKey: "meeting", objectId: r.noteId }] : []
      })
      if (drafts.length) await prisma.evidence.createMany({ data: drafts }).catch((e) => console.error("[create_meeting_note] 근거 잇기 실패", e))
      // 업무 스레드 글이면 화면과 같이 업무 카드를 다시 정리한다(post_message 와 같이 기다린다)
      if (r.rebuild) {
        const { runTaskRebuild } = await import("@/lib/chat-post")
        await runTaskRebuild(r.rebuild).catch((e) => console.error("[create_meeting_note] 업무 정리 실패", e))
      }
      if (r.company) {
        const { collectAfterPost, collectOn } = await import("@/lib/objects/collect")
        if (await collectOn()) await collectAfterPost(r.messageId).catch(() => {})
      }
      return {
        ok: true,
        id: r.noteId,
        text: `회의록을 저장했습니다 — 「${note.title}」 (회의록 ID ${r.noteId} · 글 ID ${r.messageId}${drafts.length ? ` · 근거 글 ${drafts.length}개 연결` : ""}).`,
      }
    },
  }
}
