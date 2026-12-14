// AI 비용 상한 — DB 쪽. 규칙은 lib/ai-budget-rules.ts(순수).
// 설정: AppSetting ai_budget(관리자 화면) → 없으면 env 기본값. 원천: AiUsage.costKrw.
import { prisma } from "@/lib/db"
import { readSetting, writeSetting } from "@/lib/app-settings"
import { kstDayStart } from "@/lib/agent/quota"
import {
  budgetDefaults, budgetLeft, budgetRefusal, COLLECT_FEATURE, kstDayKey, kstMonthStart, mergeBudget, runCostBasis, userDailyLimit,
  type BudgetBlock, type BudgetSettings, type RunCostBasis,
} from "@/lib/ai-budget-rules"
import { companyUsageWhere, isTestAccount, testAccountDailyKrw, testAccountIds } from "@/lib/test-accounts"

export const BUDGET_KEY = "ai_budget"

export async function loadBudget(): Promise<BudgetSettings> {
  return mergeBudget(budgetDefaults(), await readSetting(BUDGET_KEY))
}

export async function saveBudget(b: BudgetSettings, by: string): Promise<void> {
  await writeSetting(BUDGET_KEY, b, by)
}

/** 이번 달 회사 누적(시험 계정 빼고) · 이 사람의 오늘 누적(원) */
export async function spentNow(userId: string, now = new Date()): Promise<{ userTodayKrw: number; monthKrw: number }> {
  const [month, today] = await Promise.all([
    prisma.aiUsage.aggregate({ where: { createdAt: { gte: kstMonthStart(now) }, ...(await companyUsageWhere()) }, _sum: { costKrw: true } }),
    prisma.aiUsage.aggregate({ where: { userId, createdAt: { gte: kstDayStart(now) } }, _sum: { costKrw: true } }),
  ])
  return { monthKrw: Number(month._sum.costKrw ?? 0), userTodayKrw: Number(today._sum.costKrw ?? 0) }
}

/**
 * 글분류 시스템 몫 이번 달 누적(원) — 글마다 처리(feature classify.collect)와 새벽 분류(feature classify)를 따로.
 * 글마다 처리 상한(collectMonthlyKrw)은 collectKrw 로만 본다. 둘 다 사람 없음(userId null)이라 회사 월 누적에는 들어간다
 */
export async function classifySpend(now = new Date()): Promise<{ collectKrw: number; dawnKrw: number }> {
  const since = kstMonthStart(now)
  const [collect, dawn] = await Promise.all([
    prisma.aiUsage.aggregate({ where: { feature: COLLECT_FEATURE, createdAt: { gte: since } }, _sum: { costKrw: true } }),
    prisma.aiUsage.aggregate({ where: { feature: "classify", createdAt: { gte: since } }, _sum: { costKrw: true } }),
  ])
  return { collectKrw: Number(collect._sum.costKrw ?? 0), dawnKrw: Number(dawn._sum.costKrw ?? 0) }
}

/**
 * 이 사람에게 걸 예산. 시험 계정(lib/test-accounts.ts)은 회사 월 예산에 들어가지 않고(월 상한 없음),
 * 하루 한도는 OMNIS_TEST_ACCOUNT_DAILY_KRW(기본 20,000원)다
 */
export async function budgetFor(userId: string): Promise<BudgetSettings> {
  const b = await loadBudget()
  if (!(await isTestAccount(userId))) return b
  return { ...b, monthlyKrw: Number.POSITIVE_INFINITY, users: { ...b.users, [userId]: testAccountDailyKrw() } }
}

/** 새 옴니스 실행을 막을 이유(429) — 없으면 null */
export async function budgetGate(userId: string): Promise<{ status: 429; error: string; budget: BudgetBlock } | null> {
  const [b, used, user] = await Promise.all([
    budgetFor(userId),
    spentNow(userId),
    prisma.user.findUnique({ where: { id: userId }, select: { role: true } }),
  ])
  const refusal = budgetRefusal(used, b, { userId, isAdmin: user?.role === "ADMIN" })
  // 막을 때만 환산 기준을 읽는다 — 보통 요청에는 쿼리를 더하지 않는다
  if (!refusal) return null
  return budgetRefusal(used, b, { userId, isAdmin: user?.role === "ADMIN" }, await loadRunCostBasis())
}

