// 에이전트 — 라우트가 부르는 쪽. 묻기(실행 열기) · 확인/취소 · 방 화면 상태 · 스트림 다시 붙기.
// 계획: mydocs/plans/2026-10-28-omnis-messenger-agent.md 3단계
import { proactiveOn } from "@/lib/proactive/config"
import { promptsForMessages } from "@/lib/proactive/store"
import type { PromptView } from "@/lib/schemas/omnis-prompt"
import type { ModelMessage } from "ai"
import { start, getRun } from "workflow/api"
import { createModelCallToUIChunkTransform } from "@ai-sdk/workflow"
import { prisma } from "@/lib/db"
import type { Prisma } from "@/generated/prisma/client"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { roomNameFrom, type OmnisRoomMessage } from "@/lib/omnis-room"
import type { AskSource } from "@/lib/omnis-ask"
import { createRun, finishRun, freshRunning, limitRefusal, lockRoom, lockUser, runningRefusal, RUNNING_STALE_MS, type Fail, type RunQuestion } from "./open-run"
import { afterEnqueue, checkQueueFiles, insertQueueItem, listQueue, seenClientId, watchIfWaiting, type QueueItem } from "./queue"
import { omnisAgentWorkflow } from "./workflow"
import { approvalResponses } from "./messages"
import { checkDecision, type StepStatus } from "./approval"
import { chatDecision } from "./chat-approval"
import type { WritePreview } from "./tools"
import { toolTrail, type ToolUse } from "./tool-trail"
import { stopRun } from "./stop"
import { AGENT_STOP_NAMESPACE } from "./stop-stream"
import { readAttachment } from "./attachments-server"
import { peopleRoomTitle } from "@/lib/chat-people-rules"
import { sanitizeClientEnv } from "@/lib/client-env"

export type { Fail } from "./open-run"

/** 확인 카드 — 화면이 그리는 모양 */
export interface AgentCard {
  id: string
  runId: string
  toolName: string
  status: StepStatus
  preview: WritePreview
  planHash: string
  blockedReason: string | null
  result: string | null
  createdAt: string
  decidedAt: string | null
  /** 이 카드를 연 실행의 요청자 — 공유 세션에서는 요청자만 [확인] · [취소] 를 누른다(서버는 checkDecision 이 막는다) */
  requester?: { id: string; name: string }
  /** 보는 사람이 누를 수 있는가 */
  canDecide?: boolean
  /** 자동 승인 모드에서 서버가 승인한 카드(lib/agent/permission-mode.ts) */
  auto?: boolean
}

/** 사람 방(@옴니스)에서 연 공유 세션이면 그 방 — 보는 사람 기준 이름(1:1 은 상대 이름) */
export interface SessionOrigin {
  id: string
  title: string
}

export interface AgentRoomState {
  room: {
    id: string
    name: string
    origin: SessionOrigin | null
    /** 세션 주인(연 사람 · 인계받은 사람). 공유 · 해제 · 인계는 주인만(lib/omnis-session-share.ts) */
    owner?: { id: string; name: string } | null
    isOwner?: boolean
    /** 볼 수 있는 사람 수(주인 포함). 2 이상이면 공유 중 */
    memberCount?: number
    /** 옴니스가 먼저 말 거는 방(lib/omnis-inbox.ts) — 이름을 바꾸지 않고 삭제 · 공유를 두지 않는다 */
    inbox?: boolean
  }
  messages: OmnisRoomMessage[]
  cards: AgentCard[]
  /** 돌고 있는 실행 — 새로고침 뒤 스트림을 다시 붙는다 */
  activeRun: { id: string; status: string } | null
  /** 질문 글 id → 그 질문에 답하며 옴니스가 쓴 도구(부른 순서). 답이 끝나도 · 새로고침해도 남는다 */
  tools: Record<string, ToolUse[]>
  /** 이 앞에 글이 더 있는가 — 위로 올리면 OMNIS_PAGE_SIZE 개씩 더 받는다 */
  hasMore: boolean
  /** 사용자가 멈춘 질문 글 id → 그때까지의 답 글 id(「중지됨」 을 붙인다). 글 없이 멈췄으면 null(「답을 멈췄어요」) */
  stopped: Record<string, string | null>
  /** 공유 세션에서 남이 연 실행이 돌고 있으면 그 사람 이름. 남의 스트림에는 붙지 않는다(reattach 는 본인만) */
  busyBy: string | null
  /** 아직 보내지 않은 글(입력 큐) — 누가 쌓았든 다 보인다 */
  queue: QueueItem[]
  /** 옴니스가 먼저 물은 카드(lib/proactive) — 이 페이지의 글에 매단 것. 꺼져 있거나 옴니스 방이 아니면 없다 */
  prompts?: PromptView[]
}

