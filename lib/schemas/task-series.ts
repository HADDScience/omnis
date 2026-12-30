import { z } from "zod"
import { isYmd, MAX_ROUNDS, SERIES_FREQS } from "@/lib/task-series"

const Ymd = z.string().refine(isYmd, "날짜는 YYYY-MM-DD 입니다")
const People = z.array(z.string().min(1)).max(50).transform((ids) => [...new Set(ids)])

/** 반복 — 화면(POST /api/tasks 의 series) · MCP create_task 가 같이 쓴다. 값끼리의 규칙은 roundsProblem */
export const SeriesPlanSchema = z.object({
  freq: z.enum(SERIES_FREQS),
  rotate: z.boolean(),
  rounds: z.array(z.object({ dueDate: Ymd, assigneeIds: People, skipped: z.boolean() })).min(1).max(MAX_ROUNDS),
})

/** 남은 회차 고치기 · 멈추기(PATCH /api/task-series/[seriesId]) */
export const SeriesPatchSchema = z
  .object({
    stop: z.literal(true).optional(),
    rounds: z
      .array(z.object({ seq: z.number().int().min(1), dueDate: Ymd.optional(), assigneeIds: People.optional(), skipped: z.boolean().optional() }))
      .min(1)
      .max(MAX_ROUNDS)
      .optional(),
  })
  .refine((v) => v.stop || v.rounds, "바꿀 것이 없습니다")
export type SeriesPatch = z.infer<typeof SeriesPatchSchema>
