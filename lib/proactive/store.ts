// 옴니스가 먼저 거는 말 — 넣기 · 보내기 · 답하기 · 목록 · 종류별 켜기.
// 화면(API) · 도구(answer_prompt · list_prompts) · 아침 크론이 모두 여기를 지난다.
// 계획: mydocs/plans/2026-12-04-omnis-proactive-pr3.md
import { randomUUID } from "node:crypto"
import { prisma } from "@/lib/db"
import { Prisma } from "@/generated/prisma"
import { getSystemUserId } from "@/lib/system-user"
import { dispatchAgentPushSafe } from "@/lib/chat-push"
import { ensureOmnisInbox } from "@/lib/omnis-inbox"
import { seoulDayStart } from "@/lib/calendar/time"
import {
  ACTIVE_PROMPT_KINDS,
  ANSWERABLE_STATUSES,
  PROMPT_ANSWER_LABEL,
  PromptKindSchema,
  PromptPayloadSchema,
  PromptStatusSchema,
  type PromptAnswer,
  type PromptKind,
  type PromptPayload,
  type PromptVia,
  type PromptView,
} from "@/lib/schemas/omnis-prompt"
import { proactiveLimits } from "./config"
import { afterAnswered, batchText, isTurnedOff, NEW_PREF, nextMorning, urgentAllowed, type PrefState } from "./rules"

type Row = Prisma.OmnisPromptGetPayload<object>

export function toView(r: Row): PromptView {
  const p = PromptPayloadSchema.safeParse(r.payload)
  const payload: PromptPayload = p.success ? p.data : { question: "", options: [] }
  return {
    id: r.id,
    kind: PromptKindSchema.catch("confirm_done").parse(r.kind),
    status: PromptStatusSchema.catch("dropped").parse(r.status),
    messageId: r.messageId,
    question: payload.question,
    quote: payload.quote ?? null,
    options: payload.options,
    taskId: payload.taskId ?? null,
    answer: (r.answer as PromptAnswer | null) ?? null,
    sentAt: r.sentAt?.toISOString() ?? null,
    answeredAt: r.answeredAt?.toISOString() ?? null,
    piece: payload.piece ?? null,
    candidates: payload.candidates ?? [],
  }
}

// ─── 줄이기 상태 ───────────────────────────────────────

export async function readPref(userId: string, kind: PromptKind): Promise<PrefState> {
  const r = await prisma.omnisPromptPref.findUnique({ where: { userId_kind: { userId, kind } } })
  return r ? { level: r.level, ignoredStreak: r.ignoredStreak, lastSentAt: r.lastSentAt, mutedUntil: r.mutedUntil } : NEW_PREF
}

export async function writePref(userId: string, kind: PromptKind, p: PrefState): Promise<void> {
  const data = { level: p.level, ignoredStreak: p.ignoredStreak, lastSentAt: p.lastSentAt, mutedUntil: p.mutedUntil }
  await prisma.omnisPromptPref.upsert({ where: { userId_kind: { userId, kind } }, create: { userId, kind, ...data }, update: data })
}

/** 설정 화면 — 지금 보내는 종류별 켜짐 */
export async function promptPrefs(userId: string, kinds: readonly PromptKind[] = ACTIVE_PROMPT_KINDS): Promise<{ kind: PromptKind; on: boolean }[]> {
  const rows = await prisma.omnisPromptPref.findMany({ where: { userId, kind: { in: [...kinds] } } })
  const byKind = new Map(rows.map((r) => [r.kind, r]))
  return kinds.map((kind) => {
    const r = byKind.get(kind)
    return { kind, on: !r || !isTurnedOff({ level: r.level, ignoredStreak: r.ignoredStreak, lastSentAt: r.lastSentAt, mutedUntil: r.mutedUntil }) }
  })
}

/** 끄면 멈춤 고정(풀릴 시각 없음), 켜면 보통으로 */
export async function setPromptPref(userId: string, kind: PromptKind, on: boolean): Promise<void> {
  const cur = await readPref(userId, kind)
  await writePref(userId, kind, on ? { ...cur, level: 0, ignoredStreak: 0, mutedUntil: null } : { ...cur, level: 3, mutedUntil: null })
  // 끈 종류로 이미 쌓여 있던 것은 보내지 않는다
  if (!on) await prisma.omnisPrompt.updateMany({ where: { userId, kind, status: "queued" }, data: { status: "dropped" } })
}