/** 최근 30일 옴니스 대화 1건(끝난 AgentRun)의 비용 → 보통(중앙값) · 긴 작업(90%값). 20건 미만이면 기본값 + 추정 */
export async function loadRunCostBasis(now = new Date()): Promise<RunCostBasis> {
  const rows = await prisma.agentRun.findMany({
    where: { createdAt: { gte: new Date(now.getTime() - 30 * 86_400_000) }, status: { not: "RUNNING" }, costKrw: { gt: 0 } },
    select: { costKrw: true },
    orderBy: { createdAt: "desc" },
    take: 5000,
  })
  return runCostBasis(rows.map((r) => Number(r.costKrw)))
}

export interface DayRow { day: string; count: number; krw: number }
export interface PersonUsage {
  userId: string | null
  name: string
  todayKrw: number
  limitKrw: number | null
  monthKrw: number
  monthCount: number
  days: DayRow[]
  /** 시험 계정 — 회사 합계에 들어가지 않는다. 화면은 따로 보인다 */
  test?: boolean
}

export interface UsageReport {
  month: string
  /** 회사 합계(시험 계정 빼고) */
  monthKrw: number
  /** 시험 계정 사용 합계(회사 합계 밖) */
  testMonthKrw: number
  monthlyKrw: number
  userDailyKrw: number
  people: PersonUsage[]
  basis: RunCostBasis
}

/** 이번 달 사람별 · 일별 건수 · 비용. userId 를 주면 그 사람만(본인 화면) */
export async function usageReport(opts: { userId?: string } = {}, now = new Date()): Promise<UsageReport> {
  const since = kstMonthStart(now)
  const todayKey = kstDayKey(now)
  const [b, rows, monthTotal, basis] = await Promise.all([
    loadBudget(),
    prisma.$queryRaw<{ userId: string | null; day: string; count: bigint; krw: number }[]>`
      SELECT "userId", to_char(("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS day,
             count(*) AS count, coalesce(sum("costKrw"), 0)::float8 AS krw
      FROM "AiUsage"
      WHERE "createdAt" >= ${since} AND (${opts.userId ?? null}::text IS NULL OR "userId" = ${opts.userId ?? null}::text)
      GROUP BY 1, 2 ORDER BY 2 DESC`,
    prisma.aiUsage.aggregate({ where: { createdAt: { gte: since }, ...(await companyUsageWhere()) }, _sum: { costKrw: true } }),
    loadRunCostBasis(now),
  ])
  const testIds = new Set(await testAccountIds())
  const ids = [...new Set(rows.map((r) => r.userId).filter((x): x is string => !!x))]
  const names = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]))
  const people = new Map<string, PersonUsage>()
  for (const r of rows) {
    const key = r.userId ?? ""
    let p = people.get(key)
    if (!p) {
      p = {
        userId: r.userId,
        name: r.userId ? names.get(r.userId) ?? "(없는 계정)" : "(사람 없음 · 자동 작업)",
        todayKrw: 0,
        limitKrw: r.userId ? (testIds.has(r.userId) ? testAccountDailyKrw() : userDailyLimit(b, r.userId)) : null,
        monthKrw: 0,
        monthCount: 0,
        days: [],
        ...(r.userId && testIds.has(r.userId) ? { test: true } : {}),
      }
      people.set(key, p)
    }
    const count = Number(r.count)
    p.days.push({ day: r.day, count, krw: r.krw })
    p.monthKrw += r.krw
    p.monthCount += count
    if (r.day === todayKey) p.todayKrw += r.krw
  }
  return {
    month: kstDayKey(now).slice(0, 7),
    monthKrw: Number(monthTotal._sum.costKrw ?? 0),
    testMonthKrw: [...people.values()].filter((p) => p.test).reduce((a, p) => a + p.monthKrw, 0),
    monthlyKrw: b.monthlyKrw,
    userDailyKrw: b.userDailyKrw,
    people: [...people.values()].sort((a, b2) => b2.monthKrw - a.monthKrw),
    basis,
  }
}

