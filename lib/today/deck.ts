// 「오늘 할 일」 시트 — 스위치 · 아침 덱 만들기 · 읽기 · 답하기 · 처리 · 완료 · 대화 보기.
// 스위치: OMNIS_TODAY(off | on) · 받는 사람 today.users(처음엔 정우창만, 2026-12-16). 꺼져 있으면 DB 를 읽지 않는다.
// 계약: ~/work/omnis-reports/today-sheet/api.md
import { prisma } from "@/lib/db"
import { flag, people } from "@/lib/flags"
import { roomAccess } from "@/lib/chat-rooms"
import { ensureTaskRoom } from "@/lib/task-room"
import { canReadTaskId } from "@/lib/task-access-server"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { bodyOf } from "@/lib/objects/classify/route-rules"
import { postChatMessage, type RebuildJob } from "@/lib/chat-post"
import { sendPushToUser } from "@/lib/push"
import { buildBriefDeck } from "./brief"
import { buildReviewDecks } from "./review"
import { pushText, reviewQuota, seoulDate } from "./rules"
import type {
  ConversationPage,
  ReviewCard,
  StoredReviewCard,
  TodaySheet,
  TodayTask,
} from "./types"

export const TODAY_USERS_SETTING = "today.users"
export const ANSWER_MAX = 4000

export const todayOn = async () => (await flag("OMNIS_TODAY")) === "on"

export async function todayUsers(): Promise<string[]> {
  if (!(await todayOn())) return []
  return (await people(TODAY_USERS_SETTING)).ids
}

/** 이 사람이 받는가 — off 면 DB 를 읽지 않고 false */
export async function receivesToday(userId: string): Promise<boolean> {
  if (!(await todayOn())) return false
  return (await todayUsers()).includes(userId)
}

// ─── 아침 덱 ──────────────────────────────────────────

export interface TodayRunResult {
  skipped?: "off" | "no_users"
  built: { userId: string; brief: number; review: number; pushed: boolean }[]
  errors: string[]
}

/** 어제(가장 최근) 덱 — 대화 확인을 몇 장 보였고 몇 장 답했나 */
async function lastReview(
  userId: string,
  date: string
): Promise<{ quota: number; shown: number; answered: number } | null> {
  const prev = await prisma.todayDeck.findFirst({
    where: { userId, date: { lt: date } },
    orderBy: { date: "desc" },
    select: { quota: true, review: true, createdAt: true },
  })
  if (!prev) return null
  const cards = (prev.review ?? []) as unknown as StoredReviewCard[]
  const keys = cards.flatMap((c) =>
    c.messages.flatMap((m) => m.pieces.map((p) => p.key))
  )
  const answered = keys.length
    ? await prisma.routeLabel.count({
        where: {
          userId,
          pieceKey: { in: keys },
          choice: { not: "later" },
          createdAt: { gte: prev.createdAt },
        },
      })
    : 0
  return { quota: prev.quota, shown: cards.length, answered }
}

/**
 * 받는 사람마다 오늘 두 덱을 만들어 저장하고 푸시한다. 같은 날 다시 부르면 덱을 다시 만들되 푸시는 한 번만.
 * push=false 면 푸시를 건너뛴다(로컬 점검).
 */
export async function runToday(
  now = new Date(),
  opts: { push?: boolean; users?: string[] } = {}
): Promise<TodayRunResult> {
  const out: TodayRunResult = { built: [], errors: [] }
  if (!(await todayOn())) return { ...out, skipped: "off" }
  const users = opts.users ?? (await todayUsers())
  if (users.length === 0) return { ...out, skipped: "no_users" }
  const date = seoulDate(now)
  const quota = new Map<string, number>()
  for (const u of users) quota.set(u, reviewQuota(await lastReview(u, date)))
  let reviews = new Map<string, StoredReviewCard[]>()
  try {
    reviews = await buildReviewDecks(quota, now)
  } catch (e) {
    console.error("[today] 대화 확인 덱 실패", e)
    out.errors.push("review")
  }
  for (const userId of users) {
    try {
      const brief = await buildBriefDeck(userId, now)
      const review = reviews.get(userId) ?? []
      const deck = await prisma.todayDeck.upsert({
        where: { userId_date: { userId, date } },
        create: {
          userId,
          date,
          brief: brief as object[],
          review: review as object[],
          quota: quota.get(userId)!,
        },
        update: {
          brief: brief as object[],
          review: review as object[],
          quota: quota.get(userId)!,
          briefDone: null,
          reviewDone: null,
        },
      })
      let pushed = false
      const body = pushText(brief.length, review.length)
      if (opts.push !== false && body && !deck.pushedAt) {
        await sendPushToUser(userId, {
          title: "옴니스",
          body,
          url: "/chat?today=1",
          tag: "today-sheet",
        })
        await prisma.todayDeck.update({
          where: { id: deck.id },
          data: { pushedAt: now },
        })
        pushed = true
      }
      out.built.push({
        userId,
        brief: brief.length,
        review: review.length,
        pushed,
      })
    } catch (e) {
      console.error(`[today] ${userId} 덱 실패`, e)
      out.errors.push(`deck:${userId}`)
    }
  }
  return out
}

