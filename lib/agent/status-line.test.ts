import { test } from "node:test"
import assert from "node:assert/strict"
import { compactTokens, contextPercent, estimateNextContextTokens, modelName, percentLabel, statusLine, type AgentStatus } from "./status-line"
import { contextWindowFor, modelFor, modelKey } from "@/lib/ai-models"

const budget = { todayKrw: 120.4, dailyLimitKrw: 1000, monthKrw: 45210, monthlyLimitKrw: 110000 }
const base: AgentStatus = { model: "openai:gpt-6.1-sol", context: { tokens: 32_000, limit: 1_050_000 }, budget }

test("다음 실행 토큰 — 첫 호출 입력 + 마지막 호출의 답(추론 뺌)", () => {
  // 한 실행 안에서 입력은 늘기만 한다. 넣는 순서는 섞여 있어도 된다(같은 시각에 한꺼번에 저장된다)
  const rows = [
    { inputTokens: 18_000, outputTokens: 900, reasoningTokens: 300 },
    { inputTokens: 12_000, outputTokens: 400, reasoningTokens: 200 },
    { inputTokens: 25_000, outputTokens: 1_500, reasoningTokens: 500 },
  ]
  assert.equal(estimateNextContextTokens(rows), 12_000 + 1_000)
})

test("다음 실행 토큰 — 기록이 없거나 입력 0 뿐이면 null, 추론이 출력보다 커도 음수가 아니다", () => {
  assert.equal(estimateNextContextTokens([]), null)
  assert.equal(estimateNextContextTokens([{ inputTokens: 0, outputTokens: 0, reasoningTokens: 0 }]), null)
  assert.equal(estimateNextContextTokens([{ inputTokens: 5_000, outputTokens: 100, reasoningTokens: 400 }]), 5_000)
})

test("비율 — 값이 없거나 창이 0 이하면 null", () => {
  assert.ok(Math.abs(contextPercent(32_000, 1_050_000)! - 3.0476) < 0.001)
  assert.equal(contextPercent(null, 1_050_000), null)
  assert.equal(contextPercent(32_000, null), null)
  assert.equal(contextPercent(32_000, 0), null)
  assert.equal(contextPercent(-1, 100), null)
  assert.equal(contextPercent(0, 100), 0)
})

test("비율 글 — 1 아래는 「1% 미만」, 0 은 0%, 나머지는 반올림", () => {
  assert.equal(percentLabel(0), "0%")
  assert.equal(percentLabel(0.4), "1% 미만")
  assert.equal(percentLabel(3.0476), "3%")
  assert.equal(percentLabel(41.1), "41%")
  assert.equal(percentLabel(120), "120%")
})

test("토큰 줄임 — 만 단위", () => {
  assert.equal(compactTokens(1_050_000), "105만")
  assert.equal(compactTokens(12_345), "1.2만")
  assert.equal(compactTokens(850), "850")
  assert.equal(compactTokens(-3), "0")
})

test("모델 이름 — 회사 접두사를 뗀다. 콜론이 없으면 그대로", () => {
  assert.equal(modelName("openai:gpt-6.1-sol"), "gpt-6.1-sol")
  assert.equal(modelName("gpt-6.1-sol"), "gpt-6.1-sol")
})

test("표시 줄 — 모델 · 컨텍스트 % · 토큰(넓은 화면) · 오늘(넓은 화면) · 이달, 원은 반올림 · 천 단위 쉼표", () => {
  const { parts, label } = statusLine(base)
  assert.deepEqual(parts, [
    { key: "model", text: "gpt-6.1-sol" },
    { key: "context", text: "컨텍스트 3%" },
    { key: "tokens", text: "3.2만/105만 토큰", wide: true },
    { key: "today", text: "오늘 120/1,000원", wide: true },
    { key: "month", text: "이달 45,210/110,000원" },
  ])
  assert.equal(label, "모델 gpt-6.1-sol · 컨텍스트 약 32,000/1,050,000 토큰(3%) · 오늘 내 사용 120/1,000원 · 이번 달 회사 사용 45,210/110,000원(41%)")
})

test("폰 폭에서 남는 조각 — 모델 · 컨텍스트 · 이달", () => {
  const narrow = statusLine(base).parts.filter((p) => !p.wide).map((p) => p.text).join(" · ")
  assert.equal(narrow, "gpt-6.1-sol · 컨텍스트 3% · 이달 45,210/110,000원")
})

test("값 없음 — 실행 기록이 없는 방 · 새 대화는 「컨텍스트 –」, 토큰 조각이 없다", () => {
  const { parts, label } = statusLine({ ...base, context: { tokens: null, limit: 1_050_000 } })
  assert.equal(parts.find((p) => p.key === "context")?.text, "컨텍스트 –")
  assert.equal(parts.some((p) => p.key === "tokens"), false)
  assert.match(label, /컨텍스트 기록 없음/)
})

test("값 없음 — 창 크기를 모르는 모델은 비율 없이 토큰 수만", () => {
  const { parts, label } = statusLine({ ...base, model: "anthropic:claude-sonnet-5-5", context: { tokens: 32_000, limit: null } })
  assert.equal(parts[0].text, "claude-sonnet-5-5")
  assert.equal(parts.find((p) => p.key === "context")?.text, "컨텍스트 3.2만 토큰")
  assert.equal(parts.some((p) => p.key === "tokens"), false)
  assert.match(label, /창 크기 모름/)
})

test("사용량 0 · 상한 0 — 월 비율은 빼고 금액만", () => {
  const { parts, label } = statusLine({ ...base, budget: { todayKrw: 0, dailyLimitKrw: 1000, monthKrw: 0, monthlyLimitKrw: 0 } })
  assert.equal(parts.find((p) => p.key === "month")?.text, "이달 0/0원")
  assert.match(label, /이번 달 회사 사용 0\/0원$/)
})

test("기본 옴니스 모델은 컨텍스트 창 표에 있다 — 빠지면 상태 줄이 비율을 못 낸다", () => {
  assert.equal(contextWindowFor(modelKey(modelFor("agent", {}))), 1_050_000)
  assert.equal(contextWindowFor("openai:없는-모델"), null)
})
