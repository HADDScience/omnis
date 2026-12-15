/** 점 · 기간 나누기와 주마다 기간 선 줄 나누기. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"

import { fromWall } from "@/lib/calendar/time"
import { MAX_RAIL_LANES, dayAgenda, isPeriod, splitMonth, weekRails } from "@/lib/calendar/periods"
import type { CalendarItem } from "@/lib/calendar/types"

const seoul = (y: number, mo: number, d: number, h = 0, mi = 0) =>
  fromWall({ year: y, month: mo, day: d, hour: h, minute: mi, second: 0 }, "Asia/Seoul").toISOString()

let n = 0
const item = (start: string, end: string, allDay: boolean, title = `일정${++n}`): CalendarItem => ({
  id: title, group: "works", tag: "회사", title, start, end, allDay, href: null,
})
/** 종일 — d1 부터 d2 까지(포함) */
const days = (m: number, d1: number, d2: number, title?: string) => item(seoul(2026, m, d1), seoul(2026, m, d2 + 1), true, title)

test("isPeriod — 종일 하루 · 밤을 넘기는 짧은 일정은 점, 종일 이틀 · 24시간 이상은 기간", () => {
  assert.equal(isPeriod(days(11, 12, 12)), false)
  assert.equal(isPeriod(days(11, 12, 13)), true)
  assert.equal(isPeriod(item(seoul(2026, 11, 12, 18), seoul(2026, 11, 13, 2), false)), false)
  assert.equal(isPeriod(item(seoul(2026, 11, 12, 9), seoul(2026, 11, 13, 9), false)), true)
  assert.equal(isPeriod(item(seoul(2026, 11, 12, 9), seoul(2026, 11, 12, 10), false)), false)
})

test("splitMonth — 달 전부를 덮는 기간은 알약, 달 안에서 시작 · 끝나는 기간은 선", () => {
  const year = item(seoul(2026, 1, 1), seoul(2027, 1, 1), true, "올해 지원사업")
  const exactMonth = days(11, 1, 30, "11월 내내")
  const startsIn = item(seoul(2026, 11, 9), seoul(2026, 12, 20), true, "11/9 시작")
  const endsIn = item(seoul(2026, 10, 1), seoul(2026, 11, 3), true, "11/2 끝")
  const point = days(11, 12, 12, "하루")
  const r = splitMonth([year, exactMonth, startsIn, endsIn, point], "2026-11-01", "2026-11-30")
  assert.deepEqual(r.fullMonth.map((i) => i.title), ["올해 지원사업", "11월 내내"])
  assert.deepEqual(r.rails.map((i) => i.title), ["11/9 시작", "11/2 끝"])
  assert.deepEqual(r.points.map((i) => i.title), ["하루"])
})

// 2026-11 격자 둘째 주: 11/8(일) ~ 11/14(토)
const week2 = ["2026-11-08", "2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-14"]
const GRID_FIRST = "2026-11-01"

test("weekRails — 주에 걸친 토막, 시작 칸에만 이름, 겹치면 아래 줄", () => {
  const a = days(11, 9, 11, "A") // 월~수
  const b = days(11, 10, 20, "B") // 화~다음 주
  const c = days(11, 12, 13, "C") // 목~금 — A 가 끝난 뒤라 A 의 줄을 다시 쓴다
  const d = days(11, 2, 9, "D") // 지난주부터 월요일까지 — 이번 주 시작 칸이 아니라 이름 없음
  const segs = weekRails([a, b, c, d], week2, GRID_FIRST)
  const by = Object.fromEntries(segs.map((s) => [s.item.title, s]))
  assert.deepEqual([by.D.startCol, by.D.endCol, by.D.label], [0, 1, false])
  assert.deepEqual([by.A.startCol, by.A.endCol, by.A.label], [1, 3, true])
  assert.deepEqual([by.B.startCol, by.B.endCol, by.B.label], [2, 6, true])
  assert.deepEqual([by.C.startCol, by.C.endCol], [4, 5])
  // D(0~1) 첫 줄, A(1~3) 는 D 와 겹쳐 둘째 줄, B(2~6) 는 D 가 끝난 첫 줄, C(4~5) 는 A 가 끝난 둘째 줄
  assert.deepEqual([by.D.lane, by.A.lane, by.B.lane, by.C.lane], [0, 1, 0, 1])
})

test("weekRails — 격자보다 먼저 시작한 기간은 첫 주에 한 번 이름을 붙인다, 줄은 셋까지", () => {
  const before = item(seoul(2026, 10, 20), seoul(2026, 11, 5), true, "10월부터")
  const first = ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-07"]
  assert.equal(weekRails([before], first, GRID_FIRST)[0].label, true)
  const many = [1, 2, 3, 4, 5].map((k) => days(11, 9, 10, `겹침${k}`))
  const segs = weekRails(many, week2, GRID_FIRST)
  assert.equal(segs.length, MAX_RAIL_LANES)
  // 이 주에 안 걸리는 기간은 없다
  assert.equal(weekRails([days(11, 20, 22)], week2, GRID_FIRST).length, 0)
})

test("dayAgenda — 점과 그날 시작하는 기간은 목록에, 이어지는 기간은 접는다", () => {
  const point = item(seoul(2026, 11, 12, 14), seoul(2026, 11, 12, 15), false, "미팅")
  const allDay = days(11, 12, 12, "종일 행사")
  const starts = days(11, 12, 14, "박람회")
  const ongoing = days(11, 1, 30, "지원사업")
  const other = days(11, 13, 13, "다음 날")
  const r = dayAgenda([point, allDay, starts, ongoing, other], "2026-11-12")
  assert.deepEqual(r.items.map((i) => i.title), ["박람회", "종일 행사", "미팅"])
  assert.deepEqual(r.ongoing.map((i) => i.title), ["지원사업"])
  // 박람회 둘째 날에는 접힌 쪽
  assert.deepEqual(dayAgenda([starts], "2026-11-13").ongoing.map((i) => i.title), ["박람회"])
})
