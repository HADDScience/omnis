// 「대화 확인」 덱 — 글 분류 기록(route, dry 포함)에서 업무 고르기가 묻기 · 새 업무로 끝난 조각을 사람에게 묻는다.
// 묶음(같은 사람이 같은 방에서 잇달아 쓴 글) + 사실 한 줄 + 섞은 후보 3~5개. AI 판단 · 순위는 내보내지 않는다.
// 답은 사람 정답(RouteLabel)에만 남긴다. 업무 연결은 바꾸지 않는다 — OMNIS_ROUTE 는 dry 그대로.
// 물을 사람: 질문 · 요청을 받은 사람 → 부른 사람 → 담당자 → 글쓴이 중 첫 사람. 대표님 · 그 방을 못 읽는 사람 · 받지 않는 사람은 건너뛴다.
// 규칙(순수): ./rules.ts
import { prisma } from "@/lib/db"
import { Prisma } from "@/generated/prisma"
import { roomAccess } from "@/lib/chat-rooms"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { CLASSIFY_RUN_ACTION } from "@/lib/objects/classify/source"
import {
  actOf,
  addressBook,
  addressees,
  bodyOf,
  type Person as RoutePerson,
  type PieceLog,
} from "@/lib/objects/classify/route-rules"
import {
  askerOrder,
  bundlePieces,
  isCeoTitle,
  mergeCandidates,
  pickCandidates,
  pickFact,
  pieceKey,
  seededShuffle,
  shortHash,
  type ReviewWhy,
} from "./rules"
import type { Candidate, Fact, ReviewMessage, StoredReviewCard } from "./types"

export const REVIEW_LOOKBACK_DAYS = 7
/** 이만큼 덱에 보였는데 답이 없으면 더 묻지 않는다 */
const SHOWN_LIMIT = 2
const DAY = 86_400_000

const MSG_SELECT = {
  id: true,
  roomId: true,
  authorId: true,
  content: true,
  createdAt: true,
  deletedAt: true,
  author: { select: { id: true, name: true } },
  externalSpeaker: { select: { name: true } },
  room: { select: { kind: true, name: true } },
  mentions: { where: { type: "USER" as const }, select: { userId: true } },
  files: { select: { id: true, name: true } },
} satisfies Prisma.ChatMessageSelect
type Msg = Prisma.ChatMessageGetPayload<{ select: typeof MSG_SELECT }>

export interface PieceInput {
  messageId: string
  from: "body" | "media"
  start: number | null
  end: number | null
  fileId?: string | null
  mediaIndex?: number
  /** 후보 업무 — 임베딩 순 + 덧붙인 것 */
  ranked: string[]
  /** AI 가 고른 업무(묻기일 때) — 후보에 꼭 넣고, 담당자를 물을 사람 차례에 쓴다. 카드에는 드러내지 않는다 */
  chosen: string | null
  source: "route" | "gold"
}

interface Ctx {
  users: Set<string>
  book: ReturnType<typeof addressBook>
  ceo: Set<string>
  access: Map<string, boolean>
}

async function loadCtx(userIds: string[]): Promise<Ctx> {
  const rows = await prisma.user.findMany({
    where: { id: { not: SYSTEM_USER_ID }, isActive: true },
    select: {
      id: true,
      name: true,
      position: true,
      staffProfile: { select: { position: true } },
    },
  })
  const people: RoutePerson[] = rows.map((u) => ({
    id: u.id,
    name: u.name,
    titles: [u.staffProfile?.position, ...(u.position ?? "").split(/[·,/]/)]
      .map((s) => (s ?? "").trim())
      .filter((s) => /^[가-힣]{2,4}$/.test(s)),
  }))
  return {
    users: new Set(userIds),
    book: addressBook(people),
    ceo: new Set(
      rows
        .filter((u) => isCeoTitle(u.position, u.staffProfile?.position))
        .map((u) => u.id)
    ),
    access: new Map(),
  }
}

async function canRead(
  ctx: Ctx,
  roomId: string,
  userId: string
): Promise<boolean> {
  const k = `${roomId}:${userId}`
  if (!ctx.access.has(k))
    ctx.access.set(k, (await roomAccess(roomId, userId)) === "ok")
  return ctx.access.get(k)!
}

