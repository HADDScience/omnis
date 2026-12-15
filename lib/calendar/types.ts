/**
 * 캘린더 화면과 API 가 같이 쓰는 모양. 서버 코드(prisma)를 끌어오지 않는다 — 클라이언트도 import 한다.
 */

/** 화면에서 켜고 끄는 단위. 웍스는 캘린더마다 따로 켜고 끈다 */
export type CalendarGroup = "tasks" | "projects" | "records" | "crm" | "finance" | "reports" | "works"

export const CALENDAR_GROUPS: { key: CalendarGroup; label: string; defaultOn: boolean }[] = [
  { key: "works", label: "웍스 일정", defaultOn: true },
  { key: "tasks", label: "업무 마감", defaultOn: true },
  { key: "projects", label: "프로젝트", defaultOn: true },
  { key: "records", label: "회사 기록", defaultOn: true },
  { key: "crm", label: "견적 · 샘플 · 출고", defaultOn: false },
  { key: "finance", label: "세금계산서 · 입금", defaultOn: false },
  { key: "reports", label: "내 주간보고", defaultOn: false },
]

export type CalendarItem = {
  /** 회차마다 고유하다. 반복 일정은 `works:{행 id}:{원래 시각}` */
  id: string
  group: CalendarGroup
  /** 짧은 꼬리표 — 마감 · 견적 · 출고 … 웍스는 캘린더 이름 */
  tag: string
  title: string
  /** ISO. 종일이면 서울 자정 */
  start: string
  /** ISO, 끝은 포함하지 않는다. 종일이면 마지막 날 다음 서울 자정 */
  end: string
  allDay: boolean
  /** 옴니스 안의 원본. 웍스 일정은 null */
  href: string | null
  /** 웍스 캘린더 id — 화면에서 캘린더별로 켜고 끈다 */
  calendarId?: string
  /** 완료 · 취소처럼 흐리게 그릴 것 */
  muted?: boolean
  recurring?: boolean
  location?: string | null
  description?: string | null
  /** 웍스 일정의 주관(ORGANIZER). name 은 참석자 CN 이나 옴니스 사용자 이름에서 찾고, 없으면 null */
  organizer?: CalendarPerson | null
  /** 웍스 일정의 참석자(ATTENDEE) */
  attendees?: CalendarPerson[]
}

export type CalendarPerson = { email: string | null; name: string | null; partstat: string | null }

/** 웍스 캘린더 웹 — 일정 하나로 바로 가는 주소는 없어 캘린더 첫 화면으로 보낸다 */
export const WORKS_CALENDAR_URL = "https://calendar.worksmobile.com"

export type CalendarSource = {
  id: string
  displayName: string
  audience: "ALL" | "ADMIN"
  syncedAt: string | null
  /** 관리자에게만 실린다 */
  lastError?: string | null
}

/**
 * 인턴 캘린더 — 본인 업무 범위(lib/access/principal.ts internScopeFor: 맡은 · 만든 · grant 받은 업무와 그 하위)의
 * 마감만. 웍스 일정 · 프로젝트 · 회사 기록 · CRM · 세금계산서 · 주간보고는 하나도 보이지 않는다(2026-12-10 결정).
 */
export const INTERN_CALENDAR_GROUPS: readonly CalendarGroup[] = ["tasks"]

/** 이 사람이 받을 수 있는 묶음 — 인턴은 INTERN_CALENDAR_GROUPS 안에서만. 화면 거르개와 서버(getCalendarItems)가 같이 쓴다 */
export function calendarGroupsFor(intern: boolean, groups: readonly CalendarGroup[]): CalendarGroup[] {
  return intern ? groups.filter((g) => INTERN_CALENDAR_GROUPS.includes(g)) : [...groups]
}

export type CalendarResponse = {
  items: CalendarItem[]
  calendars: CalendarSource[]
  /** 웍스 연동이 설정돼 있는가 — 없으면 화면이 안내만 한다 */
  worksConfigured: boolean
}
