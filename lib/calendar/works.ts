/**
 * 저장해 둔 웍스 일정을 조회 창의 회차들로 바꾼다. DB 를 부르지 않는 순수 함수다.
 *
 * - 반복 마스터는 창에 맞춰 펼치고 EXDATE 를 뺀다 (recurrence.ts)
 * - 예외 회차(RECURRENCE-ID)가 있으면 그 원래 회차는 그리지 않는다. 예외 회차는 자기 시각에 그린다 —
 *   예외가 창 밖으로 옮겨졌어도 원래 자리는 비워야 하므로, 부르는 쪽은 창과 상관없이
 *   그 마스터의 예외를 전부 넘긴다
 * - STATUS:CANCELLED 는 그리지 않는다. 예외 회차가 취소된 것이면 원래 자리도 비운다
 * - 규칙을 못 읽으면(BYSETPOS 등) 마스터 한 번만 그린다
 */

import { expandOccurrences } from "@/lib/calendar/recurrence"
import type { CalendarItem, CalendarPerson } from "@/lib/calendar/types"

export type WorksRow = {
  id: string
  calendarId: string
  calendarName: string
  uid: string
  recurrenceId: string
  summary: string
  description: string | null
  location: string | null
  startAt: Date
  endAt: Date
  isAllDay: boolean
  tzid: string | null
  rrule: string | null
  exdates: Date[]
  status: string | null
  organizer: string | null
  /** DB 의 Json 칸 그대로 — [{ email, name, partstat }] */
  attendees: unknown
}

/** 저장된 참석자 Json 을 읽는다. 모양이 다르거나 메일도 이름도 없는 칸은 버린다 */
export function parseAttendees(raw: unknown): CalendarPerson[] {
  if (!Array.isArray(raw)) return []
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null)
  const out: CalendarPerson[] = []
  for (const a of raw) {
    if (!a || typeof a !== "object") continue
    const r = a as Record<string, unknown>
    const p = { email: str(r.email), name: str(r.name), partstat: str(r.partstat) }
    if (p.email || p.name) out.push(p)
  }
  return out
}

/** 웍스 공유 캘린더 자신의 주소 — 사람이 아니다 */
export const isCalendarAddress = (email: string) => /@[^@]*\.calendar\.worksmobile\.com$/i.test(email)

/**
 * 주관을 사람으로. 이름은 참석자 CN → 옴니스 사용자 이름(메일로 맞춘다, auth-architecture) 순으로 찾는다.
 * 주관은 참석자 목록에서 뺀다 — 같은 사람이 두 줄에 나오지 않게
 */
export function peopleOf(
  organizer: string | null,
  attendees: CalendarPerson[],
  nameByEmail: ReadonlyMap<string, string>
): { organizer: CalendarPerson | null; attendees: CalendarPerson[] } {
  const key = (e: string | null) => e?.toLowerCase() ?? null
  const org = key(organizer)
  // 공유 캘린더에 만든 일정은 ORGANIZER 가 사람이 아니라 그 캘린더 주소(c_…@kr1-groups.calendar.worksmobile.com)다 —
  // 2026-12-15 로컬 스냅샷의 주관 16건이 전부 그랬다. 캘린더 이름은 따로 보이므로 주관으로 내지 않는다
  if (!org || isCalendarAddress(org)) return { organizer: null, attendees }
  const self = attendees.find((a) => key(a.email) === org)
  return {
    organizer: { email: organizer, name: self?.name ?? nameByEmail.get(org) ?? null, partstat: null },
    attendees: attendees.filter((a) => key(a.email) !== org),
  }
}

const overlaps = (start: Date, end: Date, from: Date, until: Date) =>
  start < until && (end > from || (start.getTime() === end.getTime() && start >= from))

function toItem(row: WorksRow, start: Date, end: Date, id: string, recurring: boolean, nameByEmail: ReadonlyMap<string, string>): CalendarItem {
  return {
    ...peopleOf(row.organizer, parseAttendees(row.attendees), nameByEmail),
    id,
    group: "works",
    tag: row.calendarName,
    title: row.summary || "(제목 없음)",
    start: start.toISOString(),
    end: end.toISOString(),
    allDay: row.isAllDay,
    href: null,
    calendarId: row.calendarId,
    recurring,
    location: row.location,
    description: row.description,
    muted: row.status === "TENTATIVE",
  }
}

/** nameByEmail — 소문자 메일 → 옴니스 사용자 이름. 주관 이름을 찾는 데만 쓴다 */
export function worksItems(rows: WorksRow[], from: Date, until: Date, nameByEmail: ReadonlyMap<string, string> = new Map()): CalendarItem[] {
  const items: CalendarItem[] = []
  const cancelled = (r: WorksRow) => r.status === "CANCELLED"

  // 마스터마다 예외 회차의 원래 시각들
  const overridden = new Map<string, Set<string>>()
  for (const r of rows) {
    if (r.recurrenceId === "") continue
    const key = `${r.calendarId}\u0000${r.uid}`
    overridden.set(key, (overridden.get(key) ?? new Set()).add(r.recurrenceId))
  }

  for (const r of rows) {
    if (cancelled(r)) continue

    if (r.recurrenceId !== "" || !r.rrule) {
      if (overlaps(r.startAt, r.endAt, from, until)) {
        items.push(toItem(r, r.startAt, r.endAt, `works:${r.id}`, r.recurrenceId !== "", nameByEmail))
      }
      continue
    }

    const occ = expandOccurrences(
      { start: r.startAt, end: r.endAt, isAllDay: r.isAllDay, tzid: r.tzid, rrule: r.rrule, exdates: r.exdates },
      from,
      until
    )
    if (occ === null) {
      if (overlaps(r.startAt, r.endAt, from, until)) items.push(toItem(r, r.startAt, r.endAt, `works:${r.id}`, true, nameByEmail))
      continue
    }
    const skip = overridden.get(`${r.calendarId}\u0000${r.uid}`)
    for (const o of occ) {
      if (skip?.has(o.key)) continue
      items.push(toItem(r, o.start, o.end, `works:${r.id}:${o.key}`, true, nameByEmail))
    }
  }
  return items
}
