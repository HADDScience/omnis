/** 도구 루프 안전장치 — 단계 수가 아니라 시간 · 컨텍스트로 멈추고, 멈춰도 빈 답을 내지 않는다. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"

import {
  callTimeoutMs,
  canFinalizeInTime,
  contextCause,
  fallbackAnswer,
  finalizeTimeoutMs,
  MIN_CALL_MS,
  timeCause,
  wrapUpInstruction,
} from "./tool-loop-guard"

const now = 1_000_000

test("시간 — 마감이 없으면 시간으로는 멈추지 않는다(단계 수 상한도 없다)", () => {
  assert.equal(timeCause({ now, maxLlmMs: 30_000, maxToolTurnMs: 5_000 }), null)
})

test("시간 — 다음 단계(모델 + 도구)와 마무리 호출 몫이 남아 있으면 계속", () => {
  // 가장 느린 호출 10초, 도구 2초 → 필요 10 + 2 + 10 = 22초
  assert.equal(timeCause({ now, deadlineAt: now + 22_000, maxLlmMs: 10_000, maxToolTurnMs: 2_000 }), null)
  assert.equal(timeCause({ now, deadlineAt: now + 21_999, maxLlmMs: 10_000, maxToolTurnMs: 2_000 }), "time")
})

test("시간 — 호출이 빨랐어도 한 번에 최소 몫(MIN_CALL_MS)을 잡는다", () => {
  assert.equal(timeCause({ now, deadlineAt: now + MIN_CALL_MS * 2 - 1, maxLlmMs: 500, maxToolTurnMs: 0 }), "time")
})

test("컨텍스트 — 보낼 프롬프트가 창의 85% 에 닿으면 마무리", () => {
  assert.equal(contextCause(849_999, 1_000_000), null)
  assert.equal(contextCause(850_000, 1_000_000), "context")
})

test("타임아웃 — 보통 호출은 마무리 몫을 남기고, 마무리 호출은 1초만 남긴다", () => {
  const c = { now, deadlineAt: now + 30_000, maxLlmMs: 10_000, maxToolTurnMs: 0 }
  assert.equal(callTimeoutMs(c, 45_000), 20_000)
  assert.equal(finalizeTimeoutMs(c, 45_000), 29_000)
  assert.equal(callTimeoutMs({ now, maxLlmMs: 0, maxToolTurnMs: 0 }, 45_000), 45_000)
})

test("마무리 가능 — 시간이 거의 없으면 모델 없이 묶는다", () => {
  assert.equal(canFinalizeInTime({ now, deadlineAt: now + 10_000, maxLlmMs: 3_000, maxToolTurnMs: 0 }), true)
  assert.equal(canFinalizeInTime({ now, deadlineAt: now + 2_000, maxLlmMs: 3_000, maxToolTurnMs: 0 }), false)
})

test("마무리 지시 — 찾은 결과만으로 답하고 못 찾은 항목은 「못 찾음」", () => {
  const t = wrapUpInstruction("time")
  assert.match(t, /응답 시간 한도/)
  assert.match(t, /못 찾음/)
  assert.match(t, /지어내지 마세요/)
})

test("모델 없이 묶기 — 찾은 결과를 버리지 않고 옮기고, 빈 결과는 「못 찾음」", () => {
  const a = fallbackAnswer("budget", [
    { tool: "list_tasks", args: { overdue: true }, excerpt: "지연 업무 3건: A, B, C" },
    { tool: "search_knowledge", args: { query: "샘플 전달" }, excerpt: "" },
  ])
  assert.match(a, /AI 사용 한도/)
  assert.match(a, /지연 업무 3건: A, B, C/)
  assert.match(a, /search_knowledge\(query=샘플 전달\)\n못 찾음/)
  assert.ok(a.length > 0)
  assert.match(fallbackAnswer("time", []), /못 찾음/)
})

test("모델 없이 묶기 — 긴 결과는 앞부분만", () => {
  const a = fallbackAnswer("context", [{ tool: "x", args: {}, excerpt: "가".repeat(2_000) }], 100)
  assert.ok(a.includes("가".repeat(100) + " …"))
  assert.ok(!a.includes("가".repeat(101)))
})
