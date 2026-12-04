import assert from "node:assert/strict"
import test from "node:test"

import {
  afterAnswered,
  afterIgnored,
  batchText,
  confirmDoneKey,
  confirmDonePayload,
  DEFAULT_LIMITS,
  effectivePref,
  isIgnored,
  isQuietTime,
  isTurnedOff,
  levelAllows,
  levelForStreak,
  NEW_PREF,
  nextMorning,
  parseLimits,
  pickBatch,
  quoteLine,
  sendableAt,
  urgentAllowed,
  weekdayMsBetween,
} from "./rules"
import { parseUsers } from "./config"

// 2026-12-04 금 · 12-05 토 · 12-06 일 · 12-07 월
const seoul = (s: string) => new Date(`${s}+09:00`)

test("조용한 시간 — 평일 08:30~19:00 밖, 주말 종일", () => {
  assert.equal(isQuietTime(seoul("2026-12-04T18:59:59")), false)
  assert.equal(isQuietTime(seoul("2026-12-04T19:00:00")), true) // 금 19:00
  assert.equal(isQuietTime(seoul("2026-12-06T23:59:00")), true) // 일 23:59
  assert.equal(isQuietTime(seoul("2026-12-07T08:29:00")), true) // 월 08:29
  assert.equal(isQuietTime(seoul("2026-12-07T08:30:00")), false) // 월 08:30
  assert.equal(isQuietTime(seoul("2026-12-05T12:00:00")), true) // 토 낮
})

test("다음 평일 아침 · 보낼 수 있는 시각", () => {
  assert.deepEqual(nextMorning(seoul("2026-12-04T19:00:00")), seoul("2026-12-07T08:30:00")) // 금 저녁 → 월
  assert.deepEqual(nextMorning(seoul("2026-12-06T23:59:00")), seoul("2026-12-07T08:30:00")) // 일 밤 → 월
  assert.deepEqual(nextMorning(seoul("2026-12-07T08:29:00")), seoul("2026-12-07T08:30:00")) // 월 아침 전 → 그날
  assert.deepEqual(nextMorning(seoul("2026-12-07T08:30:00")), seoul("2026-12-08T08:30:00")) // 딱 그 시각 → 다음 날
  const noon = seoul("2026-12-07T12:00:00")
  assert.deepEqual(sendableAt(noon), noon)
  assert.deepEqual(sendableAt(seoul("2026-12-04T22:00:00")), seoul("2026-12-07T08:30:00"))
})

test("주말을 뺀 시간 · 무시 판정(48시간)", () => {
  const h = 3600_000
  assert.equal(weekdayMsBetween(seoul("2026-12-04T08:30:00"), seoul("2026-12-07T08:30:00")), 24 * h) // 금 08:30 → 월 08:30 = 금 15.5 + 월 8.5
  assert.equal(weekdayMsBetween(seoul("2026-12-05T00:00:00"), seoul("2026-12-07T00:00:00")), 0)
  // 금 08:30 에 보냄 → 화 08:30 이 48시간
  assert.equal(isIgnored(seoul("2026-12-04T08:30:00"), seoul("2026-12-08T08:29:00")), false)
  assert.equal(isIgnored(seoul("2026-12-04T08:30:00"), seoul("2026-12-08T08:30:00")), true)
  // 월 08:30 에 보냄 → 수 08:30
  assert.equal(isIgnored(seoul("2026-12-07T08:30:00"), seoul("2026-12-09T08:30:00")), true)
})

test("바로 보내기 — 하루 3번, 조용한 시간에는 안 된다", () => {
  const noon = seoul("2026-12-07T12:00:00")
  assert.equal(urgentAllowed(2, noon), true)
  assert.equal(urgentAllowed(3, noon), false)
  assert.equal(urgentAllowed(0, seoul("2026-12-07T20:00:00")), false)
})

test("줄이기 — 무시 수 → 단계, 답하면 한 단계 내림", () => {
  assert.deepEqual([0, 2, 3, 5, 6, 9, 10, 30].map(levelForStreak), [0, 0, 1, 1, 2, 2, 3, 3])
  const now = seoul("2026-12-07T08:30:00")
  let p = NEW_PREF
  for (let i = 0; i < 3; i++) p = afterIgnored(p, "confirm_done", now)
  assert.equal(p.level, 1)
  for (let i = 0; i < 7; i++) p = afterIgnored(p, "confirm_done", now)
  assert.equal(p.level, 3)
  assert.deepEqual(p.mutedUntil, new Date(now.getTime() + 30 * 86_400_000))
  assert.equal(isTurnedOff(p), false) // 풀릴 시각이 있으면 끈 것이 아니다
  // 멈춤이 풀리면 월요일만
  assert.equal(effectivePref(p, new Date(now.getTime() + 31 * 86_400_000)).level, 2)
  const a = afterAnswered({ ...p, level: 2, mutedUntil: null })
  assert.deepEqual([a.level, a.ignoredStreak], [1, 0])
  // 검토 요청은 멈춤까지 가지 않는다
  let r = NEW_PREF
  for (let i = 0; i < 12; i++) r = afterIgnored(r, "review_request", now)
  assert.equal(r.level, 2)
})

