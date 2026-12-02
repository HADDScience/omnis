// 옴니스 채팅 상태 줄의 값 — DB 쪽. 규칙 · 글은 lib/agent/status-line.ts(순수)
import { prisma } from "@/lib/db"
import { contextWindowFor, modelFor, modelKey } from "@/lib/ai-models"
import { budgetFor, spentNow } from "@/lib/ai-budget"
import { userDailyLimit } from "@/lib/ai-budget-rules"
import { estimateNextContextTokens, type AgentStatus } from "./status-line"
import { parseAgentPermissionMode } from "./permission-mode"

/**
 * 볼 수 있는 옴니스 방인지 — lib/agent/service.ts ownRoom 과 같은 판정(참여자 · 내가 지운 방이 아님).
 * service.ts 를 건드리지 않으려고 판정만 옮겨 적었다. 그쪽 판정이 바뀌면 여기도 고친다
 */
async function canSeeRoom(roomId: string, userId: string): Promise<boolean> {
  const [room, pref] = await Promise.all([
    prisma.chatRoom.findFirst({ where: { id: roomId, kind: "OMNIS_DM", members: { some: { userId } } }, select: { id: true } }),
    prisma.chatRoomPref.findUnique({ where: { userId_roomKey: { userId, roomKey: `room:${roomId}` } }, select: { hiddenAt: true } }),
  ])
  return !!room && !pref?.hiddenAt
}

/** 이 방의 마지막 실행(모델을 한 번이라도 부른 것)의 호출 기록 → 다음 실행 입력 토큰 추정 */
async function contextTokens(roomId: string): Promise<number | null> {
  const run = await prisma.agentRun.findFirst({
    where: { roomId, turns: { gt: 0 } },
    orderBy: { createdAt: "desc" },
    select: { id: true, createdAt: true },
  })
  if (!run) return null
  // AiUsage 에 runId 색인이 없다 — (feature, createdAt) 색인을 타도록 시각으로 먼저 좁힌다
  const rows = await prisma.aiUsage.findMany({
    where: { feature: "agent", createdAt: { gte: run.createdAt }, runId: run.id },
    select: { inputTokens: true, outputTokens: true, reasoningTokens: true },
  })
  return estimateNextContextTokens(rows)
}

/** roomId 가 없으면(새 대화) 컨텍스트는 null. 볼 수 없는 방이면 null(404) */
export async function loadAgentStatus(userId: string, roomId: string | null): Promise<AgentStatus | null> {
  if (roomId && !(await canSeeRoom(roomId, userId))) return null
  const choice = modelFor("agent")
  const model = modelKey(choice)
  const [b, used, tokens, user] = await Promise.all([
    budgetFor(userId),
    spentNow(userId),
    roomId ? contextTokens(roomId) : Promise.resolve(null),
    prisma.user.findUnique({ where: { id: userId }, select: { agentPermissionMode: true } }),
  ])
  return {
    model,
    ...(choice.reasoning ? { reasoning: choice.reasoning } : {}),
    permissionMode: parseAgentPermissionMode(user?.agentPermissionMode),
    context: { tokens, limit: contextWindowFor(model) },
    budget: { todayKrw: used.userTodayKrw, dailyLimitKrw: userDailyLimit(b, userId), monthKrw: used.monthKrw, monthlyLimitKrw: Number.isFinite(b.monthlyKrw) ? b.monthlyKrw : 0 },
  }
}
