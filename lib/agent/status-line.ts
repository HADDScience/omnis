// 옴니스 채팅 입력창 아래 상태 한 줄 — 모델 · 컨텍스트 · 사용량. 순수 모듈(prisma 없음). 시험: lib/agent/status-line.test.ts
// 값은 GET /api/agent/status(lib/agent/status-line-server.ts)가 주고, 그리기는 components/messenger/agent-status-line.tsx.

import type { AgentPermissionMode } from "./permission-mode"

/** 추론 노력(lib/ai-models.ts ReasoningEffort)의 화면 이름 */
export const REASONING_LABEL: Record<"low" | "medium" | "high", string> = { low: "낮음", medium: "중간", high: "높음" }

/** GET /api/agent/status 응답 */
export interface AgentStatus {
  /** 다음 실행이 쓸 모델 — "openai:gpt-6.1-sol"(lib/ai-models.ts modelFor("agent")). 회사 전체가 같은 서버 설정이라 화면에서 바꾸지 않는다 */
  model: string
  /** 그 모델의 추론 노력(서버 환경변수 OMNIS_AGENT_REASONING) */
  reasoning?: "low" | "medium" | "high"
  /** 내 권한 모드(User.agentPermissionMode) — 모델 시트에서 바꾼다(PATCH /api/agent/permission-mode) */
  permissionMode?: AgentPermissionMode
  context: {
    /** 다음 실행 첫 호출에 실릴 입력 토큰 추정. 이 방에 기록된 실행이 없으면 null */
    tokens: number | null
    /** 그 모델의 컨텍스트 창(lib/ai-models.ts MODEL_CONTEXT_TOKENS). 표에 없으면 null */
    limit: number | null
  }
  /** 원 — lib/ai-budget 의 사람별 하루 상한 · 회사 월 상한과 같은 계산 */
  budget: { todayKrw: number; dailyLimitKrw: number; monthKrw: number; monthlyLimitKrw: number }
}

/** 한 실행의 모델 호출 기록(AiUsage) 한 줄 */
export interface UsageRow {
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
}

/**
 * 마지막 실행의 호출 기록 → 다음 실행 첫 호출의 입력 토큰 추정.
 * 실행마다 대화 문맥을 방의 글로 다시 만든다(lib/omnis-history.ts) — 도구 결과는 다음 실행에 실리지 않는다.
 * 그래서 「마지막 실행의 첫 호출 입력(지시문 · 도구 정의 · 앞 대화 · 그 질문) + 그 실행이 남긴 답」 으로 본다.
 *  - 첫 호출 = 입력이 가장 작은 호출(한 실행 안에서 입력은 호출마다 늘기만 한다)
 *  - 답 = 입력이 가장 큰(마지막) 호출의 출력에서 추론 토큰을 뺀 것 — 추론은 다음 입력에 실리지 않는다
 * 새로 칠 질문 · 앞 대화 글자 수 상한(HISTORY_MAX_CHARS)은 넣지 않는다. 기록이 없으면 null
 */
export function estimateNextContextTokens(rows: readonly UsageRow[]): number | null {
  const used = rows.filter((r) => r.inputTokens > 0)
  if (used.length === 0) return null
  let first = used[0]
  let last = used[0]
  for (const r of used) {
    if (r.inputTokens < first.inputTokens) first = r
    if (r.inputTokens >= last.inputTokens) last = r
  }
  return first.inputTokens + Math.max(last.outputTokens - last.reasoningTokens, 0)
}

/** 창 대비 % — 소수 없이. 값이 없거나 창이 0 이하면 null */
export function contextPercent(tokens: number | null, limit: number | null): number | null {
  if (tokens === null || limit === null || !(limit > 0) || !(tokens >= 0)) return null
  return (tokens / limit) * 100
}

/** 「3%」 · 0 보다 크고 1 아래면 「1% 미만」 · 100 을 넘으면 그대로 */
export function percentLabel(p: number): string {
  if (p > 0 && p < 1) return "1% 미만"
  return `${Math.round(p)}%`
}

/** 1,050,000 → 「105만」 · 12,345 → 「1.2만」 · 850 → 「850」 */
export function compactTokens(n: number): string {
  return new Intl.NumberFormat("ko-KR", { notation: "compact", maximumFractionDigits: 1 }).format(Math.max(Math.round(n), 0))
}

const num = (n: number) => Math.round(n).toLocaleString("ko-KR")

/** "openai:gpt-6.1-sol" → "gpt-6.1-sol" */
export const modelName = (key: string) => key.slice(key.indexOf(":") + 1) || key

export interface StatusPart {
  key: "model" | "context" | "tokens" | "today" | "month"
  text: string
  /** 넓은 화면에서만 — 폰 폭에서는 한 줄을 지키려고 감춘다 */
  wide?: true
}

/** 화면에 놓을 조각들과 읽기 프로그램 · 마우스 올림용 한 문장 */
export function statusLine(s: AgentStatus): { parts: StatusPart[]; label: string } {
  const { tokens, limit } = s.context
  const p = contextPercent(tokens, limit)
  const parts: StatusPart[] = [{ key: "model", text: modelName(s.model) }]
  if (tokens === null) parts.push({ key: "context", text: "컨텍스트 –" })
  else if (p === null) parts.push({ key: "context", text: `컨텍스트 ${compactTokens(tokens)} 토큰` })
  else {
    parts.push({ key: "context", text: `컨텍스트 ${percentLabel(p)}` })
    parts.push({ key: "tokens", text: `${compactTokens(tokens)}/${compactTokens(limit!)} 토큰`, wide: true })
  }
  const b = s.budget
  parts.push({ key: "today", text: `오늘 ${num(b.todayKrw)}/${num(b.dailyLimitKrw)}원`, wide: true })
  parts.push({ key: "month", text: `이달 ${num(b.monthKrw)}/${num(b.monthlyLimitKrw)}원` })

  const ctx =
    tokens === null ? "컨텍스트 기록 없음"
    : p === null ? `컨텍스트 약 ${num(tokens)} 토큰(창 크기 모름)`
    : `컨텍스트 약 ${num(tokens)}/${num(limit!)} 토큰(${percentLabel(p)})`
  const monthPct = contextPercent(b.monthKrw, b.monthlyLimitKrw)
  const label = [
    `모델 ${modelName(s.model)}`,
    ctx,
    `오늘 내 사용 ${num(b.todayKrw)}/${num(b.dailyLimitKrw)}원`,
    `이번 달 회사 사용 ${num(b.monthKrw)}/${num(b.monthlyLimitKrw)}원${monthPct === null ? "" : `(${percentLabel(monthPct)})`}`,
  ].join(" · ")
  return { parts, label }
}

/** 입력창 안 모델 칩의 글 — 「gpt-6.1-sol」 + 「중간」(노력은 있을 때만) */
export function chipText(s: Pick<AgentStatus, "model" | "reasoning">): { model: string; effort: string | null } {
  return { model: modelName(s.model), effort: s.reasoning ? REASONING_LABEL[s.reasoning] : null }
}
