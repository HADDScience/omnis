/** 주간보고의 주 — 서울 날짜 · ISO 주차. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"
import { inWeek, shiftWeek, thisWeek, weekBounds, weekFromIso, weekLabel, weekOfDate } from "./weekly-report-week"

test("연말연시 — 한 주가 두 이름으로 갈리지 않는다", () => {
  for (const d of ["2026-12-28", "2026-12-31", "2027-01-01", "2027-01-03"]) assert.equal(weekOfDate(d).isoWeek, "2026-W53", d)
  for (const d of ["2027-01-04", "2027-01-08", "2027-01-10"]) assert.equal(weekOfDate(d).isoWeek, "2027-W01", d)
  assert.equal(weekOfDate("2024-12-30").isoWeek, "2025-W01")
  assert.equal(weekOfDate("2027-12-31").isoWeek, "2027-W52")
  assert.equal(weekOfDate("2028-01-02").isoWeek, "2027-W52")
  assert.deepEqual(weekOfDate("2027-01-01"), { isoWeek: "2026-W53", start: "2026-12-28", friday: "2027-01-01", end: "2027-01-03" })
  assert.equal(weekLabel(weekOfDate("2027-01-01")), "12.28(월)~1.1(금)")
})

test("서울 시간 — 월요일 오전 9시 전(UTC 로는 일요일)도 이번 주", () => {
  assert.equal(thisWeek(new Date("2027-01-03T14:59:59Z")).isoWeek, "2026-W53") // 일 23:59 KST
  assert.equal(thisWeek(new Date("2027-01-03T15:00:00Z")).isoWeek, "2027-W01") // 월 00:00 KST
  assert.equal(thisWeek(new Date("2027-01-03T23:30:00Z")).isoWeek, "2027-W01") // 월 08:30 KST
  const w = weekOfDate("2027-01-08")
  assert.equal(weekBounds(w).from.toISOString(), "2027-01-03T15:00:00.000Z")
  assert.equal(inWeek(w, new Date("2027-01-08T23:59:59+09:00")), true)
  assert.equal(inWeek(w, new Date("2027-01-11T00:00:00+09:00")), false)
  assert.equal(inWeek(w, null), false)
})

test("옮기기 · 이름에서 되돌리기 — 없는 주차는 null", () => {
  assert.equal(shiftWeek(weekOfDate("2027-01-08"), -1).isoWeek, "2026-W53")
  for (let w = weekOfDate("2024-01-01"), i = 0; i < 260; i++, w = shiftWeek(w, 1)) assert.deepEqual(weekFromIso(w.isoWeek), w)
  for (const bad of ["2025-W53", "2027-W53", "2027-W00", "2027-01", ""]) assert.equal(weekFromIso(bad), null, bad)
})
