// 주간보고의 주 — 서울 날짜로 센다. 순수 함수만(화면 · 서버 · 도구가 같이 쓴다).
//
// 주차 이름은 ISO 8601 이다: 월요일에 시작하고, 그 주 목요일이 든 해가 주차의 해다.
//   2026-12-28(월)~2027-01-03(일) → 2026-W53,  2027-01-04(월)~ → 2027-W01
// 달력 연도에 주 번호를 붙이면 2027-01-01 이 2027-W53 이 되어 같은 주가 두 줄로 갈린다(2026-12-31 고침).
// 서버 시간(Vercel 은 UTC)으로 세면 월요일 오전 9시 전이 지난주로 잡힌다.
import { addDays, isYmd, seoulToday } from "@/lib/task-series"

export interface ReportWeek {
  /** "2026-W53" */
  isoWeek: string
  /** 월요일 "YYYY-MM-DD" */
  start: string
  /** 금요일 — 화면에는 월~금으로 보인다 */
  friday: string
  /** 일요일 */
  end: string
}

const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"]
const dow = (ymd: string) => new Date(`${ymd}T00:00:00Z`).getUTCDay()
const dayNo = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`) / 86_400_000

/** 이 날짜가 든 주 */
export function weekOfDate(ymd: string): ReportWeek {
  const start = addDays(ymd, -((dow(ymd) + 6) % 7))
  const year = addDays(start, 3).slice(0, 4)
  // 1월 4일이 든 주가 늘 1주다
  const jan4 = `${year}-01-04`
  const firstMonday = addDays(jan4, -((dow(jan4) + 6) % 7))
  const no = (dayNo(start) - dayNo(firstMonday)) / 7 + 1
  return { isoWeek: `${year}-W${String(no).padStart(2, "0")}`, start, friday: addDays(start, 4), end: addDays(start, 6) }
}

/** 지금(서울) 주 */
export const thisWeek = (now: Date = new Date()): ReportWeek => weekOfDate(seoulToday(now))

/** n 주 옮긴다 — 지난주는 -1 */
export const shiftWeek = (week: ReportWeek, n: number): ReportWeek => weekOfDate(addDays(week.start, n * 7))

/** "2026-W53" → 주. 없는 주차("2025-W53")면 null */
export function weekFromIso(isoWeek: string): ReportWeek | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(isoWeek)
  if (!m || !isYmd(`${m[1]}-01-04`)) return null
  const week = weekOfDate(addDays(`${m[1]}-01-04`, (Number(m[2]) - 1) * 7))
  return week.isoWeek === isoWeek ? week : null
}

/** 저장 · 조회에 쓰는 시각 — 월요일 0시부터 일요일 끝까지(서울) */
export function weekBounds(week: ReportWeek): { from: Date; to: Date } {
  return { from: new Date(`${week.start}T00:00:00+09:00`), to: new Date(`${week.end}T23:59:59.999+09:00`) }
}

/** 시각이 이 주(서울)에 드나 */
export function inWeek(week: ReportWeek, at: Date | null | undefined): boolean {
  if (!at) return false
  const { from, to } = weekBounds(week)
  return at >= from && at <= to
}

/** "1.8(금)" */
export function shortDay(ymd: string): string {
  const [, m, d] = ymd.split("-").map(Number)
  return `${m}.${d}(${WEEKDAY[dow(ymd)]})`
}

/** "12.28(월)~1.1(금)" */
export const weekLabel = (week: Pick<ReportWeek, "start" | "friday">) => `${shortDay(week.start)}~${shortDay(week.friday)}`