// ─── 읽기 ─────────────────────────────────────────────

async function todayDeck(userId: string, now: Date) {
  return prisma.todayDeck.findUnique({
    where: { userId_date: { userId, date: seoulDate(now) } },
  })
}

function publicCard(c: StoredReviewCard): ReviewCard {
  const { id, roomId, roomName, messages, fact, candidates, why } = c
  return { id, roomId, roomName, messages, fact, candidates, why }
}

/** 오늘 시트 — 만든 때의 덱에서 이미 닫힌 것(답함 · 처리 · 나중에 · 그 뒤 내가 그 업무에 쓴 글)을 뺀다 */
export async function readSheet(
  userId: string,
  now = new Date()
): Promise<TodaySheet> {
  const date = seoulDate(now)
  const deck = await todayDeck(userId, now)
  if (!deck)
    return {
      date,
      brief: [],
      review: [],
      done: { brief: false, review: false },
    }
  const marks = await prisma.todayMark.findMany({
    where: {
      userId,
      OR: [{ date }, { action: { in: ["answered", "resolved", "dismiss"] } }],
    },
    select: { ref: true, action: true, date: true },
  })
  const closed = new Set(
    marks.filter((m) => m.action !== "later").map((m) => m.ref)
  )
  const later = new Set(
    marks
      .filter((m) => m.action === "later" && m.date === date)
      .map((m) => m.ref)
  )
  const tasks = (deck.brief ?? []) as unknown as TodayTask[]
  // 덱을 만든 뒤 내가 그 업무에 글을 썼으면 답할 것 · 정할 것은 닫힌다
  const mine = tasks.length
    ? await prisma.chatMessage.groupBy({
        by: ["taskId"],
        where: {
          authorId: userId,
          deletedAt: null,
          taskId: { in: tasks.map((t) => t.taskId) },
          createdAt: { gt: deck.createdAt },
        },
        _max: { createdAt: true },
      })
    : []
  const wrote = new Set(mine.map((m) => m.taskId))
  const brief = tasks
    .filter((t) => !later.has(t.id))
    .map((t) => ({
      ...t,
      items: t.items.filter(
        (i) =>
          !closed.has(i.id) &&
          !((i.kind === "answer" || i.kind === "decide") && wrote.has(t.taskId))
      ),
    }))
    .filter((t) => t.items.length > 0)
  const cards = (deck.review ?? []) as unknown as StoredReviewCard[]
  const keys = cards.flatMap((c) =>
    c.messages.flatMap((m) => m.pieces.map((p) => p.key))
  )
  const labeled = keys.length
    ? new Set(
        (
          await prisma.routeLabel.findMany({
            where: {
              userId,
              pieceKey: { in: keys },
              createdAt: { gte: deck.createdAt },
            },
            select: { pieceKey: true },
          })
        ).map((l) => l.pieceKey)
      )
    : new Set<string>()
  const review = cards
    .filter(
      (c) => !c.messages.every((m) => m.pieces.every((p) => labeled.has(p.key)))
    )
    .map(publicCard)
  return {
    date,
    brief,
    review,
    done: { brief: !!deck.briefDone, review: !!deck.reviewDone },
  }
}

// ─── 답하기 ───────────────────────────────────────────

export type Fail = { ok: false; code: 400 | 404 | 409; error: string }

function findItem(tasks: TodayTask[], itemId: string) {
  for (const t of tasks)
    for (const i of t.items) if (i.id === itemId) return { task: t, item: i }
  return null
}

