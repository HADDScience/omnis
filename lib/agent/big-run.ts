// 앱 AI 실행이 끝났을 때 — 비용이 큰 실행이면 그 당시 상황을 남긴다(lib/ai-budget.ts recordBigRun, 기준 ai_budget.bigRunKrw).
// 실행은 끝난 상태(완료 · 예산 · 실패 · 중지 · 취소)에서만 본다. 확인 대기는 끝이 아니다.
import { prisma } from "@/lib/db"
import { loadBudget, recordBigRun } from "@/lib/ai-budget"

const END_REASON: Record<string, string> = {
  DONE: "답함",
  LIMIT: "예산에 닿음",
  FAILED: "오류",
  STOPPED: "사용자 중지",
  CANCELLED: "새 글로 취소",
}

/** 대화에서 부른 도구 이름 → 횟수(AI SDK ModelMessage 의 tool-call 조각) */
export function toolCounts(messages: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (!Array.isArray(messages)) return out
  for (const m of messages as { role?: string; content?: unknown }[]) {
    if (m?.role !== "assistant" || !Array.isArray(m.content)) continue
    for (const p of m.content as { type?: string; toolName?: string }[]) {
      if (p?.type === "tool-call" && p.toolName) out[p.toolName] = (out[p.toolName] ?? 0) + 1
    }
  }
  return out
}

export async function recordAgentBigRun(runId: string, status: string): Promise<void> {
  try {
    const [run, b] = await Promise.all([
      prisma.agentRun.findUnique({ where: { id: runId }, select: { userId: true, model: true, turns: true, costKrw: true, messages: true, createdAt: true, updatedAt: true, questionMessageId: true } }),
      loadBudget(),
    ])
    if (!run || Number(run.costKrw) < b.bigRunKrw) return
    const [q, usage] = await Promise.all([
      prisma.chatMessage.findUnique({ where: { id: run.questionMessageId }, select: { content: true } }),
      prisma.aiUsage.aggregate({ where: { runId }, _sum: { inputTokens: true, outputTokens: true, cachedInputTokens: true } }),
    ])
    await recordBigRun({
      kind: "agent",
      refId: runId,
      userId: run.userId,
      question: q?.content ?? "",
      model: run.model,
      turns: run.turns,
      tools: toolCounts(run.messages),
      inputTokens: usage._sum.inputTokens ?? 0,
      outputTokens: usage._sum.outputTokens ?? 0,
      cachedTokens: usage._sum.cachedInputTokens ?? 0,
      costKrw: Number(run.costKrw),
      ms: run.updatedAt.getTime() - run.createdAt.getTime(),
      endReason: END_REASON[status] ?? status,
    })
  } catch (err) {
    console.error("[agent] 큰 실행 기록 실패", { runId, err })
  }
}
