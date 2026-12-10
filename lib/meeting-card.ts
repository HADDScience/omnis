// 채팅의 회의록 카드 — MeetingNote 와 이어진 글(messageId)을 채팅에서 카드로 그릴 때 쓰는 모양.
// 글 본문(content)은 그대로 남는다(검색 · 알림 · 옴니스 AI · MCP 가 읽는다). 카드는 화면 표시만 바꾼다.
// 서버(lib/chat-message-shape.ts · lib/chat-task-room.ts)가 이 모양을 만들고, 화면(components/chat/meeting-card.tsx)이 그린다. prisma 를 들이지 않는다.
import { meetingWhenLabel } from "@/lib/meeting-note-format"
import { MEETING_KINDS, MEETING_KIND_LABEL, MEETING_PRESS_DEFAULT, MEETING_PRESS_LABEL, MEETING_PRESS_PLANS, isExternalKind, type MeetingKind, type MeetingPressPlan } from "@/lib/schemas/meeting-note"

/** 카드를 만들 때 읽는 MeetingNote 칸 */
export const MEETING_CARD_SELECT = {
  id: true,
  kind: true,
  title: true,
  allDay: true,
  startsAt: true,
  endsAt: true,
  place: true,
  orgText: true,
  attendees: true,
  agenda: true,
  takeaways: true,
  pressPlan: true,
} as const

export interface MeetingCardRow {
  id: string
  kind: string
  title: string
  allDay: boolean
  startsAt: Date | string
  endsAt: Date | string | null
  place: string | null
  orgText: string | null
  attendees: unknown
  agenda: unknown
  takeaways: string | null
  /** 칸이 생기기 전 행 · 시험 행은 없을 수 있다 — 미정으로 본다 */
  pressPlan?: string | null
}

export interface MeetingCard {
  id: string
  kind: MeetingKind
  kindLabel: string
  title: string
  /** "2026.12.09(수) 종일" · "2026.12.09(수) 10:00~11:30" */
  when: string
  place: string | null
  /** 외부 자리(외부 미팅 · 행사 · 상담)의 상대 기관 */
  orgText: string | null
  /** 사내 사람 이름, 밖의 사람은 "이름(소속)" */
  attendees: string[]
  agenda: { title: string; owner: string | null; notes: string[] }[]
  takeaways: string | null
  pressPlan: MeetingPressPlan
  /** "기사화" · "안 함" · "미정" */
  pressLabel: string
}

/** 서울 기준 날짜 · 시각 — 시각은 "HH:MM" */
function seoulParts(at: Date | string): { date: string; time: string } {
  const iso = new Date(new Date(at).getTime() + 9 * 3600_000).toISOString()
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) }
}

const str = (v: unknown) => (typeof v === "string" ? v : "")

/** 카드에 쓰는 사내 사람 id — 이름을 한 번에 찾으려고 모은다 */
export function meetingCardUserIds(row: Pick<MeetingCardRow, "attendees" | "agenda">): string[] {
  const ids = new Set<string>()
  for (const a of Array.isArray(row.attendees) ? row.attendees : []) {
    const id = str((a as Record<string, unknown>)?.userId)
    if (id) ids.add(id)
  }
  for (const a of Array.isArray(row.agenda) ? row.agenda : []) {
    const id = str((a as Record<string, unknown>)?.ownerUserId)
    if (id) ids.add(id)
  }
  return [...ids]
}

/** 행 → 카드. 모르는 사람(이름을 못 찾음)은 빼고 적는다. 모양이 어긋난 칸은 비운다 */
export function meetingCardOf(row: MeetingCardRow, nameOf: (userId: string) => string | undefined): MeetingCard {
  const kind = ((MEETING_KINDS as readonly string[]).includes(row.kind) ? row.kind : "internal") as MeetingKind
  const start = seoulParts(row.startsAt)
  const end = row.endsAt ? seoulParts(row.endsAt) : null
  const external = isExternalKind(kind)
  const pressPlan = ((MEETING_PRESS_PLANS as readonly string[]).includes(row.pressPlan ?? "") ? row.pressPlan : MEETING_PRESS_DEFAULT) as MeetingPressPlan

  const attendees: string[] = []
  for (const a of Array.isArray(row.attendees) ? row.attendees : []) {
    const o = (a ?? {}) as Record<string, unknown>
    if (str(o.userId)) {
      const n = nameOf(str(o.userId))
      if (n) attendees.push(n)
    } else if (str(o.name)) {
      attendees.push(str(o.affiliation) ? `${str(o.name)}(${str(o.affiliation)})` : str(o.name))
    }
  }

  const agenda = (Array.isArray(row.agenda) ? row.agenda : []).flatMap((a) => {
    const o = (a ?? {}) as Record<string, unknown>
    const title = str(o.title).trim()
    if (!title) return []
    const owner = str(o.ownerUserId) ? (nameOf(str(o.ownerUserId)) ?? null) : null
    const notes = (Array.isArray(o.notes) ? o.notes : []).map(str).filter(Boolean)
    return [{ title, owner, notes }]
  })

  return {
    id: row.id,
    kind,
    kindLabel: MEETING_KIND_LABEL[kind],
    title: row.title,
    when: meetingWhenLabel(start.date, row.allDay ? null : start.time, row.allDay || !end ? null : end.time),
    place: row.place || null,
    orgText: external ? row.orgText || null : null,
    attendees,
    agenda,
    takeaways: external ? row.takeaways || null : null,
    pressPlan,
    pressLabel: MEETING_PRESS_LABEL[pressPlan],
  }
}

/** 알림 · 푸시 미리보기 — 제목 중심으로 짧게. 본문 전체(일시 · 참석 · 안건 줄)를 싣지 않는다 */
export function meetingPushText(note: { kind: MeetingKind; title: string }): string {
  return `[회의록 · ${MEETING_KIND_LABEL[note.kind]}] ${note.title}`
}

/** 카드에서 처음 보이는 안건 수 — 나머지는 펼쳐서 본다 */
export const MEETING_CARD_AGENDA_PREVIEW = 3
