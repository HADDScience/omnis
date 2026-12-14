// 작업용 컴퓨터 — 시작 · 멈춤(옴니스 에이전트가 도구처럼 바로 부른다)과 사람별 월 예산 판정.
// 서버 전용.
//
// 2026-12-14 결정(mydocs/manual/workbench.md): 생산성이 먼저다. 확인 카드 · 작업 1건 상한 · 세션 예산 · 「계속할까요」 를 두지 않는다.
// 한도는 사람별 월 예산 하나 — 닿으면 새 작업만 막고, 도는 작업은 끝까지 간다.
import { prisma } from "@/lib/db"
import { kstMonthStart } from "@/lib/ai-budget-rules"
import { workbenchConfig, workbenchEnabledFor, type WorkbenchConfig } from "./config"
import { anthropicWorkbenchApi, workbenchClient } from "./api"
import { prismaJobStore } from "./store"
import { finishJob, type RunnerDeps } from "./runner"

const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`

/** 새 작업을 받아도 되나 — 데이터만(시험이 그대로 부른다). 이번 달 쓴 것이 월 예산에 닿았으면 그 까닭 */
export function monthlyGate(c: Pick<WorkbenchConfig, "userMonthlyKrw">, userSpentKrw: number): { ok: true } | { ok: false; reason: string } {
  if (userSpentKrw < c.userMonthlyKrw) return { ok: true }
  return {
    ok: false,
    reason: `이번 달 작업용 컴퓨터 예산(${won(c.userMonthlyKrw)})을 다 썼습니다(쓴 것 ${won(userSpentKrw)}). 새 작업은 다음 달에 맡길 수 있습니다.`,
  }
}

/** 도는(또는 옛 상태로 멈춰 남은) 작업 — 한 사람에 하나만. NEEDS_BUDGET 은 2026-12-14 전의 상태라 멈춤으로만 치운다 */
const LIVE = ["QUEUED", "RUNNING", "NEEDS_BUDGET"]

/** 이번 달 이 사람이 쓴 것 — 끝난 작업은 실제 비용, 도는 작업은 지금까지의 비용(pumpJob 이 갱신한다) */
export async function monthSpend(userId: string, now = new Date()): Promise<number> {
  const r = await prisma.workbenchJob.aggregate({ where: { userId, createdAt: { gte: kstMonthStart(now) } }, _sum: { costKrw: true } })
  return Number(r._sum.costKrw ?? 0)
}

export function runnerDeps(c: WorkbenchConfig = workbenchConfig()): RunnerDeps {
  if (!c.apiKey || !c.agentId || !c.environmentId) throw new Error("작업용 컴퓨터 설정이 없습니다(WORKBENCH_ANTHROPIC_API_KEY · WORKBENCH_AGENT_ID · WORKBENCH_ENVIRONMENT_ID)")
  return {
    api: anthropicWorkbenchApi(workbenchClient(c.apiKey)),
    store: prismaJobStore({ tokenTtlMinutes: c.maxMinutes + 15 }),
    agentId: c.agentId,
    environmentId: c.environmentId,
    mcpUrl: c.mcpUrl,
    krwPerUsd: c.krwPerUsd,
    maxMinutes: c.maxMinutes,
  }
}

async function launch(jobId: string) {
  const { start } = await import("workflow/api")
  const { workbenchJobWorkflow } = await import("./workflow")
  const run = await start(workbenchJobWorkflow, [jobId])
  await prisma.workbenchJob.update({ where: { id: jobId }, data: { workflowRunId: run.runId } })
}

/** 단계 재시도로 같은 요청이 다시 오는 틈 — 이 안의 같은 실행 · 같은 요청은 한 작업으로 본다 */
const RETRY_WINDOW_MS = 10 * 60_000

const startedText = (jobId: string) => `작업용 컴퓨터를 켰습니다(작업 ${jobId.slice(0, 8)}). 진행은 이 방에 한 줄씩 올라오고, 끝나면 결과 파일이 붙습니다.`

export async function startWorkbench(
  input: { request: string },
  ctx: { userId: string; roomId: string; runId: string }
): Promise<{ ok: boolean; text: string }> {
  const c = workbenchConfig()
  if (!workbenchEnabledFor(ctx.userId, c)) return { ok: false, text: "작업용 컴퓨터가 이 계정에 켜져 있지 않습니다" }
  // 같은 실행이 같은 일을 다시 맡기면(Workflow 단계 재시도) 새로 만들지 않고 그 작업을 알려 준다
  const same = await prisma.workbenchJob.findFirst({
    where: { userId: ctx.userId, runId: ctx.runId, request: input.request, createdAt: { gte: new Date(Date.now() - RETRY_WINDOW_MS) } },
    orderBy: { createdAt: "desc" },
  })
  if (same) return { ok: true, text: startedText(same.id) }
  const busy = await prisma.workbenchJob.findFirst({ where: { userId: ctx.userId, status: { in: LIVE } }, select: { status: true } })
  if (busy) {
    return {
      ok: false,
      text: busy.status === "NEEDS_BUDGET"
        ? "예전 방식으로 멈춰 둔 작업이 남아 있습니다. stop_workbench 로 정리한 뒤 새로 맡겨 주세요."
        : "이미 도는 작업이 있습니다. 끝난 뒤에 새로 맡기거나, 멈추려면 stop_workbench 를 부르세요.",
    }
  }
  const gate = monthlyGate(c, await monthSpend(ctx.userId))
  if (!gate.ok) return { ok: false, text: gate.reason }
  const job = await prisma.workbenchJob.create({
    // budgetKrw 는 옛 칸(작업 1건 상한) — 더 쓰지 않아 0 으로 둔다
    data: { userId: ctx.userId, roomId: ctx.roomId, runId: ctx.runId, request: input.request, model: c.model, budgetKrw: 0 },
  })
  await launch(job.id)
  return { ok: true, text: startedText(job.id) }
}

/** 지금 이 사람의 도는 작업(옛 NEEDS_BUDGET 포함) */
export async function liveJobOf(userId: string) {
  return prisma.workbenchJob.findFirst({ where: { userId, status: { in: LIVE } }, orderBy: { createdAt: "desc" } })
}

export async function stopWorkbench(ctx: { userId: string }): Promise<{ ok: boolean; text: string }> {
  const job = await liveJobOf(ctx.userId)
  if (!job) return { ok: false, text: "도는 작업이 없습니다" }
  if (!job.sessionId) {
    await prisma.workbenchJob.update({ where: { id: job.id }, data: { status: "CANCELLED", finishedAt: new Date() } })
    return { ok: true, text: "시작 전 작업을 취소했습니다" }
  }
  // 도는 Workflow 는 다음 단계에서 상태가 RUNNING 이 아님을 보고 끝난다(pumpJob). 끝내기를 두 번 해도 두 번째는 sessionId 가 없어 그냥 돌아간다
  const status = await finishJob(job.id, "cancelled", runnerDeps())
  return { ok: true, text: `작업을 멈췄습니다(${status}). 그때까지 만든 파일은 이 방에 붙였습니다.` }
}
