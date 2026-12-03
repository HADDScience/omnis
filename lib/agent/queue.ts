// 옴니스 방 입력 큐 — 답하는 중에 보낸 글을 쌓아 두었다가, 턴이 끝나면 한 실행으로 묶어 보낸다. 규칙은 queue-rules.ts.
//
// 글이 정확히 한 번 들어가는 까닭: 넣기는 clientId(고유), 꺼내기는 사람 · 방 잠금 안의 조건부 갱신(WAITING → SENT)과
// 글 · 실행 만들기가 한 트랜잭션이다. 어디서 몇 번을 불러도(drain 은 아무 때나 불러도 된다) 같은 글이 두 번 나가지 않는다.
// 꺼내는 때: 실행의 Workflow 가 끝날 때(workflow.ts) · 화면이 큐를 읽을 때 · 아무도 안 볼 때를 위한 지킴이(queue-workflow.ts).
import { start } from "workflow/api"
import { prisma } from "@/lib/db"
import type { Prisma } from "@/generated/prisma/client"
import { checkAttachable } from "@/lib/file-access"
import { demoStorageBlocked } from "@/lib/demo"
import { agentOffReason } from "./http"
import { readAttachment } from "./attachments-server"
import { createRun, freshRunning, limitRefusal, lockRoom, lockUser, type Fail, type RunQuestion } from "./open-run"
import { nextBatch, QUEUE_MAX, type LiveRun } from "./queue-rules"
import { omnisAgentWorkflow } from "./workflow"
import { agentQueueWatchWorkflow } from "./queue-workflow"

export interface QueueItem {
  id: string
  clientId: string
  content: string
  files: { id: string; name: string }[]
  author: { id: string; name: string }
  /** 자동으로 보내지 않는 까닭. null 이면 차례가 오면 간다 */
  heldReason: string | null
}

/** 화면이 그릴 큐 — 이 방에서 아직 보내지 않은 글 모두(남의 것도) */
export async function listQueue(roomId: string): Promise<QueueItem[]> {
  const rows = await prisma.agentQueueItem.findMany({ where: { roomId, status: "WAITING" }, orderBy: { seq: "asc" } })
  if (rows.length === 0) return []
  const [users, files] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, name: true } }),
    prisma.file.findMany({ where: { id: { in: rows.flatMap((r) => r.fileIds) } }, select: { id: true, name: true } }),
  ])
  return rows.map((r) => ({
    id: r.id, clientId: r.clientId, content: r.content, heldReason: r.heldReason,
    files: r.fileIds.flatMap((id) => files.find((f) => f.id === id) ?? []),
    author: { id: r.userId, name: users.find((u) => u.id === r.userId)?.name ?? "" },
  }))
}

/** 이 clientId 의 글을 이미 받았는가(큐 · 바로 보낸 글). 남의 id 면 "foreign" */
export async function seenClientId(db: Prisma.TransactionClient | typeof prisma, clientId: string, userId: string): Promise<{ roomId: string } | "foreign" | null> {
  const [item, message] = await Promise.all([
    db.agentQueueItem.findUnique({ where: { clientId }, select: { userId: true, roomId: true } }),
    db.chatMessage.findUnique({ where: { clientId }, select: { authorId: true, roomId: true } }),
  ])
  const owner = item?.userId ?? message?.authorId
  if (!owner) return null
  return owner === userId ? { roomId: (item ?? message)!.roomId } : "foreign"
}

/** 큐에 넣는다 — 트랜잭션 안, 사람 · 방을 잠근 뒤. 파일은 미리 checkQueueFiles 로 봤다 */
export async function insertQueueItem(
  tx: Prisma.TransactionClient,
  input: { roomId: string; userId: string; clientId: string; content: string; fileIds: string[] },
): Promise<Fail | null> {
  const seen = await seenClientId(tx, input.clientId, input.userId)
  if (seen === "foreign") return { ok: false, status: 409, error: "잘못된 clientId 입니다" }
  if (seen) return null
  const waiting = await tx.agentQueueItem.count({ where: { roomId: input.roomId, userId: input.userId, status: "WAITING" } })
  if (waiting >= QUEUE_MAX) return { ok: false, status: 400, error: `보낼 글은 ${QUEUE_MAX}개까지 쌓아 둘 수 있어요` }
  if (input.fileIds.length) {
    const taken = await tx.agentQueueItem.count({ where: { status: "WAITING", fileIds: { hasSome: input.fileIds } } })
    if (taken) return { ok: false, status: 409, error: "이미 다른 글에 붙은 파일입니다 — 다시 올려 주세요" }
  }
  await tx.agentQueueItem.create({ data: input })
  return null
}

export async function checkQueueFiles(fileIds: string[], userId: string): Promise<Fail | null> {
  if (fileIds.length === 0) return null
  if (demoStorageBlocked()) return { ok: false, status: 400, error: "시연용 데모에서는 파일을 붙일 수 없습니다" }
  const found = await prisma.file.findMany({ where: { id: { in: fileIds } }, select: { id: true, privateToUserId: true, messageId: true, taskId: true } })
  const check = checkAttachable(fileIds, found, userId)
  return check.ok ? null : check
}