// ─── 넣기 · 보내기 ─────────────────────────────────────

export interface EnqueueInput {
  userId: string
  kind: PromptKind
  dedupeKey: string
  refType: string
  refId: string
  payload: PromptPayload
  /** 0 급함(조용한 시간 · 하루 한도 안에서 바로) · 1 아침 묶음 앞 · 2 뒤 */
  priority?: number
  sendAfter?: Date
  expiresAt?: Date | null
}

/** 넣는다. 같은 dedupeKey 가 이미 있으면 null. 급한 것은 지금 보낼 수 있으면 바로 보낸다 */
export async function enqueuePrompt(input: EnqueueInput, now = new Date()): Promise<Row | null> {
  let row: Row
  try {
    row = await prisma.omnisPrompt.create({
      data: {
        userId: input.userId,
        kind: input.kind,
        dedupeKey: input.dedupeKey,
        refType: input.refType,
        refId: input.refId,
        payload: input.payload as unknown as Prisma.InputJsonValue,
        priority: input.priority ?? 1,
        sendAfter: input.sendAfter ?? now,
        expiresAt: input.expiresAt ?? null,
      },
    })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return null
    throw err
  }
  if (row.priority === 0) {
    const limits = await proactiveLimits()
    const sentToday = await prisma.omnisPrompt.count({
      where: { userId: input.userId, priority: 0, sentAt: { gte: seoulDayStart(now) } },
    })
    if (urgentAllowed(sentToday, now, limits)) await postProactive(input.userId, [row], now)
    else await prisma.omnisPrompt.update({ where: { id: row.id }, data: { sendAfter: nextMorning(now, limits), priority: 1 } })
  }
  return row
}

/**
 * 옴니스 방에 글 한 줄을 남기고 카드를 그 글에 매단 뒤 푸시 한 번. 방이 없으면 만든다.
 * 글은 틀 문장뿐이다(한 건이면 그 질문, 여럿이면 건수) — 옴니스가 지어낸 문장을 보내지 않는다.
 */
export async function postProactive(userId: string, prompts: Row[], now = new Date(), text?: string): Promise<{ roomId: string; messageId: string } | null> {
  if (prompts.length === 0) return null
  const roomId = await ensureOmnisInbox(userId)
  const systemId = await getSystemUserId()
  const questions = prompts.map((p) => toView(p).question)
  const content = text ?? batchText(questions)
  const batchId = randomUUID()
  const [message] = await prisma.$transaction([
    prisma.chatMessage.create({ data: { roomId, authorId: systemId, content, createdAt: now }, select: { id: true } }),
    prisma.chatRoom.update({ where: { id: roomId }, data: { lastMessageAt: now } }),
  ])
  await prisma.omnisPrompt.updateMany({
    where: { id: { in: prompts.map((p) => p.id) }, status: "queued" },
    data: { status: "sent", sentAt: now, messageId: message.id, batchId },
  })
  for (const kind of new Set(prompts.map((p) => p.kind as PromptKind))) {
    const cur = await readPref(userId, kind)
    await writePref(userId, kind, { ...cur, lastSentAt: now })
  }
  await dispatchAgentPushSafe({ roomId, userId, kind: "proactive", text: content })
  return { roomId, messageId: message.id }
}

// ─── 답하기 ───────────────────────────────────────────

export type AnswerResult =
  | { ok: true; prompt: PromptView; alreadyAnswered?: true; note?: string }
  | { ok: false; code: 400 | 404; error: string }

/**
 * 답 하나 — 화면 버튼 · 도구 answer_prompt 가 같이 부른다.
 * 상태가 보냄 · 미룸일 때만 updateMany 로 먼저 잡는다. 두 번 눌러도 뒷일(업무 완료 등)은 한 번만 일어난다.
 */