/** 카드 안에서 답하기 — 그 업무 스레드에 내 글로(원문에 답글). 담당자 알림 · AI 재구성은 postChatMessage 길이 같이 한다 */
export async function answerItem(
  user: { id: string; name: string },
  itemId: string,
  text: string,
  now = new Date()
): Promise<
  | { ok: true; messageId: string; taskId: string; rebuild: RebuildJob | null }
  | Fail
> {
  const content = text.trim()
  if (!content) return { ok: false, code: 400, error: "빈 글입니다" }
  if (content.length > ANSWER_MAX)
    return {
      ok: false,
      code: 400,
      error: `${ANSWER_MAX}자 이내로 입력해 주세요`,
    }
  const deck = await todayDeck(user.id, now)
  const found = deck
    ? findItem((deck.brief ?? []) as unknown as TodayTask[], itemId)
    : null
  if (!found) return { ok: false, code: 404, error: "항목을 찾지 못했습니다" }
  if (
    await prisma.todayMark.findFirst({
      where: {
        userId: user.id,
        ref: itemId,
        action: { in: ["answered", "resolved", "dismiss"] },
      },
      select: { id: true },
    })
  ) {
    return { ok: false, code: 409, error: "이미 닫은 항목입니다" }
  }
  const src = await prisma.chatMessage.findUnique({
    where: { id: found.item.messageId },
    select: { roomId: true, threadOnly: true, room: { select: { kind: true } } },
  })
  // 원문이 전사방 대화(업무방 글이 아님)면 그 대화 옆에 답글. 아니면 업무방(TASK, id = 업무 id)에 쓴다 —
  // 원문이 업무 스레드(전사방 옛 글 · 업무방 새 글)에 있으면 답글로 잇는다(lib/task-room.ts, 2026-12-28)
  const taskId = found.task.taskId
  const companyReply = src?.room.kind === "COMPANY" && !src.threadOnly
  const threadReply = !companyReply && (src?.room.kind === "TASK" || (src?.room.kind === "COMPANY" && src.threadOnly))
  const roomId = companyReply ? src!.roomId : taskId
  const replyToId = companyReply || threadReply ? found.item.messageId : null
  if ((await roomAccess(companyReply ? roomId : "default-room", user.id, { taskId })) !== "ok" || !(await canReadTaskId(taskId, user.id)))
    return { ok: false, code: 404, error: "업무 스레드를 찾지 못했습니다" }
  if (!companyReply) await ensureTaskRoom(taskId)
  const posted = await postChatMessage(
    // 업무방 글은 전사방 화면에서 뺀다. 전사방 대화에 단 답글이면 그 대화 옆에 남아야 하므로 전사방 글로 둔다
    { user, roomId, content, taskId, replyToId, threadOnly: !companyReply },
    { deferRebuild: true }
  )
  if (!posted.message)
    return { ok: false, code: 404, error: "글을 올리지 못했습니다" }
  await prisma.todayMark.create({
    data: {
      userId: user.id,
      date: seoulDate(now),
      ref: itemId,
      action: "answered",
      messageId: posted.message.id,
    },
  })
  return {
    ok: true,
    messageId: posted.message.id,
    taskId: found.task.taskId,
    rebuild: posted.rebuild,
  }
}

/** 「답 받았어요」 · 「했어요」(resolved) · 「해당 없음」(dismiss) — 글 없이 닫는다 */
export async function markItem(
  userId: string,
  itemId: string,
  action: "resolved" | "dismiss",
  now = new Date()
): Promise<{ ok: true } | Fail> {
  const deck = await todayDeck(userId, now)
  if (!deck || !findItem((deck.brief ?? []) as unknown as TodayTask[], itemId))
    return { ok: false, code: 404, error: "항목을 찾지 못했습니다" }
  await prisma.todayMark.create({
    data: { userId, date: seoulDate(now), ref: itemId, action },
  })
  return { ok: true }
}

// ─── 대화 확인 ────────────────────────────────────────

export type Pick = { taskId: string } | { newTask: string } | "none" | "unsure"

function storedCard(
  deck: { review: unknown } | null,
  cardId: string
): StoredReviewCard | null {
  return (
    ((deck?.review ?? []) as StoredReviewCard[]).find((c) => c.id === cardId) ??
    null
  )
}