/** 답하는 중에 보낸 글. 그사이 턴이 끝났으면 곧바로 나간다 */
export async function enqueue(input: { roomId: string; userId: string; clientId: string; content: string; fileIds: string[] }): Promise<Fail | null> {
  // 같은 요청을 다시 받았으면 파일은 이미 큐 · 글에 붙어 있다 — 파일 검사보다 먼저 본다
  const seen = await seenClientId(prisma, input.clientId, input.userId)
  if (seen && seen !== "foreign") return null
  const bad = await checkQueueFiles(input.fileIds, input.userId)
  if (bad) return bad
  const refused = await prisma.$transaction(async (tx) => {
    await lockUser(tx, input.userId)
    await lockRoom(tx, input.roomId)
    return insertQueueItem(tx, input)
  })
  if (refused) return refused
  await afterEnqueue(input.roomId, input.userId, input.clientId)
  return null
}

/** 넣은 뒤 — 지금 보낼 수 있으면 보내고, 남으면 지킴이를 세운다. 맨 앞 글을 넣은 쪽이 세운다(수를 세면 동시에 넣은 둘이 서로 미룬다) */
export async function afterEnqueue(roomId: string, userId: string, clientId?: string) {
  await drainRoom(roomId)
  const first = await prisma.agentQueueItem.findFirst({ where: { roomId, userId, status: "WAITING", heldReason: null }, orderBy: { seq: "asc" }, select: { clientId: true } })
  if (first && first.clientId === clientId) await watchQueue(roomId, userId)
}

export async function watchQueue(roomId: string, userId: string) {
  await start(agentQueueWatchWorkflow, [roomId, userId]).catch((err) => console.error("[agent-queue] 지킴이를 세우지 못했습니다", err))
}

/** 확인 카드로 이어 간 뒤 — 기다리던 글이 있으면 지킴이를 다시 세운다(승인을 기다리는 동안에는 지킴이가 물러나 있다) */
export async function watchIfWaiting(roomId: string) {
  const rows = await prisma.agentQueueItem.findMany({ where: { roomId, status: "WAITING", heldReason: null }, select: { userId: true }, distinct: ["userId"] })
  for (const r of rows) await watchQueue(roomId, r.userId)
}

/** 고치기 — 내 글, 아직 보내지 않은 것만 */
export async function editQueueItem(id: string, userId: string, content: string): Promise<boolean> {
  return (await prisma.agentQueueItem.updateMany({ where: { id, userId, status: "WAITING" }, data: { content } })).count === 1
}
export async function removeQueueItem(id: string, userId: string): Promise<boolean> {
  return (await prisma.agentQueueItem.updateMany({ where: { id, userId, status: "WAITING" }, data: { status: "REMOVED" } })).count === 1
}

/** 멈춰 둔 내 글을 보낸다 — 사용자가 보내기를 눌렀다 */
export async function releaseQueue(roomId: string, userId: string): Promise<Fail | null> {
  const limit = await limitRefusal(prisma, userId)
  if (limit) return limit
  await prisma.agentQueueItem.updateMany({ where: { roomId, userId, status: "WAITING" }, data: { heldReason: null } })
  await drainRoom(roomId)
  await watchIfWaiting(roomId)
  return null
}

/** 큐를 보낼 수 있는 사람인가 — 재직 중이고, 그 방 참여자이고, 목록에서 지우지 않았다(service.ts ownRoom 과 같은 조건) */
async function canSend(db: Prisma.TransactionClient, roomId: string, userId: string) {
  const [member, pref] = await Promise.all([
    db.chatRoom.findFirst({ where: { id: roomId, kind: "OMNIS_DM", members: { some: { userId, user: { isActive: true } } } }, select: { id: true } }),
    db.chatRoomPref.findUnique({ where: { userId_roomKey: { userId, roomKey: `room:${roomId}` } }, select: { hiddenAt: true } }),
  ])
  return !!member && !pref?.hiddenAt
}

async function snapshot(db: Prisma.TransactionClient | typeof prisma, roomId: string) {
  const rows = await db.agentQueueItem.findMany({ where: { roomId, status: "WAITING", heldReason: null }, orderBy: { seq: "asc" } })
  if (rows.length === 0) return { rows, live: [] as LiveRun[] }
  const live = await db.agentRun.findMany({
    where: {
      OR: [
        { roomId, status: "AWAITING_APPROVAL" },
        { ...freshRunning(), OR: [{ roomId }, { userId: { in: rows.map((r) => r.userId) } }] },
      ],
    },
    select: { roomId: true, userId: true, status: true },
  })
  return { rows, live: live as LiveRun[] }
}

