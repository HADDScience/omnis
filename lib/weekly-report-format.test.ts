/** 주간보고 양식 → 글 본문 · 카드 · 임시저장. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"
import { WeeklyFormSchema } from "./schemas/weekly-report"
import { parseWeeklyDraft } from "./weekly-draft"
import { formatWeeklyReport, isWeeklyMessage, isWeeklyReportTask, reportIdOfSource, weeklyCardOf, weeklyFormOf, weeklyPostsOf, weeklySourceId } from "./weekly-report-format"
import { weekOfDate } from "./weekly-report-week"

const form = WeeklyFormSchema.parse({
  items: [
    { taskId: "t1", name: "창업보국 칼럼 초안", status: "done", note: "- 초안 작성\n#창업보국 자료 정리" },
    { name: "시장 조사", status: "hold" },
  ],
  next: [{ name: "칼럼 교정", schedule: "1.15(금)" }],
  remarks: " 장비 예약이 필요합니다 ",
})

test("글 본문 — 세 묶음, # 은 업무 언급으로 읽히지 않게 바꾼다", () => {
  const text = formatWeeklyReport(form, weekOfDate("2027-01-08"))
  assert.equal(
    text,
    "[주간보고] 1.4(월)~1.8(금)\n\n금주 업무\n1. 창업보국 칼럼 초안 (완료)\n   - 초안 작성\n   - ＃창업보국 자료 정리\n2. 시장 조사 (보류)\n\n차주 계획\n1. 칼럼 교정 · 1.15(금)\n\n특이사항 · 건의사항\n장비 예약이 필요합니다"
  )
  assert.doesNotMatch(text, /#/)
})

test("검증 — 금주 업무는 하나 이상, 상태는 셋 가운데 하나, 차주 · 특이사항은 비어도 된다", () => {
  assert.equal(WeeklyFormSchema.safeParse({ items: [] }).success, false)
  assert.equal(WeeklyFormSchema.safeParse({ items: [{ name: "a", status: "완료" }] }).success, false)
  assert.equal(WeeklyFormSchema.safeParse({ items: [{ name: "  ", status: "done" }] }).success, false)
  assert.deepEqual(WeeklyFormSchema.parse({ items: [{ name: "a", status: "done" }] }), { items: [{ taskId: null, name: "a", status: "done", note: "" }], next: [], remarks: "" })
})

test("카드 — 그 글에 낸 양식만, 업무 id 없이", () => {
  const posts = weeklyPostsOf({ form, posts: [{ messageId: "m1", roomId: "r1", taskId: null, form: { ...form, remarks: "첫 방에만" } }, { messageId: "m2", roomId: "r2", form }, { messageId: 3 }, null] })
  assert.deepEqual(posts.map((p) => p.messageId), ["m1", "m2"])
  const card = weeklyCardOf({ id: "w1", isoWeek: "2027-W01" }, posts[0])
  assert.equal(card.remarks, "첫 방에만")
  assert.equal(card.weekLabel, "1.4(월)~1.8(금)")
  assert.doesNotMatch(JSON.stringify(card.items), /t1/)
  assert.equal(weeklyFormOf({ markdown: "옛 보고서" }), null)
  assert.equal(weeklyFormOf(null), null)
})

test("글과 보고서 잇기 · 주간보고 업무 이름", () => {
  const s = weeklySourceId("w1", "m1")
  assert.equal(reportIdOfSource(s), "w1")
  assert.equal(isWeeklyMessage({ sourceId: s }), true)
  assert.equal(isWeeklyMessage({ sourceId: "kakao:1" }), false)
  assert.equal(reportIdOfSource(null), null)
  assert.equal(isWeeklyReportTask("인턴 주간 업무 보고"), true)
  assert.equal(isWeeklyReportTask("주간 회의 준비"), false)
})

test("임시저장 — 다른 기기에서 나중에 고쳤거나 오래됐으면 버린다", () => {
  const at = Date.parse("2027-01-08T05:00:00Z")
  const raw = JSON.stringify({ at, rows: [{ key: "a", name: "업무", status: "done", on: true }, { name: "뺀 업무", status: "이상한 값", on: false }], plans: null, remarks: "메모", files: [{ id: "f1", name: "a.png", photo: true }, {}], place: "r1", done: [1, 2] })
  const d = parseWeeklyDraft(raw, at + 1000)!
  assert.deepEqual(d.rows.map((r) => [r.name, r.status, r.on]), [["업무", "done", true], ["뺀 업무", null, false]])
  assert.equal(d.plans, null)
  assert.deepEqual(d.files, [{ id: "f1", name: "a.png", photo: true }])
  assert.equal(parseWeeklyDraft(raw, at + 1000, "2027-01-08T06:00:00Z"), null)
  assert.ok(parseWeeklyDraft(raw, at + 1000, "2027-01-08T04:00:00Z"))
  assert.equal(parseWeeklyDraft(raw, at + 22 * 86_400_000), null)
  assert.equal(parseWeeklyDraft("{", at), null)
})
