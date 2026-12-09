/** read_conversation — 시각 읽기 · 결과 모양. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"
import { formatConversation, parseKst } from "./conversation"
import { agentToolSpecs, AGENT_READ_TOOLS } from "./tools"

test("서울 시각을 읽는다", () => {
  assert.equal(parseKst("2026-12-09 13:40")?.toISOString(), "2026-12-09T04:40:00.000Z")
  assert.equal(parseKst("2026-12-09")?.toISOString(), "2026-12-08T15:00:00.000Z")
  assert.equal(parseKst("2026-12-09T04:40:00Z")?.toISOString(), "2026-12-09T04:40:00.000Z")
  assert.equal(parseKst("어제"), null)
  assert.equal(parseKst(undefined), null)
})

const row = (i: number, len = 10, fromOmnis = false) => ({
  fromOmnis, content: `글${i} ${"가".repeat(len)}`, at: new Date(Date.UTC(2026, 11, 9, 4, i)), files: [],
})

test("오래된 것부터 시각 · 쓴 사람과 함께 원문을 준다", () => {
  const text = formatConversation([row(0), { ...row(1), fromOmnis: true, files: ["강의.docx"] }])
  assert.match(text, /^글 2개/)
  assert.match(text, /\[2026-12-09 13:00 · 사용자\]\n글0 /)
  assert.match(text, /\[2026-12-09 13:01 · 옴니스\]\n글1 .*\n\(첨부: 강의\.docx\)/)
  assert.doesNotMatch(text, /더 있음/)
})

test("글자 상한을 넘으면 「더 있음」 과 이어 읽을 from 을 준다", () => {
  const text = formatConversation([row(0, 500), row(1, 500), row(2, 500)], { maxChars: 1_100 })
  assert.match(text, /^글 2개/)
  assert.match(text, /더 있음 — 1개 남음\. from="2026-12-09 13:02"/)
})

test("limit 에 닿으면 마지막 시각부터 이어 읽게 한다", () => {
  assert.match(formatConversation([row(0), row(5)], { limitHit: true }), /from="2026-12-09 13:05"/)
})

test("빈 범위", () => {
  assert.equal(formatConversation([]), "이 범위에 글이 없습니다.")
})

test("앱 AI 읽기 도구로 열린다(확인 카드 없이)", async () => {
  assert.ok(AGENT_READ_TOOLS.includes("read_conversation"))
  const spec = (await agentToolSpecs()).find((s) => s.name === "read_conversation")
  assert.equal(spec?.risk, "read")
})