/**
 * 내가 참여한 옴니스 방 — 내 세션, 또는 내가 든 사람 방에서 연 공유 세션(참여자를 그 방과 같게 둔다, lib/omnis-mention.ts).
 * 목록에서 지운 대화(ChatRoomPref.hiddenAt)는 없는 방과 같다 — 화면 · 묻기 · 상태 모두 404
 */
async function ownRoom(roomId: string, userId: string) {
  const [room, pref] = await Promise.all([
    prisma.chatRoom.findFirst({
      where: { id: roomId, kind: "OMNIS_DM", members: { some: { userId } } },
      select: { id: true, name: true, originRoomId: true, inboxOfUserId: true, createdById: true, createdBy: { select: { id: true, name: true } }, _count: { select: { members: true } } },
    }),
    prisma.chatRoomPref.findUnique({ where: { userId_roomKey: { userId, roomKey: `room:${roomId}` } }, select: { hiddenAt: true } }),
  ])
  return pref?.hiddenAt ? null : room
}

type FileShape = NonNullable<OmnisRoomMessage["files"]>[number]

function shapeMessage(m: { id: string; content: string; createdAt: Date; authorId: string; author?: { id: string; name: string }; omnisQuery: { sources: unknown } | null; files?: FileShape[] }): OmnisRoomMessage {
  return {
    id: m.id,
    content: m.content,
    createdAt: m.createdAt.toISOString(),
    fromOmnis: m.authorId === SYSTEM_USER_ID,
    // 사람 글은 누가 썼는지 — 공유 세션에서 남의 글을 왼쪽에 이름과 함께 그린다
    ...(m.authorId !== SYSTEM_USER_ID && m.author ? { author: { id: m.author.id, name: m.author.name } } : {}),
    sources: Array.isArray(m.omnisQuery?.sources) ? (m.omnisQuery.sources as unknown as AskSource[]) : [],
    ...(m.files?.length ? { files: m.files } : {}),
  }
}

function shapeCard(s: {
  id: string; runId: string; toolName: string; status: string; preview: unknown; planHash: string
  blockedReason: string | null; result: string | null; createdAt: Date; decidedAt: Date | null; decidedById?: string | null
}, requester?: { id: string; name: string }, viewerId?: string): AgentCard {
  return {
    id: s.id, runId: s.runId, toolName: s.toolName, status: s.status as StepStatus, preview: s.preview as WritePreview,
    planHash: s.planHash, blockedReason: s.blockedReason, result: s.result,
    createdAt: s.createdAt.toISOString(), decidedAt: s.decidedAt?.toISOString() ?? null,
    ...(requester ? { requester, canDecide: requester.id === viewerId } : {}),
    // 자동 승인 — 사람 없이 승인 시각만 있다(lib/agent/store.ts savePass)
    ...(s.decidedAt && !s.decidedById && ["APPROVED", "EXECUTED", "FAILED"].includes(s.status) ? { auto: true } : {}),
  }
}

/** 방을 열 때 · 위로 올릴 때 한 번에 받는 글 수(2026-10-29 「매번 전부 불러오지 말고」) */
export const OMNIS_PAGE_SIZE = 30

const FILE_SELECT = { id: true, name: true, path: true, size: true, mimeType: true } as const
const MESSAGE_SELECT = {
  id: true, content: true, createdAt: true, authorId: true, author: { select: { id: true, name: true } }, omnisQuery: { select: { sources: true } },
  files: { select: FILE_SELECT, orderBy: { createdAt: "asc" } },
} as const

/**
 * 글 한 페이지(최근부터 거꾸로 PAGE+1 개를 읽어 더 있는지 안다) + 그 글들의 질문에 붙은 도구 기록.
 * 실행은 누가 열었든 다 읽는다 — 공유 세션에서 남의 질문에 붙은 도구 · 멈춤도 같은 자리에 보인다
 */
async function messagePage(roomId: string, before?: Date) {
  const rows = await prisma.chatMessage.findMany({
    where: { roomId, deletedAt: null, ...(before ? { createdAt: { lt: before } } : {}) },
    orderBy: { createdAt: "desc" },
    take: OMNIS_PAGE_SIZE + 1,
    select: MESSAGE_SELECT,
  })
  const hasMore = rows.length > OMNIS_PAGE_SIZE
  const page = rows.slice(0, OMNIS_PAGE_SIZE).reverse()
  // 같은 질문을 다시 물으면(retryOf) 실행이 둘 — 이어 붙인다. 이 페이지의 질문만 읽는다(실행 대화는 길다)
  const runs = await prisma.agentRun.findMany({
    where: { roomId, questionMessageId: { in: page.map((m) => m.id) } },
    orderBy: { createdAt: "asc" },
    select: { questionMessageId: true, messages: true, status: true, stoppedMessageId: true },
  })
  const tools: Record<string, ToolUse[]> = {}
  const stopped: Record<string, string | null> = {}
  for (const r of runs) {
    const t = toolTrail(r.messages as unknown as { role: string; content: unknown }[])
    if (t.length) tools[r.questionMessageId] = [...(tools[r.questionMessageId] ?? []), ...t]
    // 같은 질문의 마지막 실행만 본다(다시 물어 답을 받았으면 멈춤 표시는 없다)
    if (r.status === "STOPPED") stopped[r.questionMessageId] = r.stoppedMessageId
    else delete stopped[r.questionMessageId]
  }
  return { messages: page.map(shapeMessage), tools, hasMore, stopped }
}