/** 고르기 — 사람 정답(RouteLabel)에만 남긴다. 업무 연결은 바꾸지 않는다 */
export async function answerReview(
  userId: string,
  cardId: string,
  pick: Pick,
  pieceKeys: string[] | undefined,
  now = new Date()
): Promise<{ ok: true; remaining: string[] } | Fail> {
  const deck = await todayDeck(userId, now)
  const card = storedCard(deck, cardId)
  if (!deck || !card)
    return { ok: false, code: 404, error: "카드를 찾지 못했습니다" }
  const all = card.messages.flatMap((m) =>
    m.pieces.map((p) => ({ key: p.key, messageId: m.messageId }))
  )
  const keys = pieceKeys?.length
    ? all.filter((p) => pieceKeys.includes(p.key))
    : all
  if (
    keys.length === 0 ||
    (pieceKeys && keys.length !== new Set(pieceKeys).size)
  )
    return { ok: false, code: 400, error: "카드에 없는 조각입니다" }
  let choice: "task" | "new" | "not_work" | "unknown"
  let taskId: string | null = null
  let newName: string | null = null
  if (pick === "none") choice = "not_work"
  else if (pick === "unsure") choice = "unknown"
  else if ("taskId" in pick) {
    if (!card.candidates.some((c) => c.taskId === pick.taskId))
      return { ok: false, code: 400, error: "후보에 없는 업무입니다" }
    choice = "task"
    taskId = pick.taskId
  } else {
    choice = "new"
    newName = pick.newTask.trim().slice(0, 200) || null
  }
  const shown = card.candidates.map((c) => c.taskId)
  await prisma.routeLabel.createMany({
    data: keys.map((k) => ({
      pieceKey: k.key,
      messageId: k.messageId,
      userId,
      source: card.sources[k.key] ?? "route",
      choice,
      taskId,
      newName,
      shown,
      via: "sheet",
      createdAt: now,
    })),
  })
  const done = new Set(
    (
      await prisma.routeLabel.findMany({
        where: {
          userId,
          pieceKey: { in: all.map((p) => p.key) },
          createdAt: { gte: deck.createdAt },
        },
        select: { pieceKey: true },
      })
    ).map((l) => l.pieceKey)
  )
  return {
    ok: true,
    remaining: all.map((p) => p.key).filter((k) => !done.has(k)),
  }
}

/** 나중에 — 오늘 덱에서 뺀다. 대화 확인은 정답 표에 later 로 남겨 다음 날 다시 들어갈 수 있다 */
export async function later(
  userId: string,
  cardId: string,
  now = new Date()
): Promise<{ ok: true } | Fail> {
  const deck = await todayDeck(userId, now)
  if (!deck) return { ok: false, code: 404, error: "카드를 찾지 못했습니다" }
  const card = storedCard(deck, cardId)
  const task = ((deck.brief ?? []) as unknown as TodayTask[]).find(
    (t) => t.id === cardId
  )
  if (!card && !task)
    return { ok: false, code: 404, error: "카드를 찾지 못했습니다" }
  if (card) {
    const shown = card.candidates.map((c) => c.taskId)
    await prisma.routeLabel.createMany({
      data: card.messages.flatMap((m) =>
        m.pieces.map((p) => ({
          pieceKey: p.key,
          messageId: m.messageId,
          userId,
          source: card.sources[p.key] ?? "route",
          choice: "later",
          shown,
          via: "sheet",
          createdAt: now,
        }))
      ),
    })
  }
  await prisma.todayMark.create({
    data: { userId, date: seoulDate(now), ref: cardId, action: "later" },
  })
  return { ok: true }
}

/** 덱 끝에 닿음 — 그날 완료. 여러 번 불러도 같다 */
export async function markDone(
  userId: string,
  deck: "brief" | "review",
  now = new Date()
): Promise<{ brief: boolean; review: boolean }> {
  const row = await todayDeck(userId, now)
  if (!row) return { brief: false, review: false }
  const data =
    deck === "brief"
      ? { briefDone: row.briefDone ?? now }
      : { reviewDone: row.reviewDone ?? now }
  const r = await prisma.todayDeck.update({ where: { id: row.id }, data })
  return { brief: !!r.briefDone, review: !!r.reviewDone }
}

// ─── 대화 보기 ────────────────────────────────────────

export const PAGE_MAX = 50
export const PAGE_DEFAULT = 30

const PAGE_SELECT = {
  id: true,
  content: true,
  createdAt: true,
  replyToId: true,
  replyTo: {
    select: {
      id: true,
      roomId: true,
      content: true,
      deletedAt: true,
      author: { select: { id: true, name: true } },
      externalSpeaker: { select: { name: true } },
    },
  },
  author: { select: { id: true, name: true } },
  externalSpeaker: { select: { name: true } },
  files: { select: { id: true, name: true, mimeType: true } },
} as const