/** 이 방에서 차례가 된 묶음을 보낸다. 보냈으면 true. 아무 때나 몇 번을 불러도 된다 */
export async function drainRoom(roomId: string): Promise<boolean> {
  if (agentOffReason()) return false
  for (let attempt = 0; attempt < 8; attempt++) {
    const seen = await snapshot(prisma, roomId)
    const batch = nextBatch(roomId, seen.rows, seen.live)
    if (!batch) return false
    // 첨부는 시놀로지를 읽으니 잠그기 전에 연다. 그사이 새로 들어온 글은 다음 턴에 간다
    const fileIds = seen.rows.filter((r) => batch.ids.includes(r.id)).flatMap((r) => r.fileIds)
    const files = fileIds.length ? await prisma.file.findMany({ where: { id: { in: fileIds } }, select: { id: true, name: true, path: true, size: true, mimeType: true } }) : []
    const reads = new Map(await Promise.all(files.map(async (f) => [f.id, { name: f.name, read: await readAttachment(f) }] as const)))

    const run = await prisma.$transaction(async (tx) => {
      await lockUser(tx, batch.userId)
      await lockRoom(tx, roomId)
      const now = await snapshot(tx, roomId)
      const again = nextBatch(roomId, now.rows, now.live)
      if (!again || again.userId !== batch.userId) return "retry" as const
      const ids = again.ids.filter((id) => batch.ids.includes(id))
      if (ids.length === 0) return "retry" as const

      const hold = async (reason: string) => {
        await tx.agentQueueItem.updateMany({ where: { roomId, userId: batch.userId, status: "WAITING", heldReason: null }, data: { heldReason: reason } })
        return "retry" as const
      }
      if (!(await canSend(tx, roomId, batch.userId))) return hold("ACCESS")
      if (await limitRefusal(tx, batch.userId)) return hold("LIMIT")

      // 조건부로 집는다 — 그사이 지웠거나 다른 쪽이 보낸 글은 빠지고, 고친 글은 고친 내용으로 간다
      const claimed = (await tx.agentQueueItem.updateManyAndReturn({ where: { id: { in: ids }, status: "WAITING", heldReason: null }, data: { status: "SENT" } }))
        .sort((a, b) => a.seq - b.seq)
      if (claimed.length === 0) return "retry" as const
      const base = Date.now()
      const questions: RunQuestion[] = []
      for (const [i, item] of claimed.entries()) {
        // 글마다 말풍선 하나 — 시각을 1ms 씩 벌려 순서를 지킨다
        const message = await tx.chatMessage.create({
          data: { roomId, authorId: batch.userId, content: item.content, createdAt: new Date(base + i), clientId: item.clientId },
          select: { id: true, content: true, createdAt: true },
        })
        const attached: RunQuestion["files"] = []
        for (const id of item.fileIds) {
          const got = await tx.file.updateMany({ where: { id, privateToUserId: batch.userId, messageId: null, taskId: null }, data: { messageId: message.id } })
          const read = reads.get(id)
          if (got.count === 1 && read) attached.push(read)
        }
        await tx.agentQueueItem.update({ where: { id: item.id }, data: { messageId: message.id } })
        questions.push({ message, files: attached })
      }
      await tx.chatRoom.update({ where: { id: roomId }, data: { lastMessageAt: questions.at(-1)!.message.createdAt } })
      const created = await createRun(tx, { roomId, userId: batch.userId, questions })
      await tx.agentQueueItem.updateMany({ where: { id: { in: claimed.map((c) => c.id) } }, data: { runId: created.id } })
      return created
    }, { timeout: 20_000 })
    if (run === "retry") continue

    try {
      const wf = await start(omnisAgentWorkflow, [run.id])
      await prisma.agentRun.update({ where: { id: run.id }, data: { workflowRunId: wf.runId } })
    } catch (err) {
      // 글은 방에 남았다 — 실행만 실패로 적어 「다시 묻기」 가 뜨게 한다
      console.error("[agent-queue] 실행을 열지 못했습니다", err)
      await prisma.agentRun.updateMany({ where: { id: run.id, status: "RUNNING", workflowRunId: null }, data: { status: "FAILED", error: "실행을 열지 못했습니다" } })
      return false
    }
    await watchIfWaiting(roomId)
    return true
  }
  return false
}

/** 실행이 끝났다 — 그 방과, 이 사람이 다른 방에 쌓아 둔 것을 먼저 쌓인 순으로 */
export async function drainAfterRun(runId: string) {
  const run = await prisma.agentRun.findUnique({ where: { id: runId }, select: { roomId: true, userId: true } })
  if (!run) return
  const rows = await prisma.agentQueueItem.findMany({
    where: { status: "WAITING", heldReason: null, OR: [{ roomId: run.roomId }, { userId: run.userId }] },
    orderBy: { seq: "asc" }, select: { roomId: true },
  })
  for (const roomId of new Set(rows.map((r) => r.roomId))) await drainRoom(roomId)
}

/** 지킴이 한 번 — 보내 보고, 아직 기다리는 글이 있고 도는 실행 때문이면 true(더 지킨다) */
export async function watchOnce(roomId: string, userId: string): Promise<boolean> {
  await drainRoom(roomId)
  const { rows, live } = await snapshot(prisma, roomId)
  if (!rows.some((r) => r.userId === userId)) return false
  // 승인 대기면 물러난다 — 사람이 정하면 decideAgentStep 이 다시 세운다
  return !live.some((r) => r.roomId === roomId && r.status === "AWAITING_APPROVAL")
}

