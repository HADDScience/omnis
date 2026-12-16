// 아침 묶음 — 평일 08:30(한국 시각) 크론(/api/cron/morning)이 부른다. off 면 DB 를 읽지 않고 끝난다.
// 하는 일(차례로, 하나가 실패해도 다음을 한다):
//   1. 미룸이 끝난 완료 확인 알림 → 다시 묻기를 넣는다
//   2. 보낸 지 오래(주말 뺌)인데 답이 없는 것 → 무시로 세고 거둔다 → 줄이기 단계를 올린다
//   3. 「나중에」 시각이 지난 것 → 다시 보낼 줄에 넣는다
//   4. 분류 확인(OMNIS_ASK) — 받는 사람마다 오늘 물을 조각을 넣는다(lib/proactive/ask.ts)
//   5. 사람마다 보낼 것을 모아 묶음 하나로 보낸다. 분류 확인은 다른 종류와 따로 하루 3~5건

// 보낼 것이 없는 사람에게는 아무 글도 남기지 않는다.
// 계획: mydocs/plans/2026-12-04-omnis-proactive-pr3.md
import { prisma } from "@/lib/db"
import { seoulDayStart } from "@/lib/calendar/time"
import { PromptKindSchema, type PromptKind } from "@/lib/schemas/omnis-prompt"
import { proactiveLimits, proactiveOn, proactiveUsers } from "./config"
import { askOn, askUsers, queueClassify } from "./ask"
import { askPerDay, classifyBriefing } from "./ask-rules"
import { afterIgnored, confirmDoneKey, confirmDonePayload, isIgnored, isTurnedOff, levelAllows, pickBatch, type ProactiveLimits } from "./rules"
import { enqueuePrompt, postProactive, readPref, writePref } from "./store"

export interface MorningResult {
  skipped?: "off" | "no_users"
  queued: number
  /** 분류 확인으로 넣은 것 */
  asked: number
  ignored: number
  resumed: number
  dropped: number
  sent: { userId: string; count: number }[]
  errors: string[]
}

const OPEN = ["queued", "sent", "snoozed"]

/** 1. 미룸이 끝난 완료 확인 → 다시 묻기. 같은 알림에 열린 물음이 있으면 넣지 않는다 */
async function queueConfirmDone(userIds: string[], now: Date, limits: ProactiveLimits): Promise<number> {
  const due = await prisma.notification.findMany({
    where: { userId: { in: userIds }, actionType: "confirm_done", resolvedAt: null, snoozedUntil: { not: null, lte: now } },
    select: { id: true, userId: true, entityId: true, snoozedUntil: true },
  })
  let queued = 0
  for (const n of due) {
    if (!n.entityId || !n.snoozedUntil) continue
    const task = await prisma.task.findUnique({ where: { id: n.entityId }, select: { id: true, name: true, status: true } })
    if (!task || task.status === "DONE") continue
    const prior = await prisma.omnisPrompt.findMany({ where: { refType: "notification", refId: n.id }, select: { status: true, answer: true, dedupeKey: true } })
    if (prior.some((p) => OPEN.includes(p.status))) continue
    const base = confirmDoneKey(n.id, n.snoozedUntil)
    const seq = prior.filter((p) => p.dedupeKey === base || p.dedupeKey.startsWith(`${base}:`)).length
    // 인용 — 그 업무 스레드의 마지막 사람 글(전사방). 없으면 인용 없이 묻는다
    const last = await prisma.chatMessage.findFirst({
      where: { taskId: task.id, deletedAt: null, room: { kind: "COMPANY" }, authorId: { not: "system" } },
      orderBy: { createdAt: "desc" },
      select: { id: true, content: true, createdAt: true, author: { select: { name: true } } },
    })
    const row = await enqueuePrompt(
      {
        userId: n.userId,
        kind: "confirm_done",
        dedupeKey: confirmDoneKey(n.id, n.snoozedUntil, seq),
        refType: "notification",
        refId: n.id,
        payload: confirmDonePayload({
          taskId: task.id,
          taskName: task.name,
          laterCount: prior.filter((p) => p.answer === "later").length,
          quote: last ? { text: last.content, messageId: last.id, author: last.author.name, at: last.createdAt.toISOString() } : null,
          limits,
        }),
        priority: 1,
      },
      now,
    )
    if (row) queued++
  }
  return queued
}

