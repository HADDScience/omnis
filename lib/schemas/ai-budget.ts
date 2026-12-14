import { z } from "zod"

const krw = z.number().int().positive().max(100_000_000)

/** PUT /api/ai-budget — 관리자 화면 저장 */
export const SaveBudgetSchema = z.object({
  userDailyKrw: krw,
  monthlyKrw: krw,
  /** 사람별 하루 상한 예외 — userId → 원 */
  users: z.record(z.string().min(1), krw).default({}),
  /** 큰 실행 기준(원) — 실행 하나의 비용이 이 이상이면 기록을 남긴다. 비우면 지금 값 그대로 */
  bigRunKrw: krw.optional(),
  /** 글분류 시스템 월 상한(원) — 글마다 처리가 이번 달 쓸 돈(사람 몫 아님). 비우면 지금 값 그대로 */
  collectMonthlyKrw: krw.optional(),
  /** 기능 요청 · 비용 알림 받는 사람. 비우면 ALERT_EMAIL_TO 와 같은 이메일의 계정 */
  recipients: z.array(z.string().min(1)).max(20).default([]),
})

/** POST /api/ai-budget/raise — 한도 도달 안내의 「한도 올리기」 */
export const RaiseBudgetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user_daily"), userId: z.string().min(1), toKrw: krw }),
  z.object({ kind: z.literal("monthly"), toKrw: krw }),
])
