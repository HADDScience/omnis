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
  "classify_check",
] as const
export const PromptKindSchema = z.enum(PROMPT_KINDS)
export type PromptKind = z.infer<typeof PromptKindSchema>

/** 지금 이 통로로 보내는 종류 — 설정 화면의 스위치가 이것만 보여 준다 */
export const ACTIVE_PROMPT_KINDS: readonly PromptKind[] = ["confirm_done", "classify_check"]

export const PROMPT_KIND_LABEL: Record<PromptKind, string> = {
  confirm_done: "업무 완료 확인",
  route_ask: "업무 연결 묻기",
  new_task_ask: "새 업무 만들기 묻기",
  route_attached: "업무에 붙인 글 알림",
  review_request: "검토 요청",
  review_escalation: "검토 늦어짐",
  proposal: "AI 제안 확인",
  classify_check: "어느 일 얘기인지 묻기",
}

export const PROMPT_STATUSES = ["queued", "sent", "answered", "snoozed", "expired", "dropped", "superseded"] as const
export const PromptStatusSchema = z.enum(PROMPT_STATUSES)
export type PromptStatus = z.infer<typeof PromptStatusSchema>

/** 답할 수 있는 상태 — 보냈거나 「나중에」 로 미룬 것 */
export const ANSWERABLE_STATUSES: readonly PromptStatus[] = ["sent", "snoozed"]

/** 버튼 키. 종류마다 쓸 수 있는 것은 payload.options 가 정한다 */
export const PROMPT_ANSWERS = [
  "confirm_done", "later", "yes", "other", "none", "create", "undo", "confirm", "redo", "accept", "edit", "reject",
  // 분류 확인 — 후보 업무 c1~c5(카드에 보인 차례) · 새 일 · 업무 아님 · 잘 모르겠어요
  "c1", "c2", "c3", "c4", "c5", "new_task", "not_work", "unknown",
] as const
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
  new_task: "새 일이에요",
  not_work: "업무 아님",
  unknown: "잘 모르겠어요",
}

export const PromptVia = z.enum(["button", "text", "tool"])
export type PromptVia = z.infer<typeof PromptVia>

// ─── 분류 확인(classify_check) ───────────────────────────

/** 왜 이 사람에게 묻나 — 카드의 작은 표시 */
export const CLASSIFY_WHY = ["question", "request", "mention", "assignee", "author"] as const
export type ClassifyWhy = (typeof CLASSIFY_WHY)[number]
export const CLASSIFY_WHY_LABEL: Record<ClassifyWhy, string> = {
  question: "나에게 물은 글",
  request: "나에게 부탁한 글",
  mention: "나를 부른 글",
  assignee: "내가 맡은 일 쪽 글",
  author: "내가 쓴 글",
}

/** 사람 정답(RouteLabel.choice) */
export const CLASSIFY_CHOICES = ["task", "new", "not_work", "unknown", "later"] as const
export type ClassifyChoice = (typeof CLASSIFY_CHOICES)[number]

export const ClassifyPieceSchema = z.object({
  key: z.string(),
  messageId: z.string(),
  roomId: z.string(),
  roomName: z.string(),
  from: z.enum(["body", "media"]),
  start: z.number().nullable(),
  end: z.number().nullable(),
  why: z.enum(CLASSIFY_WHY),
  /** route | gold */
  source: z.string(),
})
export type ClassifyPiece = z.infer<typeof ClassifyPieceSchema>

/** 후보 한 줄 — 이름 · 사람(담당, 없으면 지시) · 마지막 글 시각 · 끝났나. AI 순위 · 확률은 싣지 않는다 */
export const ClassifyCandidateSchema = z.object({
  key: z.enum(["c1", "c2", "c3", "c4", "c5"]),
  taskId: z.string(),
  name: z.string(),
  who: z.array(z.string()),
  lastAt: z.string().nullable(),
  done: z.boolean(),
})
export type ClassifyCandidate = z.infer<typeof ClassifyCandidateSchema>

export const PromptOptionSchema = z.object({ key: PromptAnswerSchema, label: z.string() })
export const PromptPayloadSchema = z.object({
  question: z.string(),
  quote: z.object({ text: z.string(), messageId: z.string().optional(), author: z.string().optional(), at: z.string().optional() }).optional(),
  options: z.array(PromptOptionSchema),
  taskId: z.string().optional(),
  taskName: z.string().optional(),
  piece: ClassifyPieceSchema.optional(),
  candidates: z.array(ClassifyCandidateSchema).optional(),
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
  /** 분류 확인만 */
  piece: ClassifyPiece | null
  candidates: ClassifyCandidate[]
}

/** 설정 화면 — 종류별 켜짐 */
export const PromptPrefsPatchSchema = z.object({ kind: PromptKindSchema, on: z.boolean() })