/** 공유 세션의 원래 방 — 보는 사람 기준 이름. 개인 세션이면 null */
async function sessionOrigin(originRoomId: string | null, userId: string): Promise<SessionOrigin | null> {
  if (!originRoomId) return null
  const r = await prisma.chatRoom.findUnique({
    where: { id: originRoomId },
    select: { id: true, kind: true, name: true, dmKey: true, members: { select: { user: { select: { id: true, name: true } } } } },
  })
  return r ? { id: r.id, title: peopleRoomTitle(r, r.members.map((m) => m.user), userId) } : null
}

export async function loadAgentRoom(roomId: string, userId: string): Promise<AgentRoomState | null> {
  const room = await ownRoom(roomId, userId)
  if (!room) return null
  const [page, steps, active, origin, others] = await Promise.all([
    messagePage(roomId),
    // 카드는 누가 연 실행이든 다 보인다 — 누를 수 있는 사람은 그 실행의 요청자뿐(canDecide)
    prisma.agentStep.findMany({ where: { run: { roomId } }, orderBy: { createdAt: "asc" }, include: { run: { select: { userId: true } } } }),
    prisma.agentRun.findFirst({
      where: { roomId, userId, status: { in: ["RUNNING", "AWAITING_APPROVAL"] } },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true, updatedAt: true },
    }),
    sessionOrigin(room.originRoomId, userId),
    room.originRoomId
      ? prisma.agentRun.findFirst({
          where: { roomId, userId: { not: userId }, status: "RUNNING", updatedAt: { gt: new Date(Date.now() - RUNNING_STALE_MS) } },
          select: { userId: true },
        })
      : null,
    prisma.chatRoomMember.update({ where: { roomId_userId: { roomId, userId } }, data: { lastReadAt: new Date() } }),
  ])
  const [queue, prompts] = await Promise.all([listQueue(roomId), roomPrompts(room.inboxOfUserId, userId, page.messages)])
  const live = active && (active.status !== "RUNNING" || Date.now() - active.updatedAt.getTime() < RUNNING_STALE_MS) ? active : null
  const requesterIds = [...new Set(steps.map((s) => s.run.userId))]
  const names = requesterIds.length
    ? new Map((await prisma.user.findMany({ where: { id: { in: requesterIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]))
    : new Map<string, string>()
  return {
    room: { id: room.id, name: room.name, origin, owner: room.createdBy, isOwner: room.createdById === userId, memberCount: room._count.members, ...(room.inboxOfUserId ? { inbox: true } : {}) },
    messages: page.messages,
    cards: steps.map(({ run, ...s }) => shapeCard(s, { id: run.userId, name: names.get(run.userId) ?? "" }, userId)),
    activeRun: live ? { id: live.id, status: live.status } : null,
    tools: page.tools,
    hasMore: page.hasMore,
    stopped: page.stopped,
    ...(prompts ? { prompts } : {}),
    busyBy: others ? ((await prisma.user.findUnique({ where: { id: others.userId }, select: { name: true } }))?.name ?? "다른 분") : null,
    queue,
  }
}

/** 내가 참여한 옴니스 방인가 — 큐 API 가 본다 */
export async function isOmnisRoomMember(roomId: string, userId: string): Promise<boolean> {
  return !!(await ownRoom(roomId, userId))
}

/** 큐와 도는 실행만 — 화면이 몇 초마다 읽는다(글은 싣지 않는다) */
export async function loadQueueState(roomId: string, userId: string) {
  const [queue, active] = await Promise.all([
    listQueue(roomId),
    prisma.agentRun.findFirst({ where: { roomId, userId, ...freshRunning() }, orderBy: { createdAt: "desc" }, select: { id: true, status: true } }),
  ])
  return { queue, activeRun: active }
}

/** 옴니스 방이고 먼저 묻기가 켜져 있을 때만 카드를 읽는다 — 꺼져 있으면 질의도 없다 */
async function roomPrompts(inboxOfUserId: string | null, userId: string, messages: { id: string }[]): Promise<PromptView[] | null> {
  if (!inboxOfUserId || inboxOfUserId !== userId || !(await proactiveOn())) return null
  return promptsForMessages(userId, messages.map((m) => m.id))
}

/** 위로 올릴 때 — before 보다 앞의 글 한 페이지 */
export async function loadAgentRoomOlder(roomId: string, userId: string, before: Date) {
  const room = await ownRoom(roomId, userId)
  if (!room) return null
  const page = await messagePage(roomId, before)
  const prompts = await roomPrompts(room.inboxOfUserId, userId, page.messages)
  return prompts ? { ...page, prompts } : page
}

function streamResponse(workflowRunId: string, readable: ReadableStream, headers: Record<string, string>) {
  return { workflowRunId, stream: readable.pipeThrough(createModelCallToUIChunkTransform()), headers }
}

export interface Started {
  ok: true
  runId: string
  question: OmnisRoomMessage
  stream: ReadableStream
  headers: Record<string, string>
}

/** 바로 묻지 않고 큐에 넣었다(또는 같은 글을 이미 받았다) — 화면은 방 · 큐를 다시 읽는다 */
export interface Queued {
  ok: true
  queued: true
  roomId: string
}

/** 트랜잭션 안에서 첨부를 잡지 못했다 — 그사이 다른 글에 붙었다. 질문 글까지 되돌린다 */
class AttachRace extends Error {}

/**
 * 붙일 파일을 고른다 — 새 글이면 고른 id 가 내 것 · 아직 안 붙은 것인지(lib/file-access.ts), 다시 묻기면 그 글에 이미 붙은 것.
 * 그리고 모델이 읽을 모양으로 연다(시놀로지를 읽으니 트랜잭션 밖에서)
 */
async function attachmentsFor(input: { roomId: string; userId: string; retryOf?: string; fileIds?: string[] }) {
  const select = { id: true, name: true, path: true, size: true, mimeType: true, privateToUserId: true, messageId: true, taskId: true } as const
  let rows: { id: string; name: string; path: string; size: number; mimeType: string; messageId: string | null }[]
  if (input.retryOf) {
    const targets = await prisma.$transaction((tx) => retryTargets(tx, { roomId: input.roomId, userId: input.userId, retryOf: input.retryOf! }))
    rows = await prisma.file.findMany({ where: { messageId: { in: targets.map((t) => t.id) } }, select, orderBy: { createdAt: "asc" } })
  } else {
    const ids = input.fileIds ?? []
    if (ids.length === 0) return { ok: true as const, ids, files: [] }
    const bad = await checkQueueFiles(ids, input.userId)
    if (bad) return bad
    const found = await prisma.file.findMany({ where: { id: { in: ids } }, select })
    rows = ids.map((id) => found.find((f) => f.id === id)!)
  }
  return { ok: true as const, ids: rows.map((r) => r.id), files: await Promise.all(rows.map(async (r) => ({ name: r.name, messageId: r.messageId, read: await readAttachment(r) }))) }
}

/** 다시 묻기 — 그 글이 큐에서 여럿을 묶어 보낸 것이면 함께 묶인 글까지 */
async function retryTargets(tx: Prisma.TransactionClient, input: { roomId: string; userId: string; retryOf: string }) {
  const item = await tx.agentQueueItem.findUnique({ where: { messageId: input.retryOf }, select: { runId: true } })
  const mates = item?.runId ? await tx.agentQueueItem.findMany({ where: { runId: item.runId }, select: { messageId: true } }) : []
  const ids = [...new Set([input.retryOf, ...mates.flatMap((m) => m.messageId ?? [])])]
  return tx.chatMessage.findMany({ where: { id: { in: ids }, roomId: input.roomId, authorId: input.userId, deletedAt: null }, orderBy: { createdAt: "asc" } })
}

/**
 * 옴니스 방에 묻는다 — 질문 글을 남기고 실행을 연다. content 는 새 글, retryOf 는 답을 못 받은 내 글.
 * fileIds 는 질문에 붙일 파일(POST /api/files scope=private 로 올린 것) — 질문 글에 붙이고, 모델은 이미지 · 본문을 읽는다.
 * 확인을 기다리던 앞 실행이 있으면 버린다(카드는 EXPIRED) — 새 글이 오면 앞의 제안은 낡은 것이다.
 * 다만 그 글이 「네, 진행해 줘」「취소」 처럼 짧은 확정이면 버리지 않고 카드를 누른 것과 같이 정한다(decideByChat).
 * clientId 가 있으면 — 실행이 돌고 있거나 앞에 쌓인 글이 있을 때 거절하지 않고 큐에 넣고(Queued), 같은 글을 두 번 받지 않는다
 */
export async function startAgentTurn(input: {
  roomId: string; userId: string; content?: string; retryOf?: string; fileIds?: string[]; clientId?: string
  /** 사람 방의 @옴니스 로 연 첫 실행 — 끝나면 그 방에 안내 한 줄(lib/omnis-mention-notice.ts) */
  notifyOrigin?: boolean
}): Promise<Started | Queued | Fail> {
  const { roomId, userId } = input
  if (!(await ownRoom(roomId, userId))) return { ok: false, status: 404, error: "대화를 찾을 수 없습니다" }
  if (!input.retryOf && !input.content) return { ok: false, status: 400, error: "보낼 내용이 없습니다" }
  const clientId = input.retryOf ? undefined : input.clientId
  if (clientId) {
    const seen = await seenClientId(prisma, clientId, userId)
    if (seen === "foreign") return { ok: false, status: 409, error: "잘못된 clientId 입니다" }
    if (seen) return { ok: true, queued: true, roomId: seen.roomId }
  }
  const attach = await attachmentsFor(input)
  if (!attach.ok) return { ok: false, status: attach.status, error: attach.error }
  if (input.content && !input.retryOf && attach.ids.length === 0) {
    const decided = await decideByChat({ roomId, userId, content: input.content, clientId })
    if (decided) return decided
  }

  // 받을지 정하고(돌고 있는 실행 · 하루 상한) 질문 글 · 실행을 만드는 것까지 한 트랜잭션 — 사람마다 잠근다.
  // 잠그지 않으면 같은 사람이 연달아 보낸 두 요청이 둘 다 「돌고 있는 실행 없음」 을 보고 동시에 실행을 연다
  const gate = await prisma.$transaction(async (tx) => {
    await lockUser(tx, userId)
    // 공유 세션은 여러 사람이 묻는다 — 방마다도 잠그고, 남이 연 실행이 돌고 있으면 받지 않는다(한 방에 실행은 하나).
    // 잠금 순서는 늘 사람 → 방이라 서로 기다리며 멈추지 않는다
    await lockRoom(tx, roomId)
    let refused = await runningRefusal(tx, userId, roomId)
    if (!refused && (await tx.agentRun.findFirst({ where: { roomId, userId: { not: userId }, ...freshRunning() }, select: { id: true } }))) {
      refused = { ok: false, status: 409, running: true, error: "옴니스가 아직 다른 분의 글에 답하는 중입니다. 끝난 뒤 보내 주세요" }
    }
    if (clientId) {
      // 턴이 막 끝나 곧 나갈 글이 앞에 있으면 그 뒤에 선다. 승인 대기 중에 새로 쓴 글은 예전대로 앞 제안을 버리고 바로 간다
      const ahead = !refused
        && (await tx.agentQueueItem.count({ where: { roomId, status: "WAITING", heldReason: null } })) > 0
        && (await tx.agentRun.count({ where: { roomId, status: "AWAITING_APPROVAL" } })) === 0
      if (refused?.running || ahead) {
        return (await insertQueueItem(tx, { roomId, userId, clientId, content: input.content!, fileIds: attach.ids })) ?? ({ ok: true, queued: true, roomId } satisfies Queued)
      }
    }
    refused ??= await limitRefusal(tx, userId)
    if (refused) return refused

    let questions: RunQuestion[]
    let question: { id: string; content: string; createdAt: Date; authorId: string }
    if (input.retryOf) {
      const targets = await retryTargets(tx, { roomId, userId, retryOf: input.retryOf })
      const target = targets.find((t) => t.id === input.retryOf)
      if (!target) return { ok: false as const, status: 404, error: "다시 물을 글을 찾을 수 없습니다" }
      const answered = await tx.chatMessage.count({ where: { roomId, authorId: SYSTEM_USER_ID, createdAt: { gt: target.createdAt } } })
      if (answered > 0) return { ok: false as const, status: 409, error: "이미 답을 받은 글입니다" }
      question = target
      questions = targets.map((t) => ({ message: t, files: attach.files.filter((f) => f.messageId === t.id) }))
    } else {
      const now = new Date()
      question = await tx.chatMessage.create({ data: { roomId, authorId: userId, content: input.content!, createdAt: now, clientId } })
      await tx.chatRoom.update({ where: { id: roomId }, data: { lastMessageAt: now } })
      if (attach.ids.length) {
        // 위에서 본 뒤 그사이 다른 글에 붙었으면 잡지 못한다 — 질문 글까지 되돌린다
        const claimed = await tx.file.updateMany({
          where: { id: { in: attach.ids }, privateToUserId: userId, messageId: null, taskId: null },
          data: { messageId: question.id },
        })
        if (claimed.count !== attach.ids.length) throw new AttachRace()
      }
      questions = [{ message: question, files: attach.files }]
    }

    // 확인을 기다리던 앞 실행은 버린다
    const stale = await tx.agentRun.findMany({ where: { roomId, status: "AWAITING_APPROVAL" }, select: { id: true } })
    if (stale.length) {
      await tx.agentStep.updateMany({ where: { runId: { in: stale.map((r) => r.id) }, status: "PENDING" }, data: { status: "EXPIRED" } })
      await tx.agentRun.updateMany({ where: { id: { in: stale.map((r) => r.id) } }, data: { status: "CANCELLED" } })
    }

    const run = await createRun(tx, { roomId, userId, questions, notifyOrigin: input.notifyOrigin })
    return { ok: true as const, run, question }
  }).catch((err) => {
    if (err instanceof AttachRace) return { ok: false as const, status: 409, error: "이미 다른 글에 붙은 파일입니다 — 다시 올려 주세요" }
    // 같은 clientId 가 다른 길로 먼저 저장됐다
    if (clientId && (err as { code?: string }).code === "P2002") return { ok: true, queued: true, roomId } satisfies Queued
    throw err
  })
  if (!gate.ok) return gate
  if (!("run" in gate) || !gate.run) {
    await afterEnqueue(roomId, userId, clientId)
    return { ok: true, queued: true, roomId }
  }
  const { run, question } = gate

  const wf = await start(omnisAgentWorkflow, [run.id])
  await prisma.agentRun.update({ where: { id: run.id }, data: { workflowRunId: wf.runId } })
  const r = streamResponse(wf.runId, wf.readable, { "x-agent-run-id": run.id, "x-question-id": question.id })
  return {
    ok: true, runId: run.id,
    question: shapeMessage({ ...question, omnisQuery: null, author: { id: userId, name: "" } }),
    stream: r.stream, headers: r.headers,
  }
}

/** 사람 방의 @옴니스 로 여는 세션 — 그 방 참여자 모두가 참여자다(lib/omnis-mention.ts) */
export interface SessionFrom {
  roomId: string
  memberIds: string[]
  name: string
  /** 방을 만든 뒤 · 실행을 열기 전에 — 사람 방에 시작 안내를 남긴다 */
  beforeStart?: (sessionId: string) => Promise<void>
}

/** 새 대화 — 첫 글과 함께 방을 만들고 바로 연다. 빈 방은 만들지 않는다. origin 이 있으면 그 방에서 연 공유 세션이다 */
export async function startAgentRoom(userId: string, content: string, fileIds: string[] = [], opts: { origin?: SessionFrom; clientId?: string } = {}): Promise<(Started & { roomId: string }) | Queued | Fail> {
  const origin = opts.origin
  const { clientId } = opts
  if (clientId) {
    const seen = await seenClientId(prisma, clientId, userId)
    if (seen === "foreign") return { ok: false, status: 409, error: "잘못된 clientId 입니다" }
    if (seen) return { ok: true, queued: true, roomId: seen.roomId }
  }
  // 받지 않을 요청이면 방부터 만들지 않는다(잠금 없이 먼저 본다 — 경합은 startAgentTurn 이 다시 막는다).
  // 다른 대화에서 답을 받는 중이어도 clientId 가 있으면 방을 만들고 그 글을 큐에 넣는다
  const early = (clientId ? null : await runningRefusal(prisma, userId, null)) ?? (await limitRefusal(prisma, userId))
  if (early) return early
  if (fileIds.length) {
    // 붙일 수 없는 파일이면 방부터 만들지 않는다(같은 판정을 startAgentTurn 이 트랜잭션 안에서 다시 한다)
    const bad = await checkQueueFiles(fileIds, userId)
    if (bad) return bad
  }
  const now = new Date()
  const memberIds = origin ? [...new Set([userId, ...origin.memberIds])] : [userId]
  const room = await prisma.chatRoom.create({
    data: {
      name: origin?.name ?? roomNameFrom(content), kind: "OMNIS_DM", createdById: userId, originRoomId: origin?.roomId ?? null,
      // 요청자만 읽은 것으로 — 다른 참여자에게는 새 세션이 안 읽은 대화로 보인다
      // 방에서 연 세션의 다른 참여자는 방 공유(ROOM)로 들어온다 — 방을 나가면 함께 빠진다(lib/omnis-mention-notice.ts)
      members: { create: memberIds.map((id) => ({ userId: id, lastReadAt: id === userId ? now : null, shareKind: id === userId ? null : ("ROOM" as const) })) },
    },
    select: { id: true },
  })
  if (origin?.beforeStart) await origin.beforeStart(room.id)
  const r = await startAgentTurn({ roomId: room.id, userId, content, fileIds, clientId, notifyOrigin: !!origin })
  if (!r.ok) {
    // 경합으로 막혔으면 빈 방을 남기지 않는다(글이 없을 때만 — 참여자 행은 cascade)
    if ((await prisma.chatMessage.count({ where: { roomId: room.id } })) === 0) await prisma.chatRoom.delete({ where: { id: room.id } })
    return r
  }
  if ("queued" in r) {
    // 같은 글이 다른 방에서 먼저 저장됐다(두 번 보내기) — 방금 만든 빈 방은 지운다
    const seen = clientId ? await seenClientId(prisma, clientId, userId) : null
    if (!seen || seen === "foreign" || seen.roomId === room.id) return { ok: true, queued: true, roomId: room.id }
    await prisma.chatRoom.delete({ where: { id: room.id } })
    return { ok: true, queued: true, roomId: seen.roomId }
  }
  return { ...r, roomId: room.id, headers: { ...r.headers, "x-room-id": room.id } }
}

const clientEnvJson = (raw: unknown) => sanitizeClientEnv(raw) as Prisma.InputJsonValue | null

/**
 * 확인 카드에 [확인] · [취소]. 승인은 화면이 받은 planHash 에 묶이고(바뀌었으면 거절), PENDING 일 때 한 번만 된다.
 * 그 구간의 카드가 모두 정해지면 승인 응답을 대화에 붙여 같은 실행을 이어 간다(스트림을 돌려준다).
 */
export async function decideAgentStep(input: { stepId: string; userId: string; decision: "approve" | "reject"; planHash: string; env?: unknown }):
  Promise<{ ok: true; card: AgentCard; continued: { stream: ReadableStream; headers: Record<string, string> } | null } | Fail> {
  const step = await prisma.agentStep.findUnique({ where: { id: input.stepId }, include: { run: { select: { id: true, userId: true, roomId: true, status: true, messages: true } } } })
  const check = checkDecision(
    step ? { ...step, status: step.status as StepStatus } : null,
    { userId: input.userId, ownerId: step?.run.userId ?? "", decision: input.decision, planHash: input.planHash }
  )
  if (!check.ok) return check
  if (step!.run.status !== "AWAITING_APPROVAL") return { ok: false, status: 409, error: "이 제안을 기다리던 실행이 끝났습니다" }

  // 한 번만 — PENDING 이고 해시가 같을 때만 바뀐다. 동시에 두 번 눌러도 하나만 통과한다
  const done = await prisma.agentStep.updateMany({
    where: { id: step!.id, status: "PENDING", planHash: input.planHash },
    data: {
      status: input.decision === "approve" ? "APPROVED" : "REJECTED", decidedById: input.userId, decidedAt: new Date(),
      // 기능 요청 전달 카드만 — [확인] 을 누른 기기의 사용 환경을 요청과 함께 남긴다(lib/client-env.ts 가 거른 값)
      ...(input.decision === "approve" && step!.toolName === "request_feature" && clientEnvJson(input.env) ? { clientEnv: clientEnvJson(input.env)! } : {}),
    },
  })
  if (done.count !== 1) return { ok: false, status: 409, error: "이미 처리된 제안입니다" }

  const runId = step!.runId
  const all = await prisma.agentStep.findMany({ where: { runId }, orderBy: { createdAt: "asc" } })
  const card = shapeCard(all.find((s) => s.id === step!.id)!)
  if (all.some((s) => s.status === "PENDING")) return { ok: true, card, continued: null }

  // 이 실행의 대화에 아직 응답이 없는 승인 요청에만 응답을 붙인다
  const messages = step!.run.messages as unknown as ModelMessage[]
  const answered = new Set<string>()
  for (const m of messages) {
    if (m.role === "tool" && Array.isArray(m.content)) {
      for (const p of m.content as { type: string; approvalId?: string }[]) if (p.type === "tool-approval-response" && p.approvalId) answered.add(p.approvalId)
    }
  }
  const toAnswer = all.filter((s) => !answered.has(s.approvalId) && ["APPROVED", "REJECTED", "BLOCKED"].includes(s.status))
  const next = [...messages, approvalResponses(toAnswer)]

  // AWAITING → RUNNING 도 조건부로 — 두 카드의 마지막 결정이 동시에 와도 이어 가기는 한 번
  const moved = await prisma.agentRun.updateMany({
    where: { id: runId, status: "AWAITING_APPROVAL" },
    data: { status: "RUNNING", messages: next as unknown as Prisma.InputJsonValue },
  })
  if (moved.count !== 1) return { ok: true, card, continued: null }

  const wf = await start(omnisAgentWorkflow, [runId])
  await prisma.agentRun.update({ where: { id: runId }, data: { workflowRunId: wf.runId } })
  await watchIfWaiting(step!.run.roomId)
  const r = streamResponse(wf.runId, wf.readable, { "x-agent-run-id": runId })
  return { ok: true, card, continued: { stream: r.stream, headers: r.headers } }
}

/**
 * 확인을 기다리는 내 제안에 글로 답했다 — 「네, 진행해 줘」 는 [확인], 「취소」 는 [취소] 와 같다(판정: lib/agent/chat-approval.ts).
 * 판정이 null 이거나 기다리는 내 실행이 없으면 null 을 돌려 보통 묻기로 간다. 공유 세션에서 남이 연 실행은 보지 않는다(버튼과 같다).
 * 결정은 카드마다 decideAgentStep 으로 — 요청자 · planHash · PENDING 조건부 갱신 · 비밀 차단을 버튼과 똑같이 거친다.
 * 마지막 카드가 정해지면 같은 실행이 이어 가고, 그 스트림을 이 글의 답으로 돌려준다.
 */
async function decideByChat(input: { roomId: string; userId: string; content: string; clientId?: string }): Promise<Started | Fail | null> {
  const decision = chatDecision(input.content)
  if (!decision) return null
  const run = await prisma.agentRun.findFirst({
    where: { roomId: input.roomId, userId: input.userId, status: "AWAITING_APPROVAL" },
    orderBy: { createdAt: "desc" },
    select: { id: true, userId: true, steps: { where: { status: "PENDING" }, orderBy: { createdAt: "asc" } } },
  })
  if (!run || run.steps.length === 0) return null
  // 하나라도 버튼으로 눌러도 안 될 카드면 글을 남기기 전에 멈춘다 — 반쯤 승인된 채로 남지 않게
  for (const s of run.steps) {
    const check = checkDecision({ ...s, status: s.status as StepStatus }, { userId: input.userId, ownerId: run.userId, decision, planHash: s.planHash })
    if (!check.ok) return check
  }

  const now = new Date()
  const [question] = await prisma.$transaction([
    prisma.chatMessage.create({ data: { roomId: input.roomId, authorId: input.userId, content: input.content, createdAt: now, clientId: input.clientId } }),
    prisma.chatRoom.update({ where: { id: input.roomId }, data: { lastMessageAt: now } }),
  ])
  let continued: { stream: ReadableStream; headers: Record<string, string> } | null = null
  for (const s of run.steps) {
    const r = await decideAgentStep({ stepId: s.id, userId: input.userId, decision, planHash: s.planHash })
    if (r.ok && r.continued) continued = r.continued
  }
  // 그사이 같은 카드를 버튼으로 눌러 이어 가기가 거기서 났다 — 이 글에 붙일 스트림이 없다
  if (!continued) return { ok: false, status: 409, error: "이미 처리된 제안입니다" }
  return {
    ok: true, runId: run.id,
    question: shapeMessage({ ...question, omnisQuery: null, author: { id: input.userId, name: "" } }),
    stream: continued.stream,
    headers: { ...continued.headers, "x-question-id": question.id },
  }
}

/** 새로고침 뒤 돌고 있는 실행의 스트림에 다시 붙는다(처음부터 다시 보낸다) */
export async function reattachAgentRun(runId: string, userId: string): Promise<{ ok: true; stream: ReadableStream; headers: Record<string, string> } | Fail> {
  const run = await prisma.agentRun.findFirst({ where: { id: runId, userId }, select: { status: true, workflowRunId: true } })
  if (!run) return { ok: false, status: 404, error: "실행을 찾을 수 없습니다" }
  if (run.status !== "RUNNING" || !run.workflowRunId) return { ok: false, status: 409, error: "돌고 있는 실행이 아닙니다" }
  const wf = getRun(run.workflowRunId)
  const r = streamResponse(run.workflowRunId, wf.getReadable({ startIndex: 0 }), { "x-agent-run-id": runId })
  return { ok: true, stream: r.stream, headers: r.headers }
}

/** 멈춘 실행의 Workflow 가 끝나기를 기다리는 상한 — 모델 단계는 신호를 받는 즉시 끊지만, 도는 도구는 끝까지 간다 */
const STOP_WAIT_MS = 10_000

/**
 * 「답변 중지」 — 규칙은 lib/agent/stop.ts. 멈춤 신호는 그 Workflow 실행의 멈춤 스트림에 한 줄 쓰는 것이다
 * (모델 단계가 듣고 벤더 연결을 끊는다, lib/agent/model.ts). 끝나기를 기다린 뒤 돌려준다 — 화면이 곧바로 방을 다시 읽으면
 * 그때까지의 답(「중지됨」)이 이미 방에 있다. 기다림이 상한을 넘어도 STOPPED 는 이미 DB 에 있어 도구 · 다음 구간이 멈춘다.
 * run.cancel() 은 쓰지 않는다 — 구간 끝(saveAgentPass)을 건너뛰어 사용량 · 그때까지의 답이 남지 않는다(stop-stream.ts 머리말)
 */
export async function stopAgentRun(runId: string, userId: string) {
  return stopRun(runId, userId, {
    findRun: (id, uid) => prisma.agentRun.findFirst({ where: { id, userId: uid }, select: { status: true, workflowRunId: true } }),
    // 멈춤과 함께 이 방에 쌓아 둔 글도 멈춘다 — 사용자가 보내기를 눌러야 간다(입력 큐)
    stopIfRunning: async (id, uid) => {
      const run = await prisma.agentRun.findFirst({ where: { id, userId: uid }, select: { roomId: true } })
      if (!run) return 0
      return finishRun({ userId: uid, roomId: run.roomId }, "STOPPED", (tx) =>
        tx.agentRun.updateMany({ where: { id, userId: uid, status: "RUNNING" }, data: { status: "STOPPED" } }))
    },
    signal: async (workflowRunId) => {
      const wf = getRun(workflowRunId)
      try {
        const writer = wf.getWritable<{ stoppedAt: string }>({ namespace: AGENT_STOP_NAMESPACE }).getWriter()
        await writer.write({ stoppedAt: new Date().toISOString() })
        writer.releaseLock()
      } catch {
        // 이미 끝난 Workflow — 쓸 곳이 없다. 다음 구간은 DB 의 STOPPED 를 보고 열리지 않는다
      }
      await Promise.race([wf.returnValue.catch(() => null), new Promise((r) => setTimeout(r, STOP_WAIT_MS))])
    },
  })
}
