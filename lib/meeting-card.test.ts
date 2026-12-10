import { test } from "node:test"
import assert from "node:assert/strict"
import { meetingCardOf, meetingCardUserIds, meetingPushText } from "./meeting-card"
import { seoulInstant } from "./meeting-note-format"

const names: Record<string, string> = { u1: "팀장", u2: "사원1" }
const nameOf = (id: string) => names[id]

const row = (over: Record<string, unknown> = {}) => ({
  id: "n1",
  kind: "external_meeting",
  title: "시험기관 미팅",
  allDay: false,
  startsAt: seoulInstant("2026-12-08", "10:00"),
  endsAt: seoulInstant("2026-12-08", "11:30"),
  place: "본사 회의실",
  orgText: "시험기관",
  attendees: [{ userId: "u1" }, { userId: "gone" }, { name: "손님", affiliation: "시험기관" }, { name: "혼자" }],
  agenda: [
    { ownerUserId: "u2", title: "공동 실험 범위", notes: ["샘플 두 종 먼저"] },
    { ownerUserId: null, title: "일정", notes: [] },
    { title: "  " },
  ],
  takeaways: "장비 담당과 먼저 연락",
  ...over,
})

test("카드 — 일시(서울) · 장소 · 기관 · 참석(모르는 사람은 뺀다) · 안건 담당 이름", () => {
  const c = meetingCardOf(row(), nameOf)
  assert.equal(c.kindLabel, "외부 미팅")
  assert.equal(c.when, "2026.12.08(화) 10:00~11:30")
  assert.equal(c.place, "본사 회의실")
  assert.equal(c.orgText, "시험기관")
  assert.deepEqual(c.attendees, ["팀장", "손님(시험기관)", "혼자"])
  assert.deepEqual(c.agenda, [
    { title: "공동 실험 범위", owner: "사원1", notes: ["샘플 두 종 먼저"] },
    { title: "일정", owner: null, notes: [] },
  ])
  assert.equal(c.takeaways, "장비 담당과 먼저 연락")
})

test("카드 — 하루 종일은 「종일」, 끝 없는 시각은 시작만", () => {
  assert.equal(meetingCardOf(row({ allDay: true, startsAt: seoulInstant("2026-12-09", null), endsAt: null }), nameOf).when, "2026.12.09(수) 종일")
  assert.equal(meetingCardOf(row({ endsAt: null }), nameOf).when, "2026.12.08(화) 10:00")
  // 화면이 받은 글자 날짜(JSON)도 같다
  assert.equal(meetingCardOf(row({ startsAt: seoulInstant("2026-12-08", "10:00").toISOString() }), nameOf).when, "2026.12.08(화) 10:00~11:30")
})

test("카드 — 내부 회의에는 기관 · 참고할 점을 싣지 않는다. 모양이 어긋난 칸은 비운다", () => {
  const c = meetingCardOf(row({ kind: "internal" }), nameOf)
  assert.equal(c.orgText, null)
  assert.equal(c.takeaways, null)
  const bad = meetingCardOf(row({ kind: "party", attendees: "x", agenda: null, place: "" }), nameOf)
  assert.equal(bad.kind, "internal")
  assert.deepEqual(bad.attendees, [])
  assert.deepEqual(bad.agenda, [])
  assert.equal(bad.place, null)
})

test("사람 id 모으기 · 알림 미리보기는 제목만", () => {
  assert.deepEqual(meetingCardUserIds(row()).sort(), ["gone", "u1", "u2"])
  assert.equal(meetingPushText({ kind: "internal", title: "주간회의" }), "[회의록 · 내부 회의] 주간회의")
})

test("카드 — 기사화 여부. 칸이 없거나 모르는 값이면 미정", () => {
  assert.deepEqual([meetingCardOf(row({ pressPlan: "planned" }), nameOf)].map((c) => [c.pressPlan, c.pressLabel]), [["planned", "기사화"]])
  assert.equal(meetingCardOf(row({ pressPlan: "none" }), nameOf).pressLabel, "안 함")
  assert.equal(meetingCardOf(row(), nameOf).pressPlan, "undecided")
  assert.equal(meetingCardOf(row({ pressPlan: "x" }), nameOf).pressLabel, "미정")
})
