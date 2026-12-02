// 실행의 상한 — 원(사람별 · 회사 예산에서 남은 몫, lib/agent/budget-limits.ts)과 컨텍스트 창. 턴 수로는 자르지 않는다. 순수 함수 — Workflow 안에서 stopWhen · prepareStep 으로 부른다.
// 시험: lib/agent/limits.test.ts
import { costOf } from "@/lib/ai-pricing"
import type { AgentLimits } from "@/lib/ai-models"

export interface StepUsage {
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningTokens: number
}

/** AI SDK 의 step.usage(LanguageModelUsage) → 셀 수 있는 값. 모르는 칸은 0 */
export function usageOf(u: {
  inputTokens?: number
  outputTokens?: number
  inputTokenDetails?: { cacheReadTokens?: number }
  outputTokenDetails?: { reasoningTokens?: number }
} | undefined): StepUsage {
  return {
    inputTokens: u?.inputTokens ?? 0,
    cachedInputTokens: u?.inputTokenDetails?.cacheReadTokens ?? 0,
    outputTokens: u?.outputTokens ?? 0,
    reasoningTokens: u?.outputTokenDetails?.reasoningTokens ?? 0,
  }
}

export interface Spent {
  turns: number
  krw: number
}

export function spentWith(prior: Spent, modelKey: string, steps: StepUsage[]): Spent {
  return {
    turns: prior.turns + steps.length,
    krw: prior.krw + steps.reduce((a, s) => a + costOf(modelKey, s).krw, 0),
  }
}

/** 다음 모델 호출을 하면 안 되는가(이미 넘었다). 상한에 닿은 이유, 아니면 null — 마무리 호출조차 못 할 때의 마지막 안전장치 */
export function limitReason(spent: Spent, limits: Pick<AgentLimits, "maxKrw" | "label">): string | null {
  if (spent.krw >= limits.maxKrw) return limits.label || "AI 예산"
  return null
}

/** 컨텍스트 창의 이 비율을 넘기면 도구 결과를 더 붙이지 않고 마무리한다 */
export const CONTEXT_WRAP_RATIO = 0.85

/**
 * 도구를 끄고 마무리할 때인가 — 상한에 닿기 「직전」. 다음 호출(도구를 부를 수 있는)과 마무리 호출을
 * 둘 다 할 몫이 남지 않으면 지금 마무리한다. 다음 호출 비용은 방금 호출만큼으로 본다(대화가 길어지니 적게 잡는 쪽이 아니다).
 * 마무리할 까닭(사람이 읽는 말), 아니면 null
 */
export function wrapUpReason(spent: Spent, lastStepKrw: number, lastInputTokens: number, limits: AgentLimits): string | null {
  if (spent.krw + lastStepKrw * 2 >= limits.maxKrw) return limits.label || "AI 예산"
  if (lastInputTokens >= limits.contextTokens * CONTEXT_WRAP_RATIO) return `대화 길이(컨텍스트 ${limits.contextTokens.toLocaleString("ko-KR")} 토큰)`
  return null
}

/** 이번 구간의 단계들로 마무리할 때인지 — prepareStep 이 다음 호출 전에 부른다. 첫 호출(단계 없음)은 늘 null */
export function wrapUpFor(prior: Spent, modelKey: string, steps: StepUsage[], limits: AgentLimits): string | null {
  const last = steps.at(-1)
  if (!last) return null
  return wrapUpReason(spentWith(prior, modelKey, steps), costOf(modelKey, last).krw, last.inputTokens, limits)
}

/** 마무리 호출에 붙이는 지시 — 이 호출은 도구를 끈다(toolChoice none) */
export function wrapUpNote(reason: string): string {
  return [
    `(${reason}에 가까워 이번에는 도구를 더 부를 수 없습니다.)`,
    "지금까지 도구로 얻은 결과만으로 요청에 답하세요. 결과에 없는 내용은 지어내지 마세요.",
    "확인하지 못한 항목이 있으면 항목마다 「못 찾음」 이라고 적고, 무엇을 더 찾아보면 되는지 한 줄로 덧붙이세요.",
  ].join("\n")
}

export function limitMessage(reason: string, spent: Spent): string {
  return `${reason}에 닿아 여기서 멈췄습니다. 이번 실행에서 모델 ${spent.turns}회 · 약 ${spent.krw.toFixed(1)}원을 썼습니다. 정리하지 못한 항목은 못 찾음입니다.`
}
