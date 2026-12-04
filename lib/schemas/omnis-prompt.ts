// 옴니스가 먼저 거는 말(OmnisPrompt)의 값 목록 — DB 쓰기 · API · 화면 · 도구가 같이 쓴다(ux-rules 13).
// 계획: mydocs/plans/2026-12-04-omnis-proactive-pr3.md
import { z } from "zod"

/** 종류. PR3 에서 실제로 만드는 것은 confirm_done 뿐이다. 나머지는 뒤 PR 이 이 통로에 얹는다 */
export const PROMPT_KINDS = [
  "confirm_done",
  "route_ask",
  "new_task_ask",
  "route_attached",
  "review_request",
  "review_escalation",
  "proposal",
] as const
export const PromptKindSchema = z.enum(PROMPT_KINDS)
export type PromptKind = z.infer<typeof PromptKindSchema>

/** 지금 이 통로로 보내는 종류 — 설정 화면의 스위치가 이것만 보여 준다 */
export const ACTIVE_PROMPT_KINDS: readonly PromptKind[] = ["confirm_done"]

export const PROMPT_KIND_LABEL: Record<PromptKind, string> = {
  confirm_done: "업무 완료 확인",
  route_ask: "업무 연결 묻기",
  new_task_ask: "새 업무 만들기 묻기",
  route_attached: "업무에 붙인 글 알림",
  review_request: "검토 요청",
  review_escalation: "검토 늦어짐",
  proposal: "AI 제안 확인",
}

export const PROMPT_STATUSES = ["queued", "sent", "answered", "snoozed", "expired", "dropped", "superseded"] as const
export const PromptStatusSchema = z.enum(PROMPT_STATUSES)
export type PromptStatus = z.infer<typeof PromptStatusSchema>

/** 답할 수 있는 상태 — 보냈거나 「나중에」 로 미룬 것 */
export const ANSWERABLE_STATUSES: readonly PromptStatus[] = ["sent", "snoozed"]

/** 버튼 키. 종류마다 쓸 수 있는 것은 payload.options 가 정한다 */
export const PROMPT_ANSWERS = ["confirm_done", "later", "yes", "other", "none", "create", "undo", "confirm", "redo", "accept", "edit", "reject"] as const
export const PromptAnswerSchema = z.enum(PROMPT_ANSWERS)
export type PromptAnswer = z.infer<typeof PromptAnswerSchema>

export const PROMPT_ANSWER_LABEL: Partial<Record<PromptAnswer, string>> = {
  confirm_done: "완료로 표시",
  later: "아직이요",
  yes: "맞아요",
  none: "관련 없음",
  confirm: "확인했어요",
  accept: "올리기",
  reject: "안 올려요",
}

export const PromptVia = z.enum(["button", "text", "tool"])
export type PromptVia = z.infer<typeof PromptVia>

export const PromptOptionSchema = z.object({ key: PromptAnswerSchema, label: z.string() })
export const PromptPayloadSchema = z.object({
  question: z.string(),
  quote: z.object({ text: z.string(), messageId: z.string().optional(), author: z.string().optional(), at: z.string().optional() }).optional(),
  options: z.array(PromptOptionSchema),
  taskId: z.string().optional(),
  taskName: z.string().optional(),
})
export type PromptPayload = z.infer<typeof PromptPayloadSchema>

export const AnswerBodySchema = z.object({ answer: PromptAnswerSchema })

/** 화면 · 도구에 보내는 카드 한 장 */
export interface PromptView {
  id: string
  kind: PromptKind
  status: PromptStatus
  messageId: string | null
  question: string
  quote: PromptPayload["quote"] | null
  options: { key: PromptAnswer; label: string }[]
  taskId: string | null
  answer: PromptAnswer | null
  sentAt: string | null
  answeredAt: string | null
}

/** 설정 화면 — 종류별 켜짐 */
export const PromptPrefsPatchSchema = z.object({ kind: PromptKindSchema, on: z.boolean() })
