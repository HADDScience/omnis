import { test } from "node:test"
import assert from "node:assert/strict"
import { formatMeetingNote, meetingDateLabel, meetingWhenLabel, meetingUserIds, meetingVisibility, seoulInstant } from "./meeting-note-format"
import { CreateMeetingNoteSchema, MeetingNoteInputSchema, type MeetingNoteInput } from "./schemas/meeting-note"
import { visibilityOf } from "./objects/change"
import { meetingType } from "./objects/types/meeting"

const names: Record<string, string> = { u1: "팀장", u2: "사원1" }
const ctx = { nameOf: (id: string) => names[id] ?? "?" }

const base = (over: Record<string, unknown> = {}): MeetingNoteInput =>
  MeetingNoteInputSchema.parse({
    kind: "internal",
    title: "주간회의",
    date: "2026-12-09",
    attendees: [{ userId: "u1" }, { userId: "u2" }],
    agenda: [{ title: "안건", notes: [] }],
    ...over,
  })

test("날짜 이름표 · 서울 시각", () => {
  assert.equal(meetingDateLabel("2026-12-09"), "2026.12.09(수)")
  assert.equal(seoulInstant("2026-12-09", "10:30").toISOString(), "2026-12-09T01:30:00.000Z")
  assert.equal(seoulInstant("2026-12-09", null).toISOString(), "2026-12-08T15:00:00.000Z")
})

test("종일 — 시각이 없으면 캘린더 일정처럼 「종일」 로 적는다", () => {
  assert.equal(meetingWhenLabel("2026-12-09", null, null), "2026.12.09(수) 종일")
  assert.equal(meetingWhenLabel("2026-12-09", "10:00", null), "2026.12.09(수) 10:00")
  assert.equal(meetingWhenLabel("2026-12-09", "10:00", "11:30"), "2026.12.09(수) 10:00~11:30")
  assert.match(formatMeetingNote(base(), ctx), /\n- 일시: 2026\.12\.09\(수\) 종일\n/)
})

test("내부 회의 — 사람별 묶음, 참석자 순서, 담당 없는 안건은 맨 앞", () => {
  const note = base({
    startTime: "10:15",
    endTime: "11:50",
    agenda: [
      { ownerUserId: "u2", title: "리플렛", notes: ["최종본 합의", ""] },
      { ownerUserId: null, title: "공통 안건", notes: [] },
      { ownerUserId: "u1", title: "과제 현황", notes: ["결과 통보 일정"] },
    ],
  })
  assert.equal(
    formatMeetingNote(note, ctx),
    [
      "[회의록 · 내부 회의] 주간회의",
      "- 일시: 2026.12.09(수) 10:15~11:50\n- 참석: 팀장, 사원1\n- 기사화: 미정",
      "1. 공통 안건",
      "[팀장]\n1. 과제 현황\n   - 결과 통보 일정",
      "[사원1]\n1. 리플렛\n   - 최종본 합의",
    ].join("\n\n")
  )
})

