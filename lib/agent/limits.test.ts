/** 실행당 상한 · 요금 · 모델 설정. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"

import { limitReason, spentWith, usageOf, wrapUpFor, wrapUpNote } from "./limits"
import { costOf, KRW_PER_USD, MODEL_PRICES } from "../ai-pricing"
import { agentLimits, modelFor, modelKey, NO_LIMIT_KRW, tighterLimit } from "../ai-models"

const SOL = "openai:gpt-6.1-sol"

test("요금 — gpt-6.1-sol $2.00 / 캐시 $0.10 / 출력 $10.00", () => {
  // 로컬 첫 실행(2026-10-29)의 두 호출: 입력 5179 · 캐시 0 · 출력 23 / 입력 5709 · 캐시 5176 · 출력 16
  const a = costOf(SOL, { inputTokens: 5179, cachedInputTokens: 0, outputTokens: 23 })
  assert.ok(Math.abs(a.krw - ((5179 * 2 + 23 * 10) / 1e6) * KRW_PER_USD) < 1e-9)
  assert.ok(Math.abs(a.krw - 14.6114) < 0.001)
  const b = costOf(SOL, { inputTokens: 5709, cachedInputTokens: 5176, outputTokens: 16 })
  assert.ok(Math.abs(b.krw - 2.4062) < 0.001)
})

test("요금표에 없는 모델은 0 으로 두고 priced=false", () => {
  assert.deepEqual(costOf("openai:gpt-9", { inputTokens: 1000, cachedInputTokens: 0, outputTokens: 1000 }), { usd: 0, krw: 0, priced: false })
})

test("usage 의 모르는 칸은 0", () => {
  assert.deepEqual(usageOf(undefined), { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 })
  assert.deepEqual(usageOf({ inputTokens: 10, outputTokens: 2, inputTokenDetails: { cacheReadTokens: 4 }, outputTokenDetails: { reasoningTokens: 1 } }), {
    inputTokens: 10, cachedInputTokens: 4, outputTokens: 2, reasoningTokens: 1,
  })
})

/** 남은 예산이 200원인 실행 — 상한은 사람별 · 회사 예산에서 온다(lib/agent/budget-limits.ts) */
const limits = { maxKrw: 200, label: "오늘 AI 예산(1,000원)", contextTokens: 200_000 }
const step = (input: number, output: number) => ({ inputTokens: input, cachedInputTokens: 0, outputTokens: output, reasoningTokens: 0 })

test("상한 — 턴 수로는 멈추지 않는다(12회 · 50회도 비용 · 컨텍스트 안이면 계속)", () => {
  assert.equal(limitReason(spentWith({ turns: 0, krw: 0 }, SOL, Array(12).fill(step(100, 10))), limits), null)
  assert.equal(limitReason(spentWith({ turns: 40, krw: 0 }, SOL, Array(10).fill(step(100, 10))), limits), null)
  assert.equal(wrapUpFor({ turns: 0, krw: 0 }, SOL, Array(50).fill(step(100, 10)), limits), null)
})

test("상한 — 200원에 닿으면 멈춘다(마지막 안전장치)", () => {
  // 입력 7만 토큰 한 번 = 0.14달러 = 193.2원 → 아직. 한 번 더면 넘는다
  const big = step(70_000, 0)
  assert.equal(limitReason(spentWith({ turns: 0, krw: 0 }, SOL, [big]), limits), null)
  assert.match(limitReason(spentWith({ turns: 0, krw: 0 }, SOL, [big, step(5_000, 0)]), limits) ?? "", /오늘 AI 예산/)
  assert.match(limitReason({ turns: 1, krw: 199.9 + 0.2 }, limits) ?? "", /오늘 AI 예산/)
})

test("마무리 — 다음 호출 + 마무리 호출 몫이 남지 않으면 상한 전에 도구를 끈다", () => {
  // 한 번 2만 토큰 ≈ 55원. 두 번 쓴 뒤(110원) 두 번 더(+110)면 넘으니 지금 마무리
  const s = step(20_000, 0)
  assert.equal(wrapUpFor({ turns: 0, krw: 0 }, SOL, [s], limits), null)
  assert.match(wrapUpFor({ turns: 0, krw: 0 }, SOL, [s, s], limits) ?? "", /오늘 AI 예산/)
  // 마무리 시점에는 아직 상한 전이다 — 마무리 호출을 할 수 있다
  assert.equal(limitReason(spentWith({ turns: 0, krw: 0 }, SOL, [s, s]), limits), null)
})

