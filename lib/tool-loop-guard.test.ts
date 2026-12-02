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
  timerDelayMs,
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

test("타이머 값 — 정수로 내리고, 1ms 도 없거나 수가 아니면 null", () => {
  assert.equal(timerDelayMs(38_296.2785), 38_296)
  assert.equal(timerDelayMs(1.9), 1)
  for (const bad of [0.4, 0, -1, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) assert.equal(timerDelayMs(bad), null, String(bad))
})

test("재현(2026-12-02 운영 RangeError) — 소수 마감 · 소수 호출 시간이어도 타임아웃은 정수라 AbortSignal.timeout 이 받는다", () => {
  // 운영에서 던진 값: 38296.278… · 44214.609… — 마감이 Date.now() - (performance.now() - t0) + 예산 으로 소수였다
  const c = { now, deadlineAt: now + 46_296.2785005, maxLlmMs: 4_123.456, maxToolTurnMs: 812.5 }
  const call = callTimeoutMs(c, 45_000)
  const fin = finalizeTimeoutMs(c, 45_000)
  assert.equal(call, 38_296)
  assert.equal(fin, 45_000)
  for (const ms of [call, fin]) {
    assert.ok(Number.isInteger(ms))
    assert.doesNotThrow(() => AbortSignal.timeout(ms as number))
  }
  // 고치기 전 식은 그대로 소수를 넘겨 던졌다
  assert.throws(() => AbortSignal.timeout(c.deadlineAt - c.now - Math.max(c.maxLlmMs, MIN_CALL_MS)), RangeError)
})

test("지난 마감 · 수가 아닌 마감 — 예외 대신 null(남은 시간 없음)로 그 단계를 끝낸다", () => {
  const past = { now, deadlineAt: now - 2_500.75, maxLlmMs: 3_000.1, maxToolTurnMs: 0 }
  assert.equal(callTimeoutMs(past, 45_000), null)
  assert.equal(finalizeTimeoutMs(past, 45_000), null)
  // 마감 직전 — 마무리 몫(8초)을 빼면 남는 게 없다 → 이번 호출은 하지 않는다. 마무리는 1초를 남기고 할 수 있다
  const tight = { now, deadlineAt: now + 7_999.9, maxLlmMs: 500, maxToolTurnMs: 0 }
  assert.equal(callTimeoutMs(tight, 45_000), null)
  assert.equal(finalizeTimeoutMs(tight, 45_000), 6_999)
  // 1초가 안 남으면 마무리도 하지 않는다
  assert.equal(finalizeTimeoutMs({ now, deadlineAt: now + 999.9, maxLlmMs: 0, maxToolTurnMs: 0 }, 45_000), null)
  // 시계가 깨져도(NaN) 던지지 않는다
  const broken = { now: Number.NaN, deadlineAt: now + 30_000, maxLlmMs: 0, maxToolTurnMs: 0 }
  assert.equal(callTimeoutMs(broken, 45_000), null)
  assert.equal(finalizeTimeoutMs(broken, 45_000), null)
  assert.equal(callTimeoutMs({ now, deadlineAt: now + 30_000, maxLlmMs: Number.NaN, maxToolTurnMs: 0 }, 45_000), null)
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
