import { z } from "zod"

// 회의록(2026-12-09, M1) — 시트(components/chat/meeting-note-sheet.tsx)와 API(app/api/meeting-notes)가 같은 규칙을 쓴다.
// 브라우저에서도 불러온다(prisma 없음). 설계: omnis-reports/meeting-notes-form-design-261209.md §3-2 · §3-3

/** MeetingNote.kind — 마이그레이션의 CHECK(MeetingNote_kind_check) · 옵션 묶음 meeting_kind 와 같은 값. 늘리면 셋 다 고친다 */
export const MEETING_KINDS = ["internal", "external_meeting", "event", "consult"] as const
export type MeetingKind = (typeof MEETING_KINDS)[number]

export const MEETING_KIND_LABEL: Record<MeetingKind, string> = {
  internal: "내부 회의",
  external_meeting: "외부 미팅",
  event: "행사 · 교육 · 세미나",
  consult: "상담 · 방문",
}

/** MeetingNote.pressPlan — 홈페이지 기사(뉴스)로 낼지. 마이그레이션 CHECK(MeetingNote_pressPlan_check) · 옵션 묶음 meeting_press_plan 과 같은 값. 늘리면 셋 다 고친다 */
export const MEETING_PRESS_PLANS = ["planned", "none", "undecided"] as const
export type MeetingPressPlan = (typeof MEETING_PRESS_PLANS)[number]
export const MEETING_PRESS_DEFAULT: MeetingPressPlan = "undecided"
export const MEETING_PRESS_LABEL: Record<MeetingPressPlan, string> = { planned: "기사화", none: "안 함", undecided: "미정" }

/** 바깥 자리 — 상대 기관 · 참고할 점 칸이 있다 */
export const isExternalKind = (k: MeetingKind) => k !== "internal"

export const MEETING_TITLE_MAX = 120
export const MEETING_AGENDA_MAX = 30
export const MEETING_NOTE_LINE_MAX = 500
export const MEETING_NOTES_PER_ITEM_MAX = 30
export const MEETING_EXTERNAL_MAX = 20
/** 전사방 글의 첨부 상한. 1:1 · 단톡은 lib/file-access.ts ATTACH_MAX 를 따른다 */
export const MEETING_FILES_MAX = 10

const text = (max: number, msg: string) => z.string().trim().max(max, msg)
const optionalText = (max: number, msg: string) =>
  z
    .string()
    .trim()
    .max(max, msg)
    .nullish()
    .transform((v) => (v ? v : null))

const AttendeeSchema = z.union([
  z.object({ userId: z.string().min(1) }).strict(),
  z
    .object({
      name: text(40, "참석자 이름은 40자 이내로 입력해 주세요").min(1, "참석자 이름을 입력해 주세요"),
      affiliation: optionalText(60, "소속은 60자 이내로 입력해 주세요"),
    })
    .strict(),
])
export type MeetingAttendee = z.infer<typeof AttendeeSchema>

const AgendaItemSchema = z.object({
  ownerUserId: z.string().min(1).nullish().transform((v) => v ?? null),
  title: text(MEETING_TITLE_MAX, `안건은 ${MEETING_TITLE_MAX}자 이내로 입력해 주세요`).min(1, "안건 제목을 입력해 주세요"),
  notes: z
    .array(text(MEETING_NOTE_LINE_MAX, `메모 한 줄은 ${MEETING_NOTE_LINE_MAX}자 이내로 입력해 주세요`))
    .max(MEETING_NOTES_PER_ITEM_MAX, `메모는 안건마다 ${MEETING_NOTES_PER_ITEM_MAX}줄까지 쓸 수 있어요`)
    .transform((ls) => ls.filter((l) => l.length > 0)),
})
export type MeetingAgendaItem = z.infer<typeof AgendaItemSchema>

/** 날짜 · 시각은 서울 기준 글자로 받는다 — 화면의 date · time 칸 값 그대로. 시작 시각이 없으면 종일(MeetingNote.allDay) */
const DATE = /^\d{4}-\d{2}-\d{2}$/
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

export const MeetingNoteInputSchema = z
  .object({
    kind: z.enum(MEETING_KINDS),
    title: text(MEETING_TITLE_MAX, `제목은 ${MEETING_TITLE_MAX}자 이내로 입력해 주세요`).min(1, "제목을 입력해 주세요"),
    date: z.string().regex(DATE, "날짜를 골라 주세요"),
    startTime: z
      .string()
      .regex(TIME, "시각 형식이 잘못됐어요")
      .nullish()
      .transform((v) => v ?? null),
    endTime: z
      .string()
      .regex(TIME, "시각 형식이 잘못됐어요")
      .nullish()
      .transform((v) => v ?? null),
    place: optionalText(100, "장소는 100자 이내로 입력해 주세요"),
    orgText: optionalText(100, "기관은 100자 이내로 입력해 주세요"),
    attendees: z.array(AttendeeSchema).max(50 + MEETING_EXTERNAL_MAX, "참석자가 너무 많아요"),
    agenda: z
      .array(AgendaItemSchema)
      .min(1, "안건을 하나 이상 입력해 주세요")
      .max(MEETING_AGENDA_MAX, `안건은 ${MEETING_AGENDA_MAX}개까지 쓸 수 있어요`),
    takeaways: optionalText(2000, "참고할 점은 2000자 이내로 입력해 주세요"),
    // 옛 시트 · 도구가 보내지 않으면 미정
    pressPlan: z.enum(MEETING_PRESS_PLANS).default(MEETING_PRESS_DEFAULT),
  })
  .superRefine((v, ctx) => {
    if (v.endTime && !v.startTime) ctx.addIssue({ code: "custom", path: ["startTime"], message: "시작 시각을 먼저 골라 주세요" })
    if (v.startTime && v.endTime && v.endTime <= v.startTime) ctx.addIssue({ code: "custom", path: ["endTime"], message: "끝 시각은 시작보다 늦어야 해요" })
    const external = v.attendees.filter((a) => "name" in a).length
    if (external > MEETING_EXTERNAL_MAX) ctx.addIssue({ code: "custom", path: ["attendees"], message: `외부 참석자는 ${MEETING_EXTERNAL_MAX}명까지 적을 수 있어요` })
    const ids = v.attendees.flatMap((a) => ("userId" in a ? [a.userId] : []))
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", path: ["attendees"], message: "같은 사람을 두 번 넣었어요" })
  })
export type MeetingNoteInput = z.infer<typeof MeetingNoteInputSchema>

/** POST /api/meeting-notes 본문 */
export const CreateMeetingNoteSchema = z.object({
  roomId: z.string().min(1),
  taskId: z.string().min(1).nullish().transform((v) => v ?? null),
  note: MeetingNoteInputSchema,
  fileIds: z
    .array(z.string().uuid("잘못된 파일 id 입니다"))
    .max(MEETING_FILES_MAX, `파일은 ${MEETING_FILES_MAX}개까지 붙일 수 있어요`)
    .refine((ids) => new Set(ids).size === ids.length, "같은 파일을 두 번 붙였어요")
    .default([]),
})
export type CreateMeetingNote = z.infer<typeof CreateMeetingNoteSchema>
