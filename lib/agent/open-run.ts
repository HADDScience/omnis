// 실행 열기 — 바로 묻기(service.ts)와 입력 큐(queue.ts)가 같이 쓴다. 받지 않을 이유 · 첨부 읽기 · 실행 행 만들기.
import type { ModelMessage } from "ai"
import { prisma } from "@/lib/db"
import type { Prisma } from "@/generated/prisma/client"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { buildOmnisContext, HISTORY_FETCH_MESSAGES } from "@/lib/omnis-history"
import { modelFor, modelKey } from "@/lib/ai-models"
import { agentQuota, kstDayStart, quotaEnabled, quotaRefusal } from "./quota"
import { budgetGate } from "@/lib/ai-budget"
import type { BudgetBlock } from "@/lib/ai-budget-rules"
import { historyWithAttachmentNames, questionWithAttachments, type ReadAttachment } from "./attachments"
import { RUNNING_STALE_MS, runningCutoff } from "./running-rules"
import { batchQuestion, holdReasonFor } from "./queue-rules"

export type Fail = { ok: false; status: number; error: string; budget?: BudgetBlock; /** 실행이 돌고 있어서 — 큐에 넣을 수 있다 */ running?: true }
export type Db = Prisma.TransactionClient | typeof prisma

// 기준값은 running-rules 한 곳 — 채팅 목록의 테두리와 큐가 같은 「도는 중」 을 본다
export { RUNNING_STALE_MS }
export const freshRunning = () => ({ status: "RUNNING" as const, updatedAt: { gt: runningCutoff() } })

/** 사람 → 방 순서로만 잠근다(서로 기다리며 멈추지 않게) */
export async function lockUser(tx: Prisma.TransactionClient, userId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`agent-run:${userId}`}))`
}
export async function lockRoom(tx: Prisma.TransactionClient, roomId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`agent-room:${roomId}`}))`
}

/** 같은 사람이 돌고 있는 실행이 있으면 — 방이 달라도. 연달아 보낸 요청이 모델을 겹쳐 부르지 않게 */
export async function runningRefusal(db: Db, userId: string, roomId: string | null): Promise<Fail | null> {
  const running = await db.agentRun.findFirst({ where: { userId, ...freshRunning() }, select: { roomId: true } })
  if (!running) return null
  return {
    ok: false, status: 409, running: true,
    error: running.roomId === roomId ? "옴니스가 아직 앞의 글에 답하는 중입니다" : "다른 대화에서 옴니스가 아직 답하는 중이에요. 끝난 뒤 보내 주세요",
  }
}

/**
 * 사람별 하루 · 회사 월 비용 상한(lib/ai-budget)에 닿았으면 429 + budget(관리자면 올리기 단추). 이미 시작한 실행 · 확인 카드는 그대로 둔다.
 * 데모 하루 상한(lib/agent/quota.ts)도 429. 환경변수가 없으면 DB 를 읽지 않는다
 */
export async function limitRefusal(db: Db, userId: string): Promise<Fail | null> {
  const budget = await budgetGate(userId)
  if (budget) return { ok: false, status: budget.status, error: budget.error, budget: budget.budget }
  const quota = agentQuota()
  if (!quotaEnabled(quota)) return null
  const since = kstDayStart()
  const [spent, runs] = await Promise.all([
    quota.dailyKrw === null ? null : db.aiUsage.aggregate({ where: { createdAt: { gte: since } }, _sum: { costKrw: true } }),
    quota.userDailyRuns === null ? 0 : db.agentRun.count({ where: { userId, createdAt: { gte: since } } }),
  ])
  const refusal = quotaRefusal({ usedKrw: Number(spent?._sum.costKrw ?? 0), userRuns: runs }, quota)
  return refusal ? { ok: false, status: refusal.status, error: refusal.error } : null
}

/** 답을 못 받은 앞 글 뒤에 두는 답 — 그 글은 문맥으로만 남고 다시 실행하지 않는다 */
export const PENDING_ACK = "(이 글에는 오류 · 중지로 답하지 못했습니다. 사용자가 다시 요청하면 그때 답합니다)"
/** 문맥 안내 뒤에 두는 짧은 답 — user/assistant 가 번갈아 오게 */
const NOTE_ACK = "알겠습니다. 빠진 앞 글이 필요하면 read_conversation 으로 읽겠습니다."

export interface RunQuestion {
  message: { id: string; content: string; createdAt: Date }
  files: { name: string; read: ReadAttachment }[]
}

/**
 * 실행 행을 만든다(트랜잭션 안 · 잠근 뒤). 질문이 여럿이면(입력 큐) 한 user 글로 묶어 모델에 준다.
 * 실행의 questionMessageId 는 마지막 글이다 — 도구 기록 · 「답을 못 받음」 이 그 글에 붙는다
 */
