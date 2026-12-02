// 기능별 AI 모델 설정 — 한 곳. 바꿀 때는 여기 기본값을 고치거나 환경변수로 덮는다.
// 순수 모듈(prisma 없음). 계획: mydocs/plans/2026-10-28-omnis-messenger-agent.md 3단계 「모델 갈아 끼우기」
//
// 모델은 각 사 키로 직접 붙는다(@ai-sdk/openai · anthropic · google, AI Gateway 를 쓰지 않는다).
// 기존 Gemini 기능(카드 생성 · 임베딩 · 재구성 · 옴니스 질문 /omnis/ask · MCP ask_omnis)은 아직 lib/ai.ts 와
// 각자의 환경변수(OMNIS_ASK_MODEL …)를 쓴다 — 이번(3단계)에는 옮기지 않았다.
// 바꾸기 전에 bench/agent 를 같은 과제로 다시 돌려 비교한다.

export type AiVendor = "openai" | "anthropic" | "google"
export type ReasoningEffort = "low" | "medium" | "high"

export interface ModelChoice {
  vendor: AiVendor
  model: string
  /** OpenAI reasoningEffort · Anthropic effort. Gemini 는 무시 */
  reasoning?: ReasoningEffort
}

export type AiFeature = "agent" | "photo" | "grant_bonus" | "hr_summary" | "web_search"

const DEFAULTS: Record<AiFeature, ModelChoice> = {
  // 0단계 실측 1위(완수율 100% · 건당 15.2원) — mydocs/working/2026-10-28-agent-bench.md
  agent: { vendor: "openai", model: "gpt-6.1-sol", reasoning: "medium" },
  // 지어냄 최소(22장 중 1건) · 민감정보 규칙 5/5 · 건당 4.0원 — mydocs/working/2026-10-29-photo-describe-bench.md
  photo: { vendor: "openai", model: "gpt-6.1-terra", reasoning: "low" },
  // 공고 가점 뽑기(scripts/extract-grant-bonus.ts) — 옴니스 기본(agent)과 같은 모델, 표를 읽어 옮기는 일이라 추론은 낮게
  grant_bonus: { vendor: "openai", model: "gpt-6.1-sol", reasoning: "low" },
  // 지원자 AI 요약(lib/hr/summary-server.ts) — 서류 두세 개를 읽고 근거 있는 것만 고르는 일이라 추론은 중간
  hr_summary: { vendor: "openai", model: "gpt-6.1-sol", reasoning: "medium" },
  // 웹 검색(lib/web/search.ts) — 검색 도구를 한 번 부르고 결과 목록을 옮기는 일이라 가장 싼 모델 · 추론 낮게
  web_search: { vendor: "openai", model: "gpt-6-luna", reasoning: "low" },
}

/** 덮어쓰는 환경변수. 값은 "vendor:model" (예: anthropic:claude-sonnet-5-5) */
const ENV: Record<AiFeature, { model: string; reasoning: string }> = {
  agent: { model: "OMNIS_AGENT_MODEL", reasoning: "OMNIS_AGENT_REASONING" },
  photo: { model: "OMNIS_PHOTO_MODEL", reasoning: "OMNIS_PHOTO_REASONING" },
  grant_bonus: { model: "OMNIS_GRANT_BONUS_MODEL", reasoning: "OMNIS_GRANT_BONUS_REASONING" },
  hr_summary: { model: "OMNIS_HR_SUMMARY_MODEL", reasoning: "OMNIS_HR_SUMMARY_REASONING" },
  web_search: { model: "OMNIS_WEB_SEARCH_MODEL", reasoning: "OMNIS_WEB_SEARCH_REASONING" },
}

const VENDORS: readonly AiVendor[] = ["openai", "anthropic", "google"]
const EFFORTS: readonly ReasoningEffort[] = ["low", "medium", "high"]