/** 2. 답 없이 오래된 것 → 거두고 줄이기. 분류 확인은 카드가 아니라 묶음 하나를 무시 한 번으로 센다 */
async function sweepIgnored(userIds: string[], now: Date, limits: ProactiveLimits): Promise<number> {
  const sent = await prisma.omnisPrompt.findMany({
    where: { userId: { in: userIds }, status: "sent", sentAt: { not: null }, answeredAt: null },
    select: { id: true, userId: true, kind: true, sentAt: true, batchId: true },
  })
  let n = 0
  const counted = new Set<string>()
  for (const p of sent) {
    if (!p.sentAt || !isIgnored(p.sentAt, now, limits)) continue
    const done = await prisma.omnisPrompt.updateMany({ where: { id: p.id, status: "sent" }, data: { status: "expired" } })
    if (done.count === 0) continue
    n++
    const kind = PromptKindSchema.catch("confirm_done").parse(p.kind)
    if (kind === "classify_check") {
      // 같은 묶음에서 하나라도 답했으면 무시가 아니다
      const k = `${p.userId}:${p.batchId ?? p.id}`
      if (counted.has(k)) continue
      counted.add(k)
      if (p.batchId && (await prisma.omnisPrompt.count({ where: { batchId: p.batchId, kind, answeredAt: { not: null } } })) > 0) continue
    }
    await writePref(p.userId, kind, afterIgnored(await readPref(p.userId, kind), kind, now, limits))
  }
  return n
}

/** 3. 「나중에」 시각이 지난 것 → 다시 보낼 줄에 */
async function resumeSnoozed(userIds: string[], now: Date): Promise<number> {
  const r = await prisma.omnisPrompt.updateMany({
    where: { userId: { in: userIds }, status: "snoozed", snoozedUntil: { lte: now } },
    data: { status: "queued", sendAfter: now, messageId: null, sentAt: null },
  })
  return r.count
}

/** 4. 한 사람의 묶음 — 하루 한 번, 끈 종류는 거두고, 줄이기 단계가 오늘 허락한 종류만 */
async function sendBatch(userId: string, now: Date, limits: ProactiveLimits): Promise<{ sent: number; dropped: number }> {
  const already = await prisma.omnisPrompt.count({ where: { userId, priority: { gte: 1 }, sentAt: { gte: seoulDayStart(now) } } })
  if (already > 0) return { sent: 0, dropped: 0 }
  // 만료 지난 것은 거둔다
  await prisma.omnisPrompt.updateMany({ where: { userId, status: "queued", expiresAt: { lte: now } }, data: { status: "expired" } })
  const rows = await prisma.omnisPrompt.findMany({ where: { userId, status: "queued", sendAfter: { lte: now } } })
  const allowed = new Map<string, boolean>()
  const off: string[] = []
  for (const kind of new Set(rows.map((r) => r.kind))) {
    const pref = await readPref(userId, kind as PromptKind)
    if (isTurnedOff(pref)) off.push(kind)
    allowed.set(kind, !isTurnedOff(pref) && levelAllows(pref, now))
  }
  let dropped = 0
  if (off.length) dropped = (await prisma.omnisPrompt.updateMany({ where: { userId, status: "queued", kind: { in: off } }, data: { status: "dropped" } })).count
  const usable = rows.filter((r) => allowed.get(r.kind)).map((r) => ({ ...r, kind: PromptKindSchema.catch("confirm_done").parse(r.kind) }))
  const picked = pickBatch(usable.filter((r) => r.kind !== "classify_check"), limits)
  // 분류 확인 — 다른 종류와 따로 하루 3~5건(무시하면 줄인다), 오래 기다린 것부터
  const classify = usable.filter((r) => r.kind === "classify_check").sort((a, b) => a.priority - b.priority || a.createdAt.getTime() - b.createdAt.getTime())
  const asks = classify.length ? classify.slice(0, askPerDay(await readPref(userId, "classify_check"))) : []
  const send = [...picked, ...asks]
  if (send.length === 0) return { sent: 0, dropped }
  const text = picked.length === 0 ? classifyBriefing(asks.length, asks.map((r) => (r.payload as { piece?: { roomName?: string } }).piece?.roomName ?? "")) : undefined
  await postProactive(userId, rows.filter((r) => send.some((p) => p.id === r.id)), now, text)
  return { sent: send.length, dropped }
}

export async function runMorning(now = new Date()): Promise<MorningResult> {
  const out: MorningResult = { queued: 0, asked: 0, ignored: 0, resumed: 0, dropped: 0, sent: [], errors: [] }
  const [pOn, aOn] = [await proactiveOn(), await askOn()]
  if (!pOn && !aOn) return { ...out, skipped: "off" }
  const doneUsers = pOn ? await proactiveUsers() : []
  const asking = aOn ? await askUsers() : []
  const users = [...new Set([...doneUsers, ...asking])]
  if (users.length === 0) return { ...out, skipped: "no_users" }
  const limits = await proactiveLimits()
  const step = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn()
    } catch (e) {
      console.error(`[proactive/morning] ${name} 실패`, e)
      out.errors.push(name)
    }
  }
  if (doneUsers.length) await step("confirm_done", async () => void (out.queued += await queueConfirmDone(doneUsers, now, limits)))
  await step("ignored", async () => void (out.ignored = await sweepIgnored(users, now, limits)))
  await step("snoozed", async () => void (out.resumed = await resumeSnoozed(users, now)))
  if (asking.length) await step("classify", async () => void (out.asked = await queueClassify(asking, now)))
  for (const userId of users) {
    await step(`batch:${userId}`, async () => {
      const r = await sendBatch(userId, now, limits)
      out.dropped += r.dropped
      if (r.sent) out.sent.push({ userId, count: r.sent })
    })
  }
  return out
}