test("외부 자리 — 기관 · 외부 참석자 · 참고할 점. 내부 회의는 기관 · 참고할 점을 쓰지 않는다", () => {
  const ext = base({
    kind: "event",
    title: "세미나 Review",
    place: "센터 2층",
    orgText: "기술보증기금",
    attendees: [{ userId: "u1" }, { name: "연사", affiliation: "기관" }, { name: "손님" }],
    agenda: [{ title: "제도 소개", notes: ["가이드북 참고"] }],
    takeaways: "은행 여러 곳 금리 비교",
  })
  const text = formatMeetingNote(ext, ctx)
  assert.match(text, /^\[회의록 · 행사 · 교육 · 세미나\] 세미나 Review\n/)
  // 채팅 말풍선은 맨 글자라 마크다운 표시를 쓰지 않는다 — # 은 업무 언급으로 읽힌다
  assert.doesNotMatch(text, /\*\*|#/)
  assert.match(text, /- 장소: 센터 2층\n- 기관: 기술보증기금\n- 참석: 팀장\n- 외부 참석: 연사\(기관\), 손님/)
  assert.match(text, /1\. 제도 소개\n {3}- 가이드북 참고/)
  assert.match(text, /\n참고할 점\n은행 여러 곳 금리 비교$/)
  const internal = formatMeetingNote(base({ orgText: "기관", takeaways: "숨김" }), ctx)
  assert.doesNotMatch(internal, /기관|참고할 점/)
})

test("입력 규칙 — 안건 하나 이상, 시각 순서, 같은 사람 두 번", () => {
  const bad = (over: Record<string, unknown>) =>
    MeetingNoteInputSchema.safeParse({ kind: "internal", title: "t", date: "2026-12-09", attendees: [], agenda: [{ title: "a", notes: [] }], ...over })
  assert.equal(bad({}).success, true)
  assert.equal(bad({ agenda: [] }).success, false)
  assert.equal(bad({ title: "  " }).success, false)
  assert.equal(bad({ startTime: "11:00", endTime: "10:00" }).success, false)
  // 끝이 시작과 같으면 받지 않는다 — 시트는 같은 시각을 「끝 없음」 으로 바꿔 보낸다
  assert.equal(bad({ startTime: "11:43", endTime: "11:43" }).success, false)
  assert.equal(bad({ endTime: "10:00" }).success, false)
  assert.equal(bad({ date: "2026/12/09" }).success, false)
  assert.equal(bad({ attendees: [{ userId: "u1" }, { userId: "u1" }] }).success, false)
  assert.equal(bad({ kind: "party" }).success, false)
  // 외부 참석자에 연락처 칸은 받지 않는다(이름 · 소속 글자만)
  assert.equal(bad({ attendees: [{ name: "a", phone: "010" }] }).success, false)
  const files = (ids: string[]) => CreateMeetingNoteSchema.safeParse({ roomId: "r", note: base(), fileIds: ids }).success
  const id = "8b0c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f"
  assert.equal(files([id]), true)
  assert.equal(files([id, id]), false)
})

test("공개 범위는 방을 따르고, 옴니스 코어 토큰으로 바뀐다", () => {
  assert.equal(meetingVisibility({ id: "r1", kind: "COMPANY" }), "internal")
  assert.equal(meetingVisibility({ id: "r1", kind: "GROUP" }), "room:r1")
  assert.deepEqual(visibilityOf(meetingType, { visibility: "internal" }), ["internal"])
  assert.deepEqual(visibilityOf(meetingType, { visibility: "room:r1" }), ["internal", "room:r1"])
  // 비어 있어도 외부 자료 경로에 열리지 않는다
  assert.deepEqual(visibilityOf(meetingType, { visibility: null }), ["internal"])
  assert.throws(() => visibilityOf(meetingType, { visibility: "everyone" }))
})

test("안건 담당 · 참석자 id 를 모은다", () => {
  const note = base({ agenda: [{ ownerUserId: "u3", title: "a", notes: [] }] })
  assert.deepEqual(meetingUserIds(note).sort(), ["u1", "u2", "u3"])
})

test("기사화 여부 — 기본 미정, 세 값만 받고 겉 글 머리말에 적는다", () => {
  assert.equal(base().pressPlan, "undecided")
  assert.equal(base({ pressPlan: "planned" }).pressPlan, "planned")
  assert.equal(MeetingNoteInputSchema.safeParse({ ...base(), pressPlan: "maybe" }).success, false)
  assert.match(formatMeetingNote(base({ pressPlan: "planned" }), ctx), /\n- 기사화: 기사화(\n|$)/)
  assert.match(formatMeetingNote(base({ pressPlan: "none" }), ctx), /\n- 기사화: 안 함(\n|$)/)
})

test("기사화 여부 — meeting 유형의 press_plan 칸이 pressPlan 칼럼 · 옵션 묶음 meeting_press_plan 과 같은 값이다", async () => {
  const f = meetingType.fields.find((x) => x.key === "press_plan")
  assert.ok(f)
  assert.equal(f.column, "pressPlan")
  assert.equal(f.optionSetKey, "meeting_press_plan")
  assert.ok(!f.required)
  const { meetingPressPlan } = await import("./objects/options")
  const { MEETING_PRESS_PLANS, MEETING_PRESS_LABEL } = await import("./schemas/meeting-note")
  assert.deepEqual(meetingPressPlan.options.map((o) => o.key), [...MEETING_PRESS_PLANS])
  assert.deepEqual(meetingPressPlan.options.map((o) => o.label), MEETING_PRESS_PLANS.map((k) => MEETING_PRESS_LABEL[k]))
})

test("기사화 여부 — 마이그레이션 CHECK 가 같은 세 값이고 기본값은 미정이다", async () => {
  const { readFileSync } = await import("node:fs")
  const sql = readFileSync("prisma/migrations/20261210120000_meeting_note_press_plan/migration.sql", "utf8")
  const { MEETING_PRESS_PLANS } = await import("./schemas/meeting-note")
  const check = /"MeetingNote_pressPlan_check" CHECK \("pressPlan" IN \(([^)]*)\)\)/.exec(sql)![1]
  assert.deepEqual(check.split(",").map((v) => v.trim().replace(/'/g, "")), [...MEETING_PRESS_PLANS])
  assert.match(sql, /"pressPlan" TEXT NOT NULL DEFAULT 'undecided'/)
})
