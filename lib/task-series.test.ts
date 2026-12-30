/**
 * 반복 업무의 날짜 · 담당 · 차례 규칙. 실행: pnpm test:unit
 * 실제 예(2026-12-30): 인턴 단톡방의 「창업보국 칼럼 초안」 — 매주 금요일, 셋이 차례로, 1/15 · 1/22 담당을 맞바꿈
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { addDays, buildRounds, deadlineAt, dueLabel, dueRoundIndexes, isYmd, MAX_ROUNDS, nthDueDate, roundsProblem, seoulToday } from "./task-series"

const COLUMN = buildRounds({ start: "2027-01-08", freq: "WEEKLY", end: { until: "2027-02-19" }, owners: ["양진우", "백승민", "정윤서"], rotate: true })

test("실제 예 — 금요일 일곱 번, 셋이 차례로", () => {
  assert.deepEqual(COLUMN.map((r) => [r.dueDate, r.assigneeIds.join()]), [
    ["2027-01-08", "양진우"], ["2027-01-15", "백승민"], ["2027-01-22", "정윤서"], ["2027-01-29", "양진우"],
    ["2027-02-05", "백승민"], ["2027-02-12", "정윤서"], ["2027-02-19", "양진우"],
  ])
  assert.ok(COLUMN.every((r) => deadlineAt(r.dueDate).getUTCDay() === 5))
  assert.deepEqual(buildRounds({ start: "2027-01-08", freq: "WEEKLY", end: { count: 7 }, owners: ["양진우", "백승민", "정윤서"], rotate: true }), COLUMN)
})

test("실제 예 — 둘째 · 셋째를 맞바꿔도 그 뒤 차례는 그대로", () => {
  const swapped = COLUMN.map((r, i) => (i === 1 ? { ...r, assigneeIds: ["정윤서"] } : i === 2 ? { ...r, assigneeIds: ["백승민"] } : r))
  assert.equal(roundsProblem(swapped), null)
  assert.deepEqual(swapped.map((r) => r.assigneeIds[0]), ["양진우", "정윤서", "백승민", "양진우", "백승민", "정윤서", "양진우"])
})

test("바뀐 실제 일정(12/30) — 1/1 은 일반 업무로 만들었고, 1/8 부터 2/19 까지 백승민 → 정윤서 → 양진우", () => {
  const byDate = buildRounds({ start: "2027-01-08", freq: "WEEKLY", end: { until: "2027-02-19" }, owners: ["백승민", "정윤서", "양진우"], rotate: true })
  assert.deepEqual(byDate.map((r) => [r.dueDate, r.assigneeIds.join()]), [
    ["2027-01-08", "백승민"], ["2027-01-15", "정윤서"], ["2027-01-22", "양진우"], ["2027-01-29", "백승민"],
    ["2027-02-05", "정윤서"], ["2027-02-12", "양진우"], ["2027-02-19", "백승민"],
  ])
  assert.deepEqual(buildRounds({ start: "2027-01-08", freq: "WEEKLY", end: { count: 7 }, owners: ["백승민", "정윤서", "양진우"], rotate: true }), byDate)
  assert.equal(roundsProblem(byDate), null)
})

test("함께 — 회차마다 모두", () => {
  const r = buildRounds({ start: "2027-01-08", freq: "BIWEEKLY", end: { count: 3 }, owners: ["a", "b"], rotate: false })
  assert.deepEqual(r.map((x) => [x.dueDate, x.assigneeIds]), [["2027-01-08", ["a", "b"]], ["2027-01-22", ["a", "b"]], ["2027-02-05", ["a", "b"]]])
})

test("매월 — 없는 날은 그달 마지막 날, 다음 달은 원래 날", () => {
  assert.deepEqual([0, 1, 2, 3].map((i) => nthDueDate("2027-01-31", "MONTHLY", i)), ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"])
  assert.equal(nthDueDate("2028-01-30", "MONTHLY", 1), "2028-02-29")
  assert.equal(nthDueDate("2026-12-29", "MONTHLY", 2), "2027-02-28")
})

test("서울 날짜 — UTC 로 전날 저녁이면 서울은 다음 날", () => {
  assert.equal(seoulToday(new Date("2027-01-08T14:59:59Z")), "2027-01-08")
  assert.equal(seoulToday(new Date("2027-01-08T15:00:00Z")), "2027-01-09")
  assert.equal(deadlineAt("2027-01-08").toISOString(), "2027-01-08T14:59:59.000Z")
  assert.equal(addDays("2026-12-31", 1), "2027-01-01")
  assert.equal(isYmd("2027-02-29"), false)
  assert.equal(dueLabel("2027-01-08", "2026-12-30"), "2027. 1/8 (금)")
})

const live = (madeUntil: number, skipped: number[] = []) =>
  COLUMN.map((r, i) => ({ ...r, skipped: skipped.includes(i), createdTaskAt: i <= madeUntil ? new Date() : null }))

test("차례 — 앞 회차 마감 다음 날부터", () => {
  assert.deepEqual(dueRoundIndexes(live(0), "2027-01-08"), [])
  assert.deepEqual(dueRoundIndexes(live(0), "2027-01-09"), [1])
  assert.deepEqual(dueRoundIndexes(live(1), "2027-01-09"), [])
})

test("차례 — 며칠 빠지면 밀린 회차까지, 건너뛴 회차는 빼고", () => {
  assert.deepEqual(dueRoundIndexes(live(0), "2027-01-24"), [1, 2, 3])
  assert.deepEqual(dueRoundIndexes(live(0, [1]), "2027-01-09"), [])
  assert.deepEqual(dueRoundIndexes(live(0, [1]), "2027-01-16"), [2])
})

test("쓸 수 없는 회차 목록", () => {
  assert.ok(roundsProblem([]))
  assert.ok(roundsProblem(COLUMN.map((r) => ({ ...r, skipped: true }))))
  assert.match(roundsProblem([COLUMN[1], COLUMN[0]])!, /2회차 마감일/)
  assert.match(roundsProblem([{ ...COLUMN[0], assigneeIds: [] }])!, /담당/)
  assert.equal(buildRounds({ start: "2027-01-08", freq: "WEEKLY", end: { count: 999 }, owners: ["a"], rotate: false }).length, MAX_ROUNDS)
  assert.deepEqual(buildRounds({ start: "2027-01-08", freq: "WEEKLY", end: { count: NaN }, owners: ["a"], rotate: false }), [])
})