export async function answerPrompt(
  user: { id: string; name: string },
  promptId: string,
  answer: PromptAnswer,
  via: PromptVia,
  now = new Date(),
): Promise<AnswerResult> {
  const row = await prisma.omnisPrompt.findFirst({ where: { id: promptId, userId: user.id } })
  if (!row) return { ok: false, code: 404, error: "옴니스가 물은 것을 찾지 못했습니다" }
  const view = toView(row)
  if (!view.options.some((o) => o.key === answer)) return { ok: false, code: 400, error: `이 물음에 고를 수 없는 답입니다(${view.options.map((o) => o.key).join(" · ")})` }

  // 완료 확인이 아닌 종류의 「나중에」 — 닫지 않고 다음 평일 아침으로 미룬다
  const laterOnly = answer === "later" && row.kind !== "confirm_done"
  const claimed = await prisma.omnisPrompt.updateMany({
    where: { id: promptId, userId: user.id, status: { in: [...ANSWERABLE_STATUSES] } },
    data: laterOnly
      ? { status: "snoozed", snoozedUntil: nextMorning(now, await proactiveLimits()), remindCount: { increment: 1 } }
      : { status: "answered", answer, answeredAt: now, answeredVia: via },
  })
  if (claimed.count === 0) {
    const cur = await prisma.omnisPrompt.findUnique({ where: { id: promptId } })
    return { ok: true, alreadyAnswered: true, prompt: toView(cur ?? row) }
  }

  // 분류 확인 — 사람 정답 한 줄(「나중에」 도 남긴다). 업무 연결은 바꾸지 않는다
  if (row.kind === "classify_check") {
    const { saveClassifyAnswer } = await import("./ask")
    await saveClassifyAnswer(row, answer, via, now)
  }

  let note: string | undefined
  if (row.kind === "confirm_done" && row.refType === "notification") {
    // 기존 완료 확인 알림과 같은 길 — 벨 · MCP respond_notification 과 결과가 같다
    const { respondToAction } = await import("@/lib/notifications")
    const r = await respondToAction(user.id, user.name, row.refId, answer === "confirm_done" ? "confirm_done" : "defer")
    if ("error" in r) note = r.error
    else if (r.alreadyResolved) note = "알림은 이미 처리돼 있었습니다"
  }

  const kind = PromptKindSchema.catch("confirm_done").parse(row.kind)
  await writePref(user.id, kind, afterAnswered(await readPref(user.id, kind)))
  const fresh = await prisma.omnisPrompt.findUnique({ where: { id: promptId } })
  return { ok: true, prompt: toView(fresh ?? row), ...(note ? { note } : {}) }
}

// ─── 읽기 ─────────────────────────────────────────────

export type PromptFilter = "open" | "answered" | "all"

/** 나에게 온 것 — 보낸 것만(아직 안 보낸 것은 보이지 않는다) */
export async function listPrompts(userId: string, filter: PromptFilter = "open", limit = 20): Promise<PromptView[]> {
  const status = filter === "open" ? { in: [...ANSWERABLE_STATUSES] } : filter === "answered" ? "answered" : { not: "queued" }
  const rows = await prisma.omnisPrompt.findMany({
    where: { userId, status, sentAt: { not: null } },
    orderBy: { sentAt: "desc" },
    take: Math.min(Math.max(limit, 1), 100),
  })
  return rows.map(toView)
}

/** 방 화면 — 이 글들에 매단 카드 */
export async function promptsForMessages(userId: string, messageIds: string[]): Promise<PromptView[]> {
  if (messageIds.length === 0) return []
  const rows = await prisma.omnisPrompt.findMany({ where: { userId, messageId: { in: messageIds } }, orderBy: { createdAt: "asc" } })
  return rows.map(toView)
}

/** 도구 · 답 글 — 「질문 → 답」 한 줄 */
export function promptLine(p: PromptView): string {
  const answered = p.answer ? ` → ${p.options.find((o) => o.key === p.answer)?.label ?? PROMPT_ANSWER_LABEL[p.answer] ?? p.answer}` : ""
  const options = p.status === "sent" || p.status === "snoozed" ? ` [${p.options.map((o) => `${o.key}=${o.label}`).join(" · ")}]` : ""
  // 분류 확인은 어느 글인지가 물음이다 — 인용(글쓴이 · 조각)을 앞에
  const head = p.kind === "classify_check" && p.quote ? `${p.quote.author ?? ""} 「${p.quote.text.replace(/\s+/g, " ").slice(0, 80)}」 ` : ""
  return `- ${head}${p.question}${answered}${options} (prompt=${p.id}${p.sentAt ? ` · ${p.sentAt.slice(0, 10)}` : ""})`
}
