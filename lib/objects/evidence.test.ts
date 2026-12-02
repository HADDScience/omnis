// 근거(Evidence) 서버 쪽 인용 대조 — 모델이 낸 인용을 원문에서 찾고, 못 찾으면 버린다(P7)
import assert from "node:assert/strict"
import { test } from "node:test"
import { chatVisibility, findQuote, messageEvidence, needsWidenOf, normalizeQuote, quoteHashOf, wholeSourceEvidence } from "./evidence"
import { QUOTE_MAX } from "./records"

const SRC = "대표님,\n  이번 주 금요일에   지역 진흥원 바이오 지원사업\n선정 발표가 났습니다!"

test("공백 · 줄바꿈이 달라도 찾고, 원문 좌표로 돌려준다", () => {
  const q = "지역 진흥원 바이오 지원사업 선정 발표"
  const hit = findQuote(SRC, q)!
  assert.ok(hit)
  assert.equal(normalizeQuote(SRC.slice(hit.start, hit.end)), q)
  assert.equal(SRC[hit.start], "지")
  assert.equal(SRC.slice(hit.end - 2, hit.end), "발표")
})

test("따옴표 · 말줄임을 벗기고 찾는다", () => {
  assert.ok(findQuote(SRC, "「선정 발표가 났습니다」"))
  assert.ok(findQuote(SRC, "\"이번 주 금요일에…\""))
})

test("원문에 없는 인용 · 바꿔 쓴 인용 · 한 글자는 못 찾는다", () => {
  assert.equal(findQuote(SRC, "지원사업에 최종 선정됐다"), null)
  assert.equal(findQuote(SRC, "지역진흥원"), null)
  assert.equal(findQuote(SRC, "대"), null)
})

test("인용이 300자를 넘으면 앞 300자로 찾는다", () => {
  const long = "가".repeat(500)
  const hit = findQuote(long, long)!
  assert.equal(hit.end - hit.start, QUOTE_MAX)
})

test("메시지 근거 — 인용을 찾으면 그 자리만, 못 찾으면 버린다, 인용이 없으면 앞 300자", () => {
  const m = { id: "m1", content: SRC }
  const ok = messageEvidence(m, ["internal"], "선정 발표가 났습니다")!
  assert.equal(ok.sourceKind, "chat_message")
  assert.equal(ok.quote, "선정 발표가 났습니다")
  assert.equal(SRC.slice(ok.spanStart!, ok.spanEnd!), "선정 발표가 났습니다")
  assert.equal(ok.quoteHash, quoteHashOf("선정  발표가\n났습니다"))
  assert.equal(messageEvidence(m, ["internal"], "지어낸 문장입니다"), null)
  const head = messageEvidence({ id: "m2", content: "  " + "나".repeat(400) }, ["internal"])!
  assert.equal(head.spanStart, 2)
  assert.equal(head.quote!.length, QUOTE_MAX)
})

test("원천 전체 근거 — 인용 없이, 해시는 빈 글", () => {
  const e = wholeSourceEvidence("task", "t1", ["internal"])
  assert.equal(e.quote, null)
  assert.equal(e.spanStart, null)
  assert.equal(e.quoteHash, quoteHashOf(null))
})

test("공개 범위 — 전사방 · 방 없는 글은 재직 구성원, 그 밖의 방은 그 방 참여자만. 방 토큰은 유형보다 좁다", () => {
  assert.deepEqual(chatVisibility(null), ["internal"])
  assert.deepEqual(chatVisibility({ id: "c1", kind: "COMPANY" }), ["internal"])
  assert.deepEqual(chatVisibility({ id: "r9", kind: "GROUP" }), ["internal", "room:r9"])
  assert.equal(needsWidenOf(["internal"], []), false)
  assert.equal(needsWidenOf(["internal", "room:r9"], []), true)
  assert.equal(needsWidenOf(["group:ip", "internal"], ["group:ip"]), false)
})