/** env 를 인자로 받는다 — 시험이 process.env 를 건드리지 않게 */
export function modelFor(feature: AiFeature, env: Record<string, string | undefined> = process.env): ModelChoice {
  const base = DEFAULTS[feature]
  const raw = env[ENV[feature].model]?.trim()
  let choice = base
  if (raw) {
    const [vendor, ...rest] = raw.split(":")
    const model = rest.join(":")
    if (!VENDORS.includes(vendor as AiVendor) || !model) {
      throw new Error(`${ENV[feature].model} 는 "vendor:model" 이어야 합니다 (vendor = ${VENDORS.join(" · ")}): ${raw}`)
    }
    choice = { vendor: vendor as AiVendor, model, reasoning: base.reasoning }
  }
  const effort = env[ENV[feature].reasoning]?.trim()
  if (effort) {
    if (!EFFORTS.includes(effort as ReasoningEffort)) throw new Error(`${ENV[feature].reasoning} 는 ${EFFORTS.join(" · ")} 중 하나입니다: ${effort}`)
    choice = { ...choice, reasoning: effort as ReasoningEffort }
  }
  return choice
}

export const modelKey = (c: Pick<ModelChoice, "vendor" | "model">) => `${c.vendor}:${c.model}`

/**
 * 모델별 컨텍스트 창(토큰) — 옴니스 채팅 입력창 아래 상태 줄의 분모. key 는 modelKey 모양.
 * 출처: developers.openai.com/api/docs/models/<모델>.md, 2026-12-01 확인 — 세 모델 모두 「1,050,000 context window ·
 * Maximum input tokens: 922,000 · 128,000 max output tokens」. 확인하지 않은 모델은 넣지 않는다(상태 줄이 비율 없이 토큰 수만 보인다).
 */
export const MODEL_CONTEXT_TOKENS: Record<string, number> = {
  "openai:gpt-6.1-sol": 1_050_000,
  "openai:gpt-6.1-terra": 1_050_000,
  "openai:gpt-6-luna": 1_050_000,
}

/** 표에 없으면 null */
export const contextWindowFor = (key: string): number | null => MODEL_CONTEXT_TOKENS[key] ?? null

/**
 * 에이전트 실행의 상한. 확인 뒤 이어 간 것까지 한 실행으로 센다.
 * 모델 호출 수(턴)로는 자르지 않는다 — 실제 제약인 비용과 컨텍스트 창만 본다. 닿기 직전에 도구를 끄고
 * 그때까지 찾은 결과로 답하게 한다(lib/agent/limits.ts wrapUpReason)
 *
 * 비용은 실행당이 아니라 사람별 · 회사 예산으로 건다(작업지시자 결정 2026-12-02 — lib/agent/budget-limits.ts agentLimitsFor).
 * OMNIS_AGENT_MAX_KRW 는 설정했을 때만 걸리는 실행당 상한이다(데모 비용 방어). 운영 기본은 없음
 */
export interface AgentLimits {
  /** 이 실행이 쓸 수 있는 누적 원(요금표 환산) — 지금까지 쓴 것 + 남은 예산 */
  maxKrw: number
  /** 닿았을 때 사람에게 보일 까닭 — 「오늘 AI 예산(1,000원)」 */
  label: string
  /** 한 번에 보내는 입력의 상한(토큰) — 모델 컨텍스트 창. 넘기 전에 마무리한다 */
  contextTokens: number
}

export function agentLimits(env: Record<string, string | undefined> = process.env): AgentLimits {
  const num = (name: string, fallback: number) => {
    const n = Number(env[name])
    return Number.isFinite(n) && n > 0 ? n : fallback
  }
  // 컨텍스트 기본 200k — 지금 쓰는 모델(gpt-6.1-sol · claude-sonnet-5-5 · gemini)의 창 가운데 작은 쪽에 맞춘다
  const perRun = num("OMNIS_AGENT_MAX_KRW", 0)
  return {
    // 상한 없음은 큰 수로 — Workflow 단계 사이를 JSON 으로 건너므로 Infinity 를 쓰지 않는다
    maxKrw: perRun > 0 ? perRun : NO_LIMIT_KRW,
    label: perRun > 0 ? `실행당 상한(${perRun.toLocaleString("ko-KR")}원)` : "",
    contextTokens: Math.floor(num("OMNIS_AGENT_CONTEXT_TOKENS", 200_000)),
  }
}

/** 실행당 상한 없음 */
export const NO_LIMIT_KRW = Number.MAX_SAFE_INTEGER

/** 두 상한 중 먼저 닿는 쪽 */
export function tighterLimit(a: AgentLimits, b: Pick<AgentLimits, "maxKrw" | "label">): AgentLimits {
  return b.maxKrw < a.maxKrw ? { ...a, maxKrw: b.maxKrw, label: b.label } : a
}