/**
 * 한 방의 글을 페이지로 — around(그 글을 가운데로) · before(커서 이전) · after(커서 이후) 중 하나.
 * 그 방을 읽을 수 있는 사람만. 아니면 null(→ 404)
 */
export async function conversationPage(
  userId: string,
  q: {
    roomId: string
    around?: string | null
    before?: string | null
    after?: string | null
    limit?: number
  }
): Promise<ConversationPage | null> {
  if ((await roomAccess(q.roomId, userId)) !== "ok") return null
  const room = await prisma.chatRoom.findUnique({
    where: { id: q.roomId },
    select: { id: true, name: true, kind: true },
  })
  if (!room) return null
  const limit = Math.min(
    PAGE_MAX,
    Math.max(1, Math.floor(q.limit ?? PAGE_DEFAULT))
  )
  const where = {
    roomId: q.roomId,
    deletedAt: null,
    kind: "NORMAL" as const,
    authorId: { not: SYSTEM_USER_ID },
  }
  const anchorId = q.around ?? q.before ?? q.after
  if (!anchorId) return null
  const anchor = await prisma.chatMessage.findFirst({
    where: { id: anchorId, roomId: q.roomId },
    select: { id: true, createdAt: true },
  })
  if (!anchor) return null
  const olderWhere = (incl: boolean) => ({
    ...where,
    OR: [
      { createdAt: { lt: anchor.createdAt } },
      {
        createdAt: anchor.createdAt,
        id: incl ? { lte: anchor.id } : { lt: anchor.id },
      },
    ],
  })
  const newerWhere = {
    ...where,
    OR: [
      { createdAt: { gt: anchor.createdAt } },
      { createdAt: anchor.createdAt, id: { gt: anchor.id } },
    ],
  }
  const older = (take: number, incl: boolean) =>
    prisma.chatMessage.findMany({
      where: olderWhere(incl),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: take + 1,
      select: PAGE_SELECT,
    })
  const newer = (take: number) =>
    prisma.chatMessage.findMany({
      where: newerWhere,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: take + 1,
      select: PAGE_SELECT,
    })
  let up: Awaited<ReturnType<typeof older>> = []
  let down: Awaited<ReturnType<typeof newer>> = []
  let moreUp = false
  let moreDown = false
  if (q.around) {
    const half = Math.max(1, Math.floor(limit / 2))
    const [a, b] = await Promise.all([
      older(half + 1, true),
      newer(limit - half - 1),
    ])
    moreUp = a.length > half + 1
    up = a.slice(0, half + 1)
    moreDown = b.length > limit - half - 1
    down = b.slice(0, limit - half - 1)
  } else if (q.before) {
    const a = await older(limit, false)
    moreUp = a.length > limit
    up = a.slice(0, limit)
    moreDown = true
  } else {
    const b = await newer(limit)
    moreDown = b.length > limit
    down = b.slice(0, limit)
    moreUp = true
  }
  const rows = [...up.reverse(), ...down]
  return {
    room: {
      id: room.id,
      name: room.name || (room.kind === "COMPANY" ? "전사방" : "대화방"),
    },
    messages: rows.map((m) => ({
      id: m.id,
      author: {
        id: m.author.id,
        name: m.externalSpeaker?.name ?? m.author.name,
      },
      at: m.createdAt.toISOString(),
      text: bodyOf(m.content).trim(),
      files: m.files.map((f) => ({
        id: f.id,
        name: f.name,
        mime: f.mimeType ?? null,
      })),
      replyTo: m.replyToId,
      // 답장 대상이 이 페이지 밖이어도 인용을 그리게 — 같은 방 · 지우지 않은 글만(다른 방 글은 새지 않게)
      replyPreview:
        m.replyTo && m.replyTo.roomId === q.roomId && !m.replyTo.deletedAt
          ? {
              id: m.replyTo.id,
              author: {
                id: m.replyTo.author.id,
                name: m.replyTo.externalSpeaker?.name ?? m.replyTo.author.name,
              },
              text: bodyOf(m.replyTo.content).trim().slice(0, 120),
            }
          : null,
    })),
    before: moreUp && rows.length ? rows[0].id : null,
    after: moreDown && rows.length ? rows[rows.length - 1].id : null,
  }
}
