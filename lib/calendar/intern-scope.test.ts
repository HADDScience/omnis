/**
 * 인턴 캘린더 범위 — 본인 업무 마감만, 웍스 일정 · 그 밖의 묶음은 없다(2026-12-10 결정). 실행: pnpm test:unit
 * 서버(lib/calendar/items.ts internCalendarItems)와 화면(calendar-view.tsx)이 같은 함수로 묶음을 고른다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { CALENDAR_GROUPS, INTERN_CALENDAR_GROUPS, calendarGroupsFor } from "@/lib/calendar/types"
import { internApiAllowed, internToolAllowed } from "@/lib/access/intern-policy"

const ALL = CALENDAR_GROUPS.map((g) => g.key)

test("인턴은 업무 마감 묶음만 받는다 — 웍스를 달라고 해도 빠진다", () => {
  assert.deepEqual([...INTERN_CALENDAR_GROUPS], ["tasks"])
  assert.deepEqual(calendarGroupsFor(true, ALL), ["tasks"])
  assert.deepEqual(calendarGroupsFor(true, ["works"]), [])
  assert.deepEqual(calendarGroupsFor(true, ["works", "projects", "records", "crm", "finance", "reports"]), [])
})

test("직원은 고른 묶음 그대로", () => {
  assert.deepEqual(calendarGroupsFor(false, ALL), ALL)
  assert.deepEqual(calendarGroupsFor(false, ["works"]), ["works"])
})

test("인턴 — 캘린더 읽기만 열리고, 웍스 동기화 · 공개 범위 · list_calendar(웍스 일정 도구)는 닫힘", () => {
  assert.equal(internApiAllowed("/api/calendar", "GET"), true)
  assert.equal(internApiAllowed("/api/calendar/sync", "POST"), false)
  assert.equal(internApiAllowed("/api/calendar/calendars/abc", "PATCH"), false)
  assert.equal(internToolAllowed("list_calendar"), false)
  assert.equal(internToolAllowed("set_calendar_audience"), false)
})