export async function createRun(tx: Prisma.TransactionClient, input: { roomId: string; userId: string; questions: RunQuestion[]; notifyOrigin?: boolean }) {
  const { roomId, userId, questions } = input
  const before = await tx.chatMessage.findMany({
    where: { roomId, deletedAt: null, createdAt: { lt: questions[0].message.createdAt }, id: { notIn: questions.map((q) => q.message.id) } },
    orderBy: { createdAt: "desc" },
    take: HISTORY_FETCH_MESSAGES,
    select: { content: true, authorId: true, createdAt: true, files: { select: { name: true } } },
  })
  // 앞 질문의 첨부는 이름만 문맥에 남긴다 — 이미지 · 본문을 질문마다 다시 보내면 입력 토큰이 쌓인다.
  // 글 수로는 자르지 않고 글자 예산으로 — 사용자 글을 마지막까지 남기고, 뺀 범위는 안내(note)로 알린다(lib/omnis-history.ts)
  const context = buildOmnisContext(
    before.reverse().map((m) => ({ fromOmnis: m.authorId === SYSTEM_USER_ID, content: historyWithAttachmentNames(m.content, m.files.map((f) => f.name)), at: m.createdAt })),
    { hasOlder: before.length >= HISTORY_FETCH_MESSAGES },
  )
  // 이번 질문 — 첨부가 있으면 본문(비밀은 가리고 길이는 잘라) · 이미지를 함께(lib/agent/attachments.ts)
  const batched = batchQuestion(questions.map((q) => ({ content: q.message.content, fileNames: q.files.map((f) => f.name) })))
  const asked = questionWithAttachments(batched, questions.flatMap((q) => q.files.map((f) => f.read)))
  const messages: ModelMessage[] = [
    ...(context.note ? [{ role: "user" as const, content: context.note }, { role: "assistant" as const, content: NOTE_ACK }] : []),
    ...context.turns.map((t) => ({ role: t.role === "model" ? ("assistant" as const) : ("user" as const), content: t.text })),
    // 답을 못 받은 앞 글(실패 · 중지)도 사용자가 보낸 원문이다 — 빼지 않고 문맥에 둔다.
    // 이번 질문에 섞지 않고 「답하지 못함」 으로 닫아, 실패한 요청(쓰기 등)을 모델이 다시 하지 않게 한다
    ...(context.pending ? [{ role: "user" as const, content: context.pending }, { role: "assistant" as const, content: PENDING_ACK }] : []),
    asked.images.length ? { role: "user", content: [{ type: "text", text: asked.text }, ...asked.images] } : { role: "user", content: asked.text },
  ]
  return tx.agentRun.create({
    data: {
      roomId, userId, questionMessageId: questions.at(-1)!.message.id, model: modelKey(modelFor("agent")),
      messages: messages as unknown as Prisma.InputJsonValue,
      notifyOrigin: input.notifyOrigin === true,
    },
  })
}

/**
 * 실행의 끝 상태를 적으면서, 멈춤 · 오류 · 상한이면 그 사람 · 그 방의 큐도 같은 트랜잭션에서 멈춘다.
 * 사람 잠금을 잡아 「도는 중」 을 보고 들어오던 글(enqueue)과 엇갈리지 않는다. update 가 돌려준 수가 0 이면 멈추지 않는다
 */
export async function finishRun(run: { userId: string; roomId: string }, status: string, update: (tx: Prisma.TransactionClient) => Promise<{ count: number }>): Promise<number> {
  return prisma.$transaction(async (tx) => {
    await lockUser(tx, run.userId)
    const { count } = await update(tx)
    const reason = holdReasonFor(status)
    if (count && reason) {
      await tx.agentQueueItem.updateMany({ where: { roomId: run.roomId, userId: run.userId, status: "WAITING", heldReason: null }, data: { heldReason: reason } })
    }
    return count
  }, { maxWait: 10_000, timeout: 30_000 })
}

/** 이 실행이 답하는 글 — 입력 큐로 묶인 실행이면 묶인 글 모두 */
export async function runQuestionText(run: { id: string; questionMessageId: string }): Promise<string> {
  const items = await prisma.agentQueueItem.findMany({ where: { runId: run.id, status: "SENT" }, orderBy: { seq: "asc" }, select: { content: true } })
  if (items.length > 1) return items.map((i) => i.content).join("\n\n")
  return (await prisma.chatMessage.findUnique({ where: { id: run.questionMessageId }, select: { content: true } }))?.content ?? ""
}
