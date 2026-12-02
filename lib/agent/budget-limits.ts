// 에이전트 실행의 비용 상한 = 이번 실행에 쓴 돈 + 지금 남은 예산(사람별 오늘 · 회사 이번 달 중 작은 것).
// 실행당 고정 상한(옛 200원)은 두지 않는다(작업지시자 결정 2026-12-02). OMNIS_AGENT_MAX_KRW 를 설정했으면 그것과 견줘 먼저 닿는 쪽.
// 구간마다(loadContext) · 구간이 끝날 때(savePass) 다시 읽는다 — 그사이 다른 실행이 쓴 돈도 반영된다.
import { budgetLeftFor } from "@/lib/ai-budget"
import { agentLimits, tighterLimit, type AgentLimits } from "@/lib/ai-models"

export async function agentLimitsFor(userId: string, spentKrw: number): Promise<AgentLimits> {
  const left = await budgetLeftFor(userId)
  return tighterLimit(agentLimits(), { maxKrw: spentKrw + left.krw, label: left.label })
}
