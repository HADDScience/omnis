// 도구 루프의 안전장치 — 단계 수로 자르지 않고, 실제 제약(라우트 시간 · 컨텍스트 창 · AI 예산)에 닿기 직전에 멈춘다.
// 멈출 때는 버리지 않고 「도구 없이 한 번 더」 불러 그때까지 찾은 결과로 답을 만든다(마무리 호출).
// 마무리 호출조차 못 하면(시간·예산이 그만큼도 안 남음) 찾은 도구 결과를 그대로 묶어 돌려준다.
// 순수 함수만 둔다 — 시험: lib/tool-loop-guard.test.ts. 쓰는 곳: lib/ai.ts runGeminiToolLoop

/** 마무리 호출 한 번에 잡는 최소 시간(ms). 관측한 가장 느린 호출이 이보다 길면 그것을 쓴다 */
export const MIN_CALL_MS = 8_000
/** 컨텍스트 창의 이 비율을 넘기면 도구 결과를 더 붙이지 않고 마무리한다 */
export const CONTEXT_WRAP_RATIO = 0.85

export type WrapUpCause = "time" | "context" | "budget"

export const WRAP_UP_LABEL: Record<WrapUpCause, string> = {
  time: "응답 시간 한도",
  context: "대화 길이(컨텍스트) 한도",
  budget: "AI 사용 한도",
}

export interface LoopClock {
  /** 지금(ms, Date.now 기준) */
  now: number
  /** 이 시각까지 답을 돌려줘야 한다(ms). 없으면 시간으로는 멈추지 않는다 */
  deadlineAt?: number
  /** 지금까지 가장 오래 걸린 모델 호출 한 번(ms) */
  maxLlmMs: number
  /** 지금까지 가장 오래 걸린 한 턴의 도구 실행 합(ms) */
  maxToolTurnMs: number
}

/** 다음 단계(모델 + 도구) 하나와 마무리 호출 하나를 할 시간이 남았는가 */
export function timeCause(c: LoopClock): WrapUpCause | null {
  if (c.deadlineAt === undefined) return null
  const call = Math.max(c.maxLlmMs, MIN_CALL_MS)
  const need = call + c.maxToolTurnMs + call
  return c.deadlineAt - c.now < need ? "time" : null
}

/** 다음 호출에 보낼 프롬프트가 컨텍스트 창에 가까운가 */
export function contextCause(estimatedPromptTokens: number, contextTokens: number): WrapUpCause | null {
  return estimatedPromptTokens >= contextTokens * CONTEXT_WRAP_RATIO ? "context" : null
}

/** 마무리 호출 한 번은 할 시간이 남았는가(없으면 모델 없이 묶어 돌려준다) */
export function canFinalizeInTime(c: LoopClock): boolean {
  if (c.deadlineAt === undefined) return true
  return c.deadlineAt - c.now >= Math.min(Math.max(c.maxLlmMs, MIN_CALL_MS), MIN_CALL_MS * 2) * 0.75
}

/**
 * 타이머(AbortSignal.timeout · setTimeout)에 넘길 값 — 정수 ms 로 내린다. 1ms 도 안 남았거나 수가 아니면(NaN · ±Infinity) null.
 * AbortSignal.timeout 은 소수를 받으면 RangeError 를 던진다(2026-12-02 운영: 마감 시각이 performance.now 로 계산돼 소수였다).
 */
export function timerDelayMs(ms: number): number | null {
  if (!Number.isFinite(ms)) return null
  const n = Math.floor(ms)
  return n >= 1 ? n : null
}

/** 마감까지 남은 시간에서 reserve 를 뺀 값을 타이머 값으로 — 남은 시간이 없으면 null(그 단계를 끝낸다) */
function boundedTimeout(c: LoopClock, defaultMs: number, reserve: number): number | null {
  if (c.deadlineAt === undefined) return timerDelayMs(defaultMs)
  const left = c.deadlineAt - c.now - reserve
  if (!Number.isFinite(left) || left <= 0) return null
  return timerDelayMs(Math.max(1_000, Math.min(defaultMs, left)))
}

/**
 * 보통 호출의 타임아웃 — 기본 타임아웃과 「마무리 한 번 몫을 남긴 남은 시간」 중 짧은 것(정수 ms).
 * 마무리 몫을 빼고 남는 시간이 없으면 null — 부르지 말고 마무리한다
 */
export function callTimeoutMs(c: LoopClock, defaultMs: number): number | null {
  return boundedTimeout(c, defaultMs, Math.max(c.maxLlmMs, MIN_CALL_MS))
}

/** 마무리 호출의 타임아웃 — 남은 시간에서 1초를 남긴다(정수 ms). 남는 시간이 없으면 null — 모델 없이 묶는다 */
export function finalizeTimeoutMs(c: LoopClock, defaultMs: number): number | null {
  return boundedTimeout(c, defaultMs, 1_000)
}

/** 마무리 호출에 붙이는 지시 — 도구를 끈 채로 보낸다 */
export function wrapUpInstruction(cause: WrapUpCause): string {
  return [
    `(${WRAP_UP_LABEL[cause]}에 가까워 도구를 더 부를 수 없습니다.)`,
    "지금까지 도구로 얻은 결과만으로 질문에 답하세요. 결과에 없는 내용은 지어내지 마세요.",
    "질문에서 확인하지 못한 항목이 있으면 항목마다 「못 찾음」 이라고 적고, 무엇을 더 찾아보면 되는지 한 줄로 덧붙이세요.",
  ].join("\n")
}

export interface ToolTraceItem {
  tool: string
  args: Record<string, unknown>
  /** 도구가 돌려준 글(앞부분) */
  excerpt: string
}

/**
 * 마무리 호출도 못 할 때 — 모델 없이 찾은 결과를 그대로 보여 준다. 빈 답으로 버리지 않는다.
 * 각 결과는 앞부분만 싣는다(화면 · 저장 크기).
 */
export function fallbackAnswer(cause: WrapUpCause, items: ToolTraceItem[], perItemChars = 600): string {
  const head = `${WRAP_UP_LABEL[cause]}에 닿아 답을 다 정리하지 못했습니다. 그때까지 찾은 결과를 그대로 옮깁니다.`
  if (items.length === 0) return `${head}\n\n찾은 결과: 못 찾음 — 도구를 부르기 전에 멈췄습니다.`
  const body = items.map((it, i) => {
    const args = Object.entries(it.args).map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`).join(", ")
    const text = it.excerpt.trim() ? it.excerpt.trim().slice(0, perItemChars) + (it.excerpt.trim().length > perItemChars ? " …" : "") : "못 찾음"
    return `${i + 1}. ${it.tool}${args ? `(${args})` : ""}\n${text}`
  })
  return [head, ...body, "이 결과로 답하지 못한 항목은 못 찾음입니다. 범위를 나눠 다시 물어 주세요."].join("\n\n")
}
