import { test } from "node:test"
import assert from "node:assert/strict"
import { fallbackMeetingDraft, findDate, findTimes, groundMeetingDraft, meetingCommandBody } from "./meeting-draft"

const people = [
  { id: "u1", name: "정우창" },
  { id: "u2", name: "허채정" },
  { id: "u3", name: "사원1" },
]
const TODAY = "2026-12-09"

test("명령 — /회의록 뒤 글만. 붙여 쓴 것 · 다른 명령은 아니다", () => {
  assert.equal(meetingCommandBody("/회의록 주간회의 정리"), "주간회의 정리")
  assert.equal(meetingCommandBody("  /회의록\n1. 안건"), "1. 안건")
  assert.equal(meetingCommandBody("/회의록"), "")
  assert.equal(meetingCommandBody("/회의록정리"), null)
  assert.equal(meetingCommandBody("/업무 회의록 정리"), null)
})

test("날짜 · 시각 — 여러 쓰는 법, 없으면 null", () => {
  assert.equal(findDate("2026.12.3 회의", TODAY), "2026-12-03")
  assert.equal(findDate("12월 8일 미팅", TODAY), "2026-12-08")
  assert.equal(findDate("12/7 방문", TODAY), "2026-12-07")
  assert.equal(findDate("어제 회의", TODAY), "2026-12-08")
  assert.equal(findDate("10:00~11:30 회의", TODAY), null)
  assert.equal(findDate("안건 두 개", TODAY), null)
  assert.deepEqual(findTimes("10:00~11:30"), { start: "10:00", end: "11:30" })
  assert.deepEqual(findTimes("오후 2시~3시 반"), { start: "14:00", end: "15:30" })
  assert.deepEqual(findTimes("10시 회의"), { start: "10:00", end: null })
  assert.deepEqual(findTimes("안건 2개"), { start: null, end: null })
})

test("규칙 나누기 — 머리말 · 번호 목록 · 들여 쓴 메모 · 참고할 점, 모르는 칸은 비운다", () => {
  const d = fallbackMeetingDraft(
    ["시험기관 외부 미팅", "일시: 12/8 10:00~11:30", "장소: 본사 회의실", "기관: 시험기관", "참석: 정우창, 손님(시험기관)", "1. 공동 실험 범위", "  - 샘플 두 종 먼저", "2. 일정", "참고할 점: 장비 담당과 먼저 연락"].join("\n"),
    people,
    TODAY
  )
  assert.equal(d.kind, "external_meeting")
  assert.equal(d.title, "시험기관 외부 미팅")
  assert.equal(d.date, "2026-12-08")
  assert.equal(d.startTime, "10:00")
  assert.equal(d.endTime, "11:30")
  assert.equal(d.place, "본사 회의실")
  assert.equal(d.orgText, "시험기관")
  assert.deepEqual(d.inside, ["u1"])
  assert.deepEqual(d.outside, [{ name: "손님", affiliation: "시험기관" }])
  assert.deepEqual(d.agenda, [
    { title: "공동 실험 범위", notes: ["샘플 두 종 먼저"], ownerUserId: null },
    { title: "일정", notes: [], ownerUserId: null },
  ])
  assert.equal(d.takeaways, "장비 담당과 먼저 연락")

  // 안건 속 「업체」 는 자리(외부 미팅)를 뜻하지 않는다
  assert.equal(fallbackMeetingDraft("주간회의\n1. 인쇄 업체 두 곳 비교", people, TODAY).kind, "internal")
  assert.equal(fallbackMeetingDraft("시험기관 미팅", people, TODAY).kind, "external_meeting")

  const bare = fallbackMeetingDraft("리플렛 시안 이야기함", people, TODAY)
  assert.equal(bare.title, "리플렛 시안 이야기함")
  assert.equal(bare.kind, null)
  assert.equal(bare.date, null)
  assert.equal(bare.place, null)
  assert.deepEqual(bare.agenda, [])
})

test("AI 응답 다듬기 — 원문에 없는 장소 · 사람 · 시각 · 안건은 버린다", () => {
  const body = "주간회의 12/9 10시~11시. 참석 정우창, 허채정. 1. 리플렛 최종본(채정) 2. 과제 결과 통보"
  const d = groundMeetingDraft(
    {
      kind: "internal",
      title: "주간회의",
      date: "2026-12-09",
      startTime: "10:00",
      endTime: "11:00",
      place: "본사 3층 회의실",
      attendees: [{ name: "정우창" }, { name: "허채정" }, { name: "김지어", affiliation: "가상회사" }],
      agenda: [
        { title: "리플렛 최종본", owner: "허채정", notes: ["최종본 합의", "인쇄 업체 선정과 견적 비교"] },
        { title: "과제 결과 통보" },
        { title: "신제품 출시 마케팅 전략 수립" },
      ],
      takeaways: "예산 증액 필요",
    },
    body,
    people,
    TODAY
  )
  assert.equal(d.kind, "internal")
  assert.equal(d.title, "주간회의")
  assert.equal(d.date, "2026-12-09")
  assert.equal(d.startTime, "10:00")
  assert.equal(d.endTime, "11:00")
  assert.equal(d.place, null, "원문에 장소가 없다")
  assert.deepEqual(d.inside, ["u1", "u2"])
  assert.deepEqual(d.outside, [], "원문에 없는 사람")
  assert.deepEqual(
    d.agenda.map((a) => a.title),
    ["리플렛 최종본", "과제 결과 통보"]
  )
  assert.equal(d.agenda[0].ownerUserId, "u2")
  assert.deepEqual(d.agenda[0].notes, [], "메모는 원문에 없다")
  assert.equal(d.takeaways, null)
})

test("AI 응답 다듬기 — 날짜가 원문에 없으면 비우고, 모양이 틀린 응답은 빈 초안", () => {
  const d = groundMeetingDraft({ kind: "party", date: "2026-12-01", startTime: "25:00", attendees: "정우창" }, "리플렛 회의", people, TODAY)
  assert.equal(d.kind, null)
  assert.equal(d.date, null)
  assert.equal(d.startTime, null)
  assert.deepEqual(d.inside, [])
  assert.deepEqual(groundMeetingDraft(null, "x", people, TODAY).agenda, [])
})
