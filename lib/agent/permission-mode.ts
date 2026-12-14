// 옴니스 AI 권한 모드 — 사용자가 고른 모드에 따라 쓰기 도구를 바로 실행 · 확인 카드 · 막음 중 어디로 보낼지 정한다.
// 순수 함수(prisma 없음). 시험: lib/agent/permission-mode.test.ts
//
// 모드(사람마다 User.agentPermissionMode, 기본 ASK — 이 기능 전의 동작)
//   ASK       매번 묻기 — 쓰기는 모두 확인 카드
//   AUTO      자동 승인 — 모든 쓰기를 확인 카드 없이 바로 실행한다. 예외를 두지 않는다(사용자 결정 2026-12-01, PR #303)
//   READ_ONLY 읽기만 — 쓰기 도구를 모델에 주지 않고, 그래도 부르면 막는다(막힌 이유가 모델에게 돌아가 답에 남는다)
//
// 서버가 정한다. 모드는 실행할 때마다 DB 에서 읽고(lib/agent/store.ts), 화면이 보낸 값은 저장할 때만 쓴다.
// 자동 승인도 확인 카드 규칙(lib/agent/approval.ts)을 건너뛰지 않는다 — 서버가 카드를 APPROVED 로 만들어 두고,
// 실행은 늘 그렇듯 checkExecution 을 지난다. 그래서 자동으로 실행한 쓰기도 카드(실행 기록 · 결과)가 남는다.
// 비밀 차단 · 대상 없음(막힌 카드) · 턴 · 비용 상한은 모드와 상관없이 그대로 지킨다.
import { z } from "zod"

export const AGENT_PERMISSION_MODES = ["ASK", "AUTO", "READ_ONLY"] as const
export type AgentPermissionMode = (typeof AGENT_PERMISSION_MODES)[number]
export const DEFAULT_AGENT_PERMISSION_MODE: AgentPermissionMode = "ASK"

export const AGENT_PERMISSION_MODE_LABELS: Record<AgentPermissionMode, string> = {
  ASK: "매번 묻기",
  AUTO: "자동 승인",
  READ_ONLY: "읽기만",
}

/** PATCH /api/agent/permission-mode 본문 */
export const AgentPermissionModeSchema = z.object({ mode: z.enum(AGENT_PERMISSION_MODES) })

/** DB 값 → 모드. 모르는 값이면 기본(매번 묻기) — 더 느슨한 쪽으로 넘어가지 않는다 */
export function parseAgentPermissionMode(v: unknown): AgentPermissionMode {
  return (AGENT_PERMISSION_MODES as readonly unknown[]).includes(v) ? (v as AgentPermissionMode) : DEFAULT_AGENT_PERMISSION_MODE
}

// ─── 판정 ───────────────────────────────────────────────────────────

export const READ_ONLY_BLOCK_REASON = "읽기만 모드라 실행하지 않았습니다"

export type WriteRoute =
  /** 카드 없이 바로 실행(서버가 카드를 승인해 둔다) */
  | { kind: "run" }
  /** 확인 카드 — 사람이 눌러야 실행 */
  | { kind: "card" }
  /** 막음 — 실행하지 않고 그 까닭을 모델에게 돌려준다 */
  | { kind: "block"; reason: string }

/** 한 구간에 모델이 부른 쓰기들의 갈 곳 — 모드만 본다. 자동 승인은 도구 · 입력과 상관없이 모두 바로 실행한다 */
export function routeWrites(mode: AgentPermissionMode, calls: { toolName: string }[]): WriteRoute[] {
  if (mode === "READ_ONLY") return calls.map(() => ({ kind: "block", reason: READ_ONLY_BLOCK_REASON }))
  if (mode === "ASK") return calls.map(() => ({ kind: "card" }))
  return calls.map(() => ({ kind: "run" }))
}

/** 모델에게 줄 도구 — 읽기만이면 읽기 도구만(쓰기 · 바로 도는 일(작업용 컴퓨터)을 뺀다) */
export function toolsForMode<T extends { risk: string }>(specs: T[], mode: AgentPermissionMode): T[] {
  return mode === "READ_ONLY" ? specs.filter((s) => s.risk === "read") : specs
}

/** 지시문 끝에 붙는 한 단락 — 매번 묻기는 지금 지시문 그대로라 붙이지 않는다 */
export function modeInstructions(mode: AgentPermissionMode): string {
  if (mode === "READ_ONLY") {
    return [
      "## 권한 모드: 읽기만",
      "사용자가 옴니스 쓰기를 「읽기만」 으로 골라 두었다. 이번 대화에서는 쓰기 도구가 없다 — 업무 · 카드 · 기록을 만들거나 고치거나 지울 수 없다.",
      "쓰기가 필요한 요청이면 하지 않았다는 것과 그 까닭(읽기만 모드)을 답에 분명히 적고, 하려던 내용을 미리 보여 준다. 마이 › 일반의 「옴니스 쓰기」 에서 바꿀 수 있다고 알려 준다.",
    ].join("\n")
  }
  if (mode === "AUTO") {
    return [
      "## 권한 모드: 자동 승인",
      "사용자가 옴니스 쓰기를 「자동 승인」 으로 골라 두었다. 쓰기 도구는 확인 카드 없이 바로 실행된다 — 도구 설명의 「확인 카드가 뜬다」 는 이 대화에 해당하지 않는다.",
      "도구 결과를 보고 실제로 실행됐는지 확인한 뒤 답한다. 실행되지 않았으면 실행했다고 쓰지 않는다.",
    ].join("\n")
  }
  return ""
}