test("설정에서 끔 — 무시 · 답이 바꾸지 않는다", () => {
  const off = { ...NEW_PREF, level: 3, mutedUntil: null }
  assert.equal(isTurnedOff(off), true)
  assert.deepEqual(afterIgnored(off, "confirm_done", new Date()), off)
  assert.deepEqual(afterAnswered(off), off)
  assert.equal(levelAllows(off, seoul("2026-12-07T08:30:00")), false)
})

test("단계가 허락하는 날 — 이틀에 한 번 · 월요일만", () => {
  const mon = seoul("2026-12-07T08:30:00")
  const tue = seoul("2026-12-08T08:30:00")
  const wed = seoul("2026-12-09T08:30:00")
  assert.equal(levelAllows({ ...NEW_PREF, level: 1, lastSentAt: mon }, tue), false)
  assert.equal(levelAllows({ ...NEW_PREF, level: 1, lastSentAt: mon }, wed), true)
  assert.equal(levelAllows({ ...NEW_PREF, level: 2 }, mon), true)
  assert.equal(levelAllows({ ...NEW_PREF, level: 2 }, tue), false)
})

test("묶음 — 급한 것 · 종류 순서 · 오래된 순, 제안 세 장, 다섯 장까지", () => {
  const t = (m: number) => new Date(Date.UTC(2026, 11, 1, 0, m))
  const items = [
    { id: "p1", kind: "proposal" as const, priority: 1, createdAt: t(1) },
    { id: "p2", kind: "proposal" as const, priority: 1, createdAt: t(2) },
    { id: "p3", kind: "proposal" as const, priority: 1, createdAt: t(3) },
    { id: "p4", kind: "proposal" as const, priority: 1, createdAt: t(4) },
    { id: "c2", kind: "confirm_done" as const, priority: 1, createdAt: t(9) },
    { id: "c1", kind: "confirm_done" as const, priority: 1, createdAt: t(5) },
    { id: "r1", kind: "review_request" as const, priority: 1, createdAt: t(8) },
    { id: "u0", kind: "route_attached" as const, priority: 0, createdAt: t(9) },
  ]
  assert.deepEqual(pickBatch(items).map((i) => i.id), ["u0", "r1", "c1", "c2", "p1"])
  assert.deepEqual(pickBatch(items, { ...DEFAULT_LIMITS, batchMax: 20 }).map((i) => i.id), ["u0", "r1", "c1", "c2", "p1", "p2", "p3"])
})

test("글 — 한 건은 그 질문, 여러 건은 건수 · 인용 60자", () => {
  assert.equal(batchText(["「A」 이제 끝났나요?"]), "「A」 이제 끝났나요?")
  assert.equal(batchText(["a", "b", "c"]), "확인할 게 3건 있어요.")
  assert.equal(quoteLine("가".repeat(61)), `${"가".repeat(60)}…`)
  assert.equal(quoteLine("  줄\n바꿈  "), "줄 바꿈")
})

test("완료 확인 다시 묻기 — 「아직이요」 세 번을 넘으면 버튼을 뺀다", () => {
  const p = confirmDonePayload({ taskId: "t1", taskName: "보고서", laterCount: 0 })
  assert.equal(p.question, "「보고서」 이제 끝났나요?")
  assert.deepEqual(p.options.map((o) => o.key), ["confirm_done", "later"])
  assert.equal(p.quote, undefined)
  assert.deepEqual(confirmDonePayload({ taskId: "t1", taskName: "보고서", laterCount: 3 }).options.map((o) => o.key), ["confirm_done"])
})

test("dedupe 키 — 같은 미룸은 같은 키, 다시 물으면 번호", () => {
  const at = new Date("2026-12-07T23:30:00.000Z")
  assert.equal(confirmDoneKey("n1", at), "confirm_done:n1:2026-12-07T23:30:00.000Z")
  assert.equal(confirmDoneKey("n1", at, 1), "confirm_done:n1:2026-12-07T23:30:00.000Z:1")
  assert.notEqual(confirmDoneKey("n1", at), confirmDoneKey("n1", new Date(at.getTime() + 1)))
})

test("설정 값 — 잘못된 칸은 기본값, 받는 사람은 문자열만", () => {
  assert.deepEqual(parseLimits(null), DEFAULT_LIMITS)
  const l = parseLimits({ batchMax: 2, urgentPerDay: "x", dayStart: [9, 0], quietFrom: [25, 0] })
  assert.equal(l.batchMax, 2)
  assert.equal(l.urgentPerDay, DEFAULT_LIMITS.urgentPerDay)
  assert.deepEqual(l.dayStart, [9, 0])
  assert.deepEqual(l.quietFrom, DEFAULT_LIMITS.quietFrom)
  assert.deepEqual(parseUsers(["a", 1, "", "b"]), ["a", "b"])
  assert.deepEqual(parseUsers("a"), [])
})