const roomLabel = (m: { room: { kind: string; name: string | null } }) =>
  m.room.name || (m.room.kind === "COMPANY" ? "전사방" : "대화방")
const authorOf = (m: Msg) => ({
  id: m.author.id,
  name: m.externalSpeaker?.name ?? m.author.name,
})

function pieceText(m: Msg, p: PieceInput): string {
  if (p.from === "body")
    return bodyOf(m.content)
      .slice(p.start ?? 0, p.end ?? undefined)
      .trim()
  const files = p.fileId ? m.files.filter((f) => f.id === p.fileId) : m.files
  return files.length ? `📎 ${files.map((f) => f.name).join(", ")}` : "📎 첨부"
}

/** 후보 업무 한 줄 — 담당(없으면 지시) · 그 글 전 마지막 글 시각 · 끝났나 */
async function candidateRows(
  ids: string[],
  before: Date
): Promise<Map<string, Candidate>> {
  if (ids.length === 0) return new Map()
  const tasks = await prisma.task.findMany({
    where: { id: { in: ids }, archived: false },
    select: {
      id: true,
      name: true,
      status: true,
      assignees: { select: { user: { select: { name: true } } } },
      instructor: { select: { name: true } },
    },
  })
  const last = await prisma.chatMessage.groupBy({
    by: ["taskId"],
    where: { taskId: { in: ids }, deletedAt: null, createdAt: { lte: before } },
    _max: { createdAt: true },
  })
  const lastOf = new Map(last.map((l) => [l.taskId, l._max.createdAt]))
  return new Map(
    tasks.map((t) => [
      t.id,
      {
        taskId: t.id,
        title: t.name,
        assignees: t.assignees.length
          ? t.assignees.map((a) => a.user.name)
          : t.instructor
            ? [t.instructor.name]
            : [],
        lastAt: lastOf.get(t.id)?.toISOString() ?? null,
        done: t.status === "DONE",
      },
    ])
  )
}

export interface Planned {
  userId: string
  why: ReviewWhy
  key: string
  roomId: string
  authorId: string
  messageId: string
  at: Date
  msg: Msg
  piece: { start: number | null; end: number | null; text: string }
  /** 후보(순위 차례 — 밖으로 내보내지 않는다) */
  ranked: string[]
  source: "route" | "gold"
}

/** 조각 하나 → 물을 사람. 물을 수 없으면(사람 없음 · 후보 모자람 · 지운 글) null */
async function planPiece(
  ctx: Ctx,
  m: Msg,
  p: PieceInput,
  assigneesOf: (taskId: string) => string[],
  usable: (taskId: string) => boolean
): Promise<Planned | null> {
  if (m.deletedAt || m.authorId === SYSTEM_USER_ID) return null
  const text = pieceText(m, p)
  if (!text) return null
  const act = actOf(text)
  const called = addressees(
    {
      authorId: m.authorId,
      content: text,
      mentions: m.mentions.map((x) => x.userId!).filter(Boolean),
    },
    ctx.book
  )
  const order = askerOrder({
    authorId: m.authorId,
    act,
    asked: act === "질문" || act === "요청" ? called : [],
    mentioned: act === "질문" || act === "요청" ? [] : called,
    assignees: p.chosen ? assigneesOf(p.chosen) : [],
  })
  let asker: { userId: string; why: ReviewWhy } | null = null
  for (const o of order) {
    if (!ctx.users.has(o.userId) || ctx.ceo.has(o.userId)) continue
    if (!(await canRead(ctx, m.roomId, o.userId))) continue
    asker = o
    break
  }
  if (!asker) return null
  const ids = pickCandidates(p.ranked, p.chosen, usable)
  if (!ids) return null
  return {
    userId: asker.userId,
    why: asker.why,
    key: pieceKey(m.id, p),
    roomId: m.roomId,
    authorId: m.authorId,
    messageId: m.id,
    at: m.createdAt,
    msg: m,
    piece: {
      start: p.from === "body" ? p.start : null,
      end: p.from === "body" ? p.end : null,
      text,
    },
    ranked: ids,
    source: p.source,
  }
}