/** 이 사람이 지금 더 쓸 수 있는 돈 — 오늘 남은 예산 · 회사 이번 달 남은 예산 중 작은 것(실행 중 상한, lib/ai-budget-rules.ts budgetLeft) */
export async function budgetLeftFor(userId: string, now = new Date()): Promise<{ krw: number; label: string }> {
  const [b, used] = await Promise.all([budgetFor(userId), spentNow(userId, now)])
  return budgetLeft(used, b, userId)
}

// ─── 큰 실행 기록 ─────────────────────────────────────────────────
// 실행 하나의 비용이 기준(ai_budget.bigRunKrw, 기본 500원) 이상이면 그 당시 상황을 ActivityLog 에 남긴다(새 표 없이).
// entity AI_RUN 은 활동 피드에서 빠진다(lib/login-guard.ts PRIVATE_ACTIVITY_ENTITIES) — 질문 원문이 들어 있어서다. 관리자 AI 예산 화면만 읽는다.

export const BIG_RUN_ENTITY = "AI_RUN"
export const BIG_RUN_ACTION = "ai.big_run"

export interface BigRun {
  /** agent(앱 AI 실행) · ask(질문하기 · MCP ask_omnis · 옴니스 방 읽기) · classify(옴니스 코어 분류, 사람 없음) · workbench(작업용 컴퓨터 작업) */
  kind: "agent" | "ask" | "classify" | "workbench"
  /** AgentRun.id · OmnisQuery.id · WorkbenchJob.id(없으면 null) */
  refId: string | null
  /** 분류처럼 사람 없이 도는 실행은 null */
  userId: string | null
  question: string
  model: string
  turns: number
  /** 도구 이름 → 부른 횟수 */
  tools: Record<string, number>
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  costKrw: number
  ms: number
  /** 끝난 까닭 — done · 예산 · 시간 · 컨텍스트 · 사용자 중지 · 오류 … */
  endReason: string
}

/** 기준 이상이면 남긴다. 기록이 실패해도 실행에는 영향을 주지 않는다 */
export async function recordBigRun(r: BigRun): Promise<boolean> {
  try {
    const b = await loadBudget()
    if (r.costKrw < b.bigRunKrw) return false
    await prisma.activityLog.create({
      data: {
        userId: r.userId,
        action: BIG_RUN_ACTION,
        entity: BIG_RUN_ENTITY,
        entityId: r.refId,
        title: `큰 실행 ${Math.round(r.costKrw).toLocaleString("ko-KR")}원 · ${r.question.slice(0, 80)}`,
        metadata: { ...r, question: r.question.slice(0, 2000), costKrw: Math.round(r.costKrw * 10) / 10, thresholdKrw: b.bigRunKrw },
      },
    })
    return true
  } catch (err) {
    console.error("[ai-budget] 큰 실행 기록 실패", err)
    return false
  }
}

export interface BigRunRow extends BigRun {
  id: string
  at: string
  name: string
  thresholdKrw: number
  /** 시험 계정(lib/test-accounts.ts)의 실행 */
  test?: boolean
}

export async function listBigRuns(take = 50): Promise<BigRunRow[]> {
  const rows = await prisma.activityLog.findMany({
    where: { entity: BIG_RUN_ENTITY, action: BIG_RUN_ACTION },
    orderBy: { createdAt: "desc" },
    take,
    include: { user: { select: { name: true, isTestAccount: true } } },
  })
  return rows.map((r) => {
    const m = (r.metadata ?? {}) as unknown as BigRun & { thresholdKrw?: number }
    return { ...m, id: r.id, at: r.createdAt.toISOString(), name: r.user?.name ?? (r.userId ? "(없는 계정)" : "(자동 작업)"), thresholdKrw: m.thresholdKrw ?? 0, ...(r.user?.isTestAccount ? { test: true } : {}) }
  })
}
