// 주간보고 양식 — 채팅 시트 · API · MCP(write_weekly_report)가 같은 검증을 쓴다. WeeklyReport.content.form 에 그대로 저장한다.
import { z } from "zod"

export const WEEKLY_STATUSES = ["done", "doing", "hold"] as const
export type WeeklyStatus = (typeof WEEKLY_STATUSES)[number]
export const WEEKLY_STATUS_LABEL: Record<WeeklyStatus, string> = { done: "완료", doing: "진행 중", hold: "보류" }

export const WEEKLY_ITEMS_MAX = 40
export const WEEKLY_NAME_MAX = 120
export const WEEKLY_NOTE_MAX = 1000
export const WEEKLY_REMARKS_MAX = 2000
/** 전사방 · 업무방 글 한 개에 붙일 수 있는 수. 1:1 · 단톡은 ATTACH_MAX(lib/file-access.ts) */
export const WEEKLY_FILES_MAX = 10

const line = (max: number, message: string) => z.string().trim().max(max, message)
const optional = (max: number, message: string) => line(max, message).nullish().transform((v) => v || "")

export const WeeklyItemSchema = z.object({
  /** 업무 카드에서 온 줄이면 그 업무 — 같은 업무를 두 번 넣지 않는 데만 쓰고 카드에는 내보내지 않는다 */
  taskId: z.string().min(1).max(64).nullish().transform((v) => v ?? null),
  name: line(WEEKLY_NAME_MAX, `업무명은 ${WEEKLY_NAME_MAX}자 이내로 입력해 주세요`).min(1, "업무명을 입력해 주세요"),
  status: z.enum(WEEKLY_STATUSES),
  note: optional(WEEKLY_NOTE_MAX, `한 일은 ${WEEKLY_NOTE_MAX}자 이내로 입력해 주세요`),
})
export type WeeklyItem = z.infer<typeof WeeklyItemSchema>

export const WeeklyPlanSchema = z.object({
  taskId: z.string().min(1).max(64).nullish().transform((v) => v ?? null),
  name: line(WEEKLY_NAME_MAX, `업무명은 ${WEEKLY_NAME_MAX}자 이내로 입력해 주세요`).min(1, "차주 업무명을 입력해 주세요"),
  schedule: optional(60, "예상 일정은 60자 이내로 입력해 주세요"),
  note: optional(300, "비고는 300자 이내로 입력해 주세요"),
})
export type WeeklyPlan = z.infer<typeof WeeklyPlanSchema>

export const WeeklyFormSchema = z.object({
  items: z.array(WeeklyItemSchema).min(1, "금주 업무를 하나 이상 넣어 주세요").max(WEEKLY_ITEMS_MAX, `업무는 ${WEEKLY_ITEMS_MAX}개까지 넣을 수 있어요`),
  next: z.array(WeeklyPlanSchema).max(WEEKLY_ITEMS_MAX, `차주 업무는 ${WEEKLY_ITEMS_MAX}개까지 넣을 수 있어요`).default([]),
  remarks: optional(WEEKLY_REMARKS_MAX, `특이사항은 ${WEEKLY_REMARKS_MAX}자 이내로 입력해 주세요`),
})
export type WeeklyForm = z.infer<typeof WeeklyFormSchema>

/** POST /api/reports/weekly/form 본문. roomId 가 없으면 글 없이 보고서만 고친다 */
export const SubmitWeeklySchema = z.object({
  week: z.string().regex(/^\d{4}-W\d{2}$/, "주를 골라 주세요"),
  roomId: z.string().min(1).nullish().transform((v) => v ?? null),
  taskId: z.string().min(1).nullish().transform((v) => v ?? null),
  form: WeeklyFormSchema,
  fileIds: z
    .array(z.string().uuid("잘못된 파일 id 입니다"))
    .max(WEEKLY_FILES_MAX, `파일은 ${WEEKLY_FILES_MAX}개까지 붙일 수 있어요`)
    .refine((ids) => new Set(ids).size === ids.length, "같은 파일을 두 번 붙였어요")
    .default([]),
})
export type SubmitWeekly = z.infer<typeof SubmitWeeklySchema>