/** 사람이 이미 답한 조각(「나중에」 빼고) */
async function answeredKeys(keys: string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set()
  const labels = await prisma.routeLabel.findMany({
    where: { pieceKey: { in: keys }, choice: { not: "later" } },
    select: { pieceKey: true },
  })
  return new Set(labels.map((l) => l.pieceKey))
}

/** 최근 덱에 보인 횟수 — 사람별 조각 key */
async function shownCounts(
  userIds: string[],
  now: Date
): Promise<Map<string, number>> {
  const decks = await prisma.todayDeck.findMany({
    where: {
      userId: { in: userIds },
      createdAt: { gte: new Date(now.getTime() - REVIEW_LOOKBACK_DAYS * DAY) },
    },
    select: { userId: true, review: true },
  })
  const out = new Map<string, number>()
  for (const d of decks) {
    for (const c of (d.review ?? []) as unknown as StoredReviewCard[]) {
      for (const m of c.messages ?? [])
        for (const p of m.pieces ?? [])
          out.set(
            `${d.userId}|${p.key}`,
            (out.get(`${d.userId}|${p.key}`) ?? 0) + 1
          )
    }
  }
  return out
}

async function assigneeMap(taskIds: string[]): Promise<Map<string, string[]>> {
  if (taskIds.length === 0) return new Map()
  const rows = await prisma.task.findMany({
    where: { id: { in: taskIds } },
    select: { id: true, assignees: { select: { userId: true } } },
  })
  return new Map(rows.map((t) => [t.id, t.assignees.map((a) => a.userId)]))
}

/** 조각들 → 사람별 물을 조각. 이미 답한 조각 · 두 번 보였는데 답 없는 조각은 뺀다 */
export async function planPieces(
  inputs: PieceInput[],
  userIds: string[],
  now: Date
): Promise<Planned[]> {
  if (inputs.length === 0 || userIds.length === 0) return []
  const ctx = await loadCtx(userIds)
  const done = await answeredKeys(inputs.map((p) => pieceKey(p.messageId, p)))
  const todo = inputs.filter((p) => !done.has(pieceKey(p.messageId, p)))
  const msgs = new Map(
    (
      await prisma.chatMessage.findMany({
        where: { id: { in: [...new Set(todo.map((p) => p.messageId))] } },
        select: MSG_SELECT,
      })
    ).map((m) => [m.id, m])
  )
  const assignees = await assigneeMap([
    ...new Set(todo.map((p) => p.chosen).filter((x): x is string => !!x)),
  ])
  const live = new Set(
    (
      await prisma.task.findMany({
        where: {
          id: {
            in: [
              ...new Set(
                todo.flatMap((p) => [
                  ...p.ranked,
                  ...(p.chosen ? [p.chosen] : []),
                ])
              ),
            ],
          },
          archived: false,
        },
        select: { id: true },
      })
    ).map((t) => t.id)
  )
  const shown = await shownCounts(userIds, now)
  const out: Planned[] = []
  const seen = new Set<string>()
  for (const p of todo) {
    const m = msgs.get(p.messageId)
    const key = pieceKey(p.messageId, p)
    if (!m || seen.has(key)) continue
    seen.add(key)
    const plan = await planPiece(
      ctx,
      m,
      p,
      (id) => assignees.get(id) ?? [],
      (id) => live.has(id)
    )
    if (plan && (shown.get(`${plan.userId}|${plan.key}`) ?? 0) < SHOWN_LIMIT)
      out.push(plan)
  }
  return out
}

/** 최근 기록에서 업무 고르기가 묻기 · 새 업무로 끝난 조각(업무 · 업무+지식만) */
export async function routePieces(
  now: Date,
  days = REVIEW_LOOKBACK_DAYS
): Promise<PieceInput[]> {
  const runs = await prisma.activityLog.findMany({
    where: {
      action: CLASSIFY_RUN_ACTION,
      id: { startsWith: "route-" },
      createdAt: { gte: new Date(now.getTime() - days * DAY) },
    },
    select: { metadata: true },
    orderBy: { createdAt: "desc" },
  })
  const out: PieceInput[] = []
  for (const r of runs) {
    const meta = (r.metadata ?? {}) as {
      messageId?: string
      pieces?: PieceLog[]
    }
    if (!meta.messageId || !Array.isArray(meta.pieces)) continue
    let media = 0
    for (const pc of meta.pieces) {
      const mediaIndex = pc.from === "media" ? media++ : undefined
      if (pc.class !== "work" && pc.class !== "both") continue
      const t = pc.task
      if (!t || (t.action !== "ask" && t.action !== "propose_task")) continue
      out.push({
        messageId: meta.messageId,
        from: pc.from,
        start: pc.start,
        end: pc.end,
        mediaIndex,
        ranked: t.candidates.map((c) => c.taskId),
        chosen: t.action === "ask" ? t.taskId : null,
        source: "route",
      })
    }
  }
  return out
}