test("마무리 — 앞 구간에 쓴 원도 더해 본다", () => {
  assert.match(wrapUpFor({ turns: 3, krw: 150 }, SOL, [step(10_000, 0)], limits) ?? "", /오늘 AI 예산/)
})

test("마무리 — 입력이 컨텍스트 창의 85% 에 닿으면 도구를 끈다", () => {
  const roomy = { maxKrw: 1_000_000, label: "오늘 AI 예산(1,000,000원)", contextTokens: 200_000 }
  assert.equal(wrapUpFor({ turns: 0, krw: 0 }, SOL, [step(169_000, 0)], roomy), null)
  assert.match(wrapUpFor({ turns: 0, krw: 0 }, SOL, [step(170_000, 0)], roomy) ?? "", /컨텍스트/)
})

test("마무리 지시 — 도구 없이 찾은 결과로 답하고 못 찾은 항목은 「못 찾음」", () => {
  const n = wrapUpNote("비용 상한(200원)")
  assert.match(n, /도구를 더 부를 수 없습니다/)
  assert.match(n, /못 찾음/)
})

test("모델 설정 — 기본은 gpt-6.1-sol · medium, 환경변수로 바꾼다", () => {
  assert.deepEqual(modelFor("agent", {}), { vendor: "openai", model: "gpt-6.1-sol", reasoning: "medium" })
  assert.equal(modelKey(modelFor("agent", { OMNIS_AGENT_MODEL: "anthropic:claude-sonnet-5-5" })), "anthropic:claude-sonnet-5-5")
  assert.equal(modelFor("agent", { OMNIS_AGENT_REASONING: "high" }).reasoning, "high")
  assert.throws(() => modelFor("agent", { OMNIS_AGENT_MODEL: "gpt-6.1-sol" }), /vendor:model/)
  assert.throws(() => modelFor("agent", { OMNIS_AGENT_MODEL: "azure:gpt" }), /vendor:model/)
  // 실행당 상한은 기본으로 없다(작업지시자 결정 2026-12-02). env 를 주면(데모) 그 값
  assert.deepEqual(agentLimits({}), { maxKrw: NO_LIMIT_KRW, label: "", contextTokens: 200_000 })
  assert.deepEqual(agentLimits({ OMNIS_AGENT_MAX_TURNS: "6", OMNIS_AGENT_MAX_KRW: "50", OMNIS_AGENT_CONTEXT_TOKENS: "128000" }), { maxKrw: 50, label: "실행당 상한(50원)", contextTokens: 128_000 })
  // 예산과 견줘 먼저 닿는 쪽
  assert.deepEqual(tighterLimit(agentLimits({}), { maxKrw: 300, label: "오늘 AI 예산(1,000원)" }), { maxKrw: 300, label: "오늘 AI 예산(1,000원)", contextTokens: 200_000 })
  assert.equal(tighterLimit(agentLimits({ OMNIS_AGENT_MAX_KRW: "20" }), { maxKrw: 300, label: "x" }).label, "실행당 상한(20원)")
})

test("사진 설명 모델 — 기본은 gpt-6.1-terra · low, 에이전트 설정과 따로 바꾼다", () => {
  assert.deepEqual(modelFor("photo", {}), { vendor: "openai", model: "gpt-6.1-terra", reasoning: "low" })
  assert.equal(modelKey(modelFor("photo", { OMNIS_PHOTO_MODEL: "openai:gpt-6-luna" })), "openai:gpt-6-luna")
  // 에이전트 환경변수는 사진 모델을 바꾸지 않는다
  assert.equal(modelKey(modelFor("photo", { OMNIS_AGENT_MODEL: "anthropic:claude-sonnet-5-5" })), "openai:gpt-6.1-terra")
  assert.ok(MODEL_PRICES[modelKey(modelFor("photo", {}))], "요금표에 없으면 비용이 0 으로 기록된다")
})
