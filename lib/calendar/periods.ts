/**
 * 점(하루 · 시각에 놓인 일정)과 기간(여러 날에 걸친 것)을 나누고, 기간을 달력에 어떻게 둘지 정한다.
 * 화면이 쓰는 순수 함수 — DB 를 부르지 않는다. mydocs/tech/calendar.md 4d
 *
 * - 기간 = 종일이면서 이틀 이상, 또는 시각이 있어도 24시간 이상. 나머지는 점이다(밤을 넘기는 회식도 점)
 * - 그 달을 처음부터 끝까지 덮는 기간(해를 넘는 지원사업 …)은 달 제목 옆 알약 속으로 — 어느 달을 열어도 같아서
 * - 그 달 안에서 시작하거나 끝나는 기간은 주마다 칸 바닥의 얇은 선으로
 */

import { itemDayKeys, itemSpan } from "@/lib/calendar/grid"
import type { CalendarItem } from "@/lib/calendar/types"

const DAY_MS = 86_400_000

type Spanned = Pick<CalendarItem, "start" | "end" | "allDay">

export function isPeriod(item: Spanned): boolean {
  const { first, last } = itemSpan(item)
  if (first === last) return false
  if (item.allDay) return true
  return new Date(item.end).getTime() - new Date(item.start).getTime() >= DAY_MS
}

/** monthFirst · monthLast — 그 달의 첫날 · 마지막 날("YYYY-MM-DD") */
export function splitMonth<T extends Spanned>(
  items: T[],
  monthFirst: string,
  monthLast: string
): { points: T[]; fullMonth: T[]; rails: T[] } {
  const points: T[] = []
  const fullMonth: T[] = []
  const rails: T[] = []
  for (const i of items) {
    if (!isPeriod(i)) {
      points.push(i)
      continue
    }
    const { first, last } = itemSpan(i)
    if (first <= monthFirst && last >= monthLast) fullMonth.push(i)
    else rails.push(i)
  }
  return { points, fullMonth, rails }
}

/** 한 주 안에 그릴 기간 선 한 토막. 칸 번호는 0(일)~6(토) */
export type RailSegment<T> = { item: T; startCol: number; endCol: number; lane: number; label: boolean }

/** 칸 바닥에 쌓는 선은 셋까지 — 넘치는 기간은 그날 목록의 「진행 중인 기간」 에 있다 */
export const MAX_RAIL_LANES = 3

/**
 * 한 주(weekKeys 7칸)에 걸린 기간 선을 줄에 나눠 담는다. 겹치면 아래 줄로, 먼저 시작하고 긴 것이 위 줄.
 * 이름(label)은 그 기간이 시작하는 칸에만 — 격자보다 먼저 시작했으면 격자 첫 주에 한 번 붙인다(안 그러면 이름이 어디에도 없다)
 */
export function weekRails<T extends Spanned & { id: string }>(rails: T[], weekKeys: string[], gridFirst: string): RailSegment<T>[] {
  const w0 = weekKeys[0]
  const w6 = weekKeys[weekKeys.length - 1]
  const raw: Omit<RailSegment<T>, "lane">[] = []
  for (const item of rails) {
    const { first, last } = itemSpan(item)
    if (last < w0 || first > w6) continue
    const startCol = first <= w0 ? 0 : weekKeys.indexOf(first)
    const endCol = last >= w6 ? weekKeys.length - 1 : weekKeys.indexOf(last)
    const label = first >= w0 || (first < gridFirst && w0 === gridFirst)
    raw.push({ item, startCol, endCol, label })
  }
  raw.sort((a, b) => a.startCol - b.startCol || b.endCol - a.endCol || a.item.id.localeCompare(b.item.id))
  const laneEnds: number[] = []
  const out: RailSegment<T>[] = []
  for (const s of raw) {
    let lane = laneEnds.findIndex((end) => end < s.startCol)
    if (lane === -1) lane = laneEnds.length
    laneEnds[lane] = s.endCol
    if (lane < MAX_RAIL_LANES) out.push({ ...s, lane })
  }
  return out
}

function byTime(a: CalendarItem, b: CalendarItem) {
  return Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start) || a.title.localeCompare(b.title)
}

/**
 * 그날 목록 — 점과 그날 시작하는 기간은 목록에, 그 밖에 그날에 걸친 기간은 접힌 「진행 중인 기간」 으로.
 * 그날 시작하는 기간을 목록에 두는 것은, 사흘짜리 박람회가 첫날 목록에서까지 접혀 버리지 않게 하려고다
 */
export function dayAgenda(items: CalendarItem[], key: string): { items: CalendarItem[]; ongoing: CalendarItem[] } {
  const list: CalendarItem[] = []
  const ongoing: CalendarItem[] = []
  for (const i of items) {
    if (!isPeriod(i)) {
      if (itemDayKeys(i).includes(key)) list.push(i)
      continue
    }
    const { first, last } = itemSpan(i)
    if (first === key) list.push(i)
    else if (first < key && key <= last) ongoing.push(i)
  }
  return { items: list.sort(byTime), ongoing: ongoing.sort(byTime) }
}