// ─── 묶음 → 카드 ──────────────────────────────────────

const seoulDayStart = (d: Date) =>
  new Date(
    Date.parse(
      `${new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10)}T00:00:00+09:00`
    )
  )

/** 사실 한 줄 — 받는 사람과 주고받은 사람이 묶음보다 먼저 그날 쓴 글(rules.ts pickFact) */
async function factFor(
  me: string,
  roomId: string,
  bundleIds: Set<string>,
  lastAt: Date
): Promise<Fact | null> {
  const start = seoulDayStart(lastAt)
  const day = await prisma.chatMessage.findMany({
    where: {
      roomId,
      deletedAt: null,
      kind: "NORMAL",
      authorId: { not: SYSTEM_USER_ID },
      createdAt: { gte: start, lt: new Date(start.getTime() + DAY) },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 400,
    select: {
      id: true,
      authorId: true,
      createdAt: true,
      content: true,
      author: { select: { id: true, name: true } },
      externalSpeaker: { select: { name: true } },
    },
  })
  const f = pickFact(
    day.map((m) => ({ ...m, at: m.createdAt })),
    me,
    bundleIds,
    lastAt
  )
  if (!f) return null
  return {
    messageId: f.id,
    author: { id: f.author.id, name: f.externalSpeaker?.name ?? f.author.name },
    at: f.createdAt.toISOString(),
    text: bodyOf(f.content).trim(),
  }
}

/** 한 묶음 → 카드. 후보는 조각 후보를 모아 5개, 카드 id 로 섞는다 */
async function cardOf(group: Planned[]): Promise<StoredReviewCard | null> {
  const first = group[0]
  const last = group[group.length - 1]
  const id = `rv_${shortHash(group.map((p) => p.key).join(","))}`
  const ids = mergeCandidates(group.map((p) => p.ranked))
  const rows = await candidateRows(ids, last.at)
  const candidates = seededShuffle(
    ids.filter((x) => rows.has(x)),
    id
  ).map((x) => rows.get(x)!)
  if (candidates.length < 3) return null
  const messages: ReviewMessage[] = []
  for (const p of group) {
    let m = messages.find((x) => x.messageId === p.messageId)
    if (!m) {
      m = {
        messageId: p.messageId,
        author: authorOf(p.msg),
        at: p.at.toISOString(),
        full: bodyOf(p.msg.content).trim(),
        pieces: [],
      }
      messages.push(m)
    }
    m.pieces.push({ key: p.key, ...p.piece })
  }
  return {
    id,
    roomId: first.roomId,
    roomName: roomLabel(first.msg),
    messages,
    fact: await factFor(
      first.userId,
      first.roomId,
      new Set(group.map((p) => p.messageId)),
      last.at
    ),
    candidates,
    why: first.why,
    sources: Object.fromEntries(group.map((p) => [p.key, p.source])),
  }
}

/** 사람마다 오늘 대화 확인 카드 — quota(3~5)만큼, 최근 묶음부터 */
export async function buildReviewDecks(
  quota: Map<string, number>,
  now: Date
): Promise<Map<string, StoredReviewCard[]>> {
  const users = [...quota.keys()]
  const out = new Map<string, StoredReviewCard[]>(users.map((u) => [u, []]))
  if (users.length === 0) return out
  const plans = await planPieces(await routePieces(now), users, now)
  for (const group of bundlePieces(plans)) {
    const list = out.get(group[0].userId)!
    if (list.length >= (quota.get(group[0].userId) ?? 0)) continue
    const card = await cardOf(group)
    if (card) list.push(card)
  }
  return out
}
