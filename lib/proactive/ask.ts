// 분류 확인 — 「어느 일 얘기인가요?」 를 옴니스 DM 으로 묻고, 사람 정답(RouteLabel)만 쌓는다. 업무 연결은 바꾸지 않는다.
// 스위치: OMNIS_ASK(off | on) · 받는 사람 ask.users(처음엔 정우창만, 2026-12-16). OMNIS_ROUTE 와 따로 논다.
// 고를 것: ① 글 분류 기록(route, dry 포함)에서 업무 고르기가 묻기 · 새 업무로 끝난 조각(최근 7일) ② 정답 세트에서 넣은 조각(scripts/ask-seed.mts)
// 물을 사람: 질문 · 요청을 받은 사람 → 부른 사람 → 담당자 → 글쓴이 중 첫 사람. 대표님 · 그 방을 못 읽는 사람 · 받지 않는 사람은 건너뛴다.
// 규칙(순수): ./ask-rules.ts
import { prisma } from "@/lib/db"
import { Prisma } from "@/generated/prisma"
import { flag, people } from "@/lib/flags"
import { roomAccess } from "@/lib/chat-rooms"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { CLASSIFY_RUN_ACTION } from "@/lib/objects/classify/source"
import { actOf, addressBook, addressees, bodyOf, type Person, type PieceLog } from "@/lib/objects/classify/route-rules"
import {
  CLASSIFY_WHY_LABEL,
  type ClassifyCandidate,
  type ClassifyPiece,
  type ClassifyWhy,
  type PromptKind,
  type PromptPayload,
  type PromptVia,
} from "@/lib/schemas/omnis-prompt"
import { askPerDay, askerOrder, choiceOf, CLASSIFY_QUESTION, classifyKey, isCeoTitle, pickCandidates, pieceKey, seededShuffle } from "./ask-rules"
import { isTurnedOff, levelAllows } from "./rules"
import { proactiveOn, receivesProactive } from "./config"
import { enqueuePrompt, readPref } from "./store"

export const ASK_USERS_SETTING = "ask.users"
export const ASK_LOOKBACK_DAYS = 7
/** 보내고 이만큼 지나면 거둔다 — 오래된 글은 묻지 않는다 */
const ASK_EXPIRE_DAYS = 7
const DAY = 86_400_000

export const askOn = async () => (await flag("OMNIS_ASK")) === "on"

export async function askUsers(): Promise<string[]> {
  if (!(await askOn())) return []
  return (await people(ASK_USERS_SETTING)).ids
}

export async function receivesAsk(userId: string): Promise<boolean> {
  if (!(await askOn())) return false
  return (await askUsers()).includes(userId)
}

/** 이 사람이 받는 종류 — 완료 확인(proactive.users) · 분류 확인(ask.users). 둘 다 꺼져 있으면 DB 를 읽지 않는다 */
export async function myPromptKinds(userId: string): Promise<PromptKind[]> {
  const out: PromptKind[] = []
  if (await receivesProactive(userId)) out.push("confirm_done")
  if (await receivesAsk(userId)) out.push("classify_check")
  return out
}

/** 옴니스 방 카드 · 답 API · 도구가 쓰는 문 — 먼저 묻기나 분류 확인 중 하나라도 켜져 있으면 연다 */
export async function promptsOn(): Promise<boolean> {
  return (await proactiveOn()) || (await askOn())
}

// ─── 조각 하나 → 카드 ──────────────────────────────────

const MSG_SELECT = {
  id: true,
  roomId: true,
  authorId: true,
  content: true,
  createdAt: true,
  deletedAt: true,
  author: { select: { name: true } },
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
  /** 후보 업무 — 기록이면 임베딩 순 + 덧붙인 것, 정답 세트면 그 세트의 후보 */
  ranked: string[]
  /** AI 가 고른 업무(묻기일 때) — 후보에 꼭 넣고, 담당자를 물을 사람 차례에 쓴다. 카드에는 드러내지 않는다 */
  chosen: string | null
  source: "route" | "gold"
}

interface Ctx {
  users: Set<string>
  people: Person[]
  book: ReturnType<typeof addressBook>
  ceo: Set<string>
  access: Map<string, boolean>
}

async function loadCtx(userIds: string[]): Promise<Ctx> {
  const rows = await prisma.user.findMany({
    where: { id: { not: SYSTEM_USER_ID }, isActive: true },
    select: { id: true, name: true, position: true, staffProfile: { select: { position: true } } },
  })
  const people: Person[] = rows.map((u) => ({
    id: u.id,
    name: u.name,
    titles: [u.staffProfile?.position, ...(u.position ?? "").split(/[·,/]/)].map((s) => (s ?? "").trim()).filter((s) => /^[가-힣]{2,4}$/.test(s)),
  }))
  return {
    users: new Set(userIds),
    people,
    book: addressBook(people),
    ceo: new Set(rows.filter((u) => isCeoTitle(u.position, u.staffProfile?.position)).map((u) => u.id)),
    access: new Map(),
  }
}

async function canRead(ctx: Ctx, roomId: string, userId: string): Promise<boolean> {
  const k = `${roomId}:${userId}`
  if (!ctx.access.has(k)) ctx.access.set(k, (await roomAccess(roomId, userId)) === "ok")
  return ctx.access.get(k)!
}

const roomLabel = (m: Msg) => (m.room.kind === "COMPANY" ? "전사방" : m.room.name)

function pieceText(m: Msg, p: PieceInput): string {
  if (p.from === "body") return bodyOf(m.content).slice(p.start ?? 0, p.end ?? undefined).trim()
  const files = p.fileId ? m.files.filter((f) => f.id === p.fileId) : m.files
  return files.length ? `📎 ${files.map((f) => f.name).join(", ")}` : "📎 첨부"
}

/** 후보 업무 한 줄 — 담당(없으면 지시) · 마지막 글 시각 · 끝났나 */
async function candidateRows(ids: string[], before: Date): Promise<Map<string, Omit<ClassifyCandidate, "key">>> {
  const tasks = await prisma.task.findMany({
    where: { id: { in: ids }, archived: false },
    select: { id: true, name: true, status: true, assignees: { select: { user: { select: { name: true } } } }, instructor: { select: { name: true } } },
  })
  const last = await prisma.chatMessage.groupBy({ by: ["taskId"], where: { taskId: { in: ids }, deletedAt: null, createdAt: { lte: before } }, _max: { createdAt: true } })
  const lastOf = new Map(last.map((l) => [l.taskId, l._max.createdAt]))
  return new Map(
    tasks.map((t) => [
      t.id,
      {
        taskId: t.id,
        name: t.name,
        who: t.assignees.length ? t.assignees.map((a) => a.user.name) : t.instructor ? [t.instructor.name] : [],
        lastAt: lastOf.get(t.id)?.toISOString() ?? null,
        done: t.status === "DONE",
      },
    ]),
  )
}

export interface Planned {
  userId: string
  why: ClassifyWhy
  key: string
  messageAt: Date
  payload: PromptPayload
}

/** 조각 하나를 물을 사람 · 카드로. 물을 수 없으면(사람 없음 · 후보 모자람 · 지운 글) null */
async function planPiece(ctx: Ctx, m: Msg, p: PieceInput, assigneesOf: (taskId: string) => string[]): Promise<Planned | null> {
  if (m.deletedAt || m.authorId === SYSTEM_USER_ID) return null
  const text = pieceText(m, p)
  if (!text) return null
  const key = pieceKey(m.id, p)
  const act = actOf(text)
  const called = addressees({ authorId: m.authorId, content: text, mentions: m.mentions.map((x) => x.userId!).filter(Boolean) }, ctx.book)
  const order = askerOrder({
    authorId: m.authorId,
    act,
    asked: act === "질문" || act === "요청" ? called : [],
    mentioned: act === "질문" || act === "요청" ? [] : called,
    assignees: p.chosen ? assigneesOf(p.chosen) : [],
  })
  let asker: { userId: string; why: ClassifyWhy } | null = null
  for (const o of order) {
    if (!ctx.users.has(o.userId) || ctx.ceo.has(o.userId)) continue
    if (!(await canRead(ctx, m.roomId, o.userId))) continue
    asker = o
    break
  }
  if (!asker) return null
  const rows = await candidateRows([...new Set([...(p.chosen ? [p.chosen] : []), ...p.ranked])], m.createdAt)
  const ids = pickCandidates(p.ranked, p.chosen, (id) => rows.has(id))
  if (!ids) return null
  const keys = ["c1", "c2", "c3", "c4", "c5"] as const
  const candidates: ClassifyCandidate[] = seededShuffle(ids, key).map((id, i) => ({ key: keys[i], ...rows.get(id)! }))
  const piece: ClassifyPiece = { key, messageId: m.id, roomId: m.roomId, roomName: roomLabel(m), from: p.from, start: p.start, end: p.end, why: asker.why, source: p.source }
  return {
    userId: asker.userId,
    why: asker.why,
    key,
    messageAt: m.createdAt,
    payload: {
      question: CLASSIFY_QUESTION,
      quote: { text, messageId: m.id, author: m.externalSpeaker?.name ?? m.author.name, at: m.createdAt.toISOString() },
      options: [
        ...candidates.map((c) => ({ key: c.key, label: c.name })),
        { key: "new_task" as const, label: "새 일이에요" },
        { key: "not_work" as const, label: "업무 아님" },
        { key: "unknown" as const, label: "잘 모르겠어요" },
        { key: "later" as const, label: "나중에" },
      ],
      piece,
      candidates,
    },
  }
}

/** 이미 물었거나(거둔 것 · 버린 것 빼고) 사람이 답한 조각 */
async function askedKeys(keys: string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set()
  const [prompts, labels] = await Promise.all([
    prisma.omnisPrompt.findMany({ where: { refType: "piece", refId: { in: keys }, status: { notIn: ["expired", "dropped"] } }, select: { refId: true } }),
    prisma.routeLabel.findMany({ where: { pieceKey: { in: keys }, choice: { not: "later" } }, select: { pieceKey: true } }),
  ])
  return new Set([...prompts.map((p) => p.refId), ...labels.map((l) => l.pieceKey)])
}

async function assigneeMap(taskIds: string[]): Promise<Map<string, string[]>> {
  if (taskIds.length === 0) return new Map()
  const rows = await prisma.task.findMany({ where: { id: { in: taskIds } }, select: { id: true, assignees: { select: { userId: true } } } })
  return new Map(rows.map((t) => [t.id, t.assignees.map((a) => a.userId)]))
}

/** 조각들 → 사람별 카드 계획. 이미 물은 조각은 뺀다 */
export async function planPieces(inputs: PieceInput[], userIds: string[]): Promise<Planned[]> {
  if (inputs.length === 0 || userIds.length === 0) return []
  const ctx = await loadCtx(userIds)
  const done = await askedKeys(inputs.map((p) => pieceKey(p.messageId, p)))
  const todo = inputs.filter((p) => !done.has(pieceKey(p.messageId, p)))
  const msgs = new Map((await prisma.chatMessage.findMany({ where: { id: { in: [...new Set(todo.map((p) => p.messageId))] } }, select: MSG_SELECT })).map((m) => [m.id, m]))
  const assignees = await assigneeMap([...new Set(todo.map((p) => p.chosen).filter((x): x is string => !!x))])
  const out: Planned[] = []
  const seen = new Set<string>()
  for (const p of todo) {
    const m = msgs.get(p.messageId)
    const key = pieceKey(p.messageId, p)
    if (!m || seen.has(key)) continue
    seen.add(key)
    const plan = await planPiece(ctx, m, p, (id) => assignees.get(id) ?? [])
    if (plan) out.push(plan)
  }
  return out
}

// ─── 글 분류 기록 → 조각 ──────────────────────────────

/** 최근 기록에서 업무 고르기가 묻기 · 새 업무로 끝난 조각(업무 · 업무+지식만) */
export async function routePieces(now: Date, days = ASK_LOOKBACK_DAYS): Promise<PieceInput[]> {
  const runs = await prisma.activityLog.findMany({
    where: { action: CLASSIFY_RUN_ACTION, id: { startsWith: "route-" }, createdAt: { gte: new Date(now.getTime() - days * DAY) } },
    select: { metadata: true },
    orderBy: { createdAt: "desc" },
  })
  const out: PieceInput[] = []
  for (const r of runs) {
    const meta = (r.metadata ?? {}) as { messageId?: string; pieces?: PieceLog[] }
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

/**
 * 아침 묶음 앞 — 사람마다 오늘 물을 만큼(하루 3~5건, 무시하면 줄임)만 넣는다. 최근 글부터.
 * 끈 사람 · 오늘 쉬는 단계인 사람은 넣지 않는다. 이미 넣어 둔(정답 세트 등) 것이 있으면 그만큼 덜 넣는다.
 */
export async function queueClassify(userIds: string[], now: Date): Promise<number> {
  if (userIds.length === 0) return 0
  const room = new Map<string, number>()
  for (const userId of userIds) {
    const pref = await readPref(userId, "classify_check")
    if (isTurnedOff(pref) || !levelAllows(pref, now)) continue
    const waiting = await prisma.omnisPrompt.count({ where: { userId, kind: "classify_check", status: "queued" } })
    room.set(userId, Math.max(0, askPerDay(pref) - waiting))
  }
  const open = [...room.entries()].filter(([, n]) => n > 0).map(([u]) => u)
  if (open.length === 0) return 0
  const plans = (await planPieces(await routePieces(now), open)).sort((a, b) => b.messageAt.getTime() - a.messageAt.getTime())
  let queued = 0
  for (const p of plans) {
    const left = room.get(p.userId) ?? 0
    if (left <= 0) continue
    const row = await enqueueClassify(p, now)
    if (row) {
      room.set(p.userId, left - 1)
      queued++
    }
  }
  return queued
}

/** priority 는 1 — 0 은 「오늘 보낸 묶음」 셈에서 빠져 같은 날 두 번 갈 수 있다(morning.ts sendBatch) */
export async function enqueueClassify(p: Planned, now: Date) {
  return enqueuePrompt(
    {
      userId: p.userId,
      kind: "classify_check",
      dedupeKey: classifyKey(p.key, p.userId),
      refType: "piece",
      refId: p.key,
      payload: p.payload,
      priority: 1,
      expiresAt: new Date(now.getTime() + ASK_EXPIRE_DAYS * DAY),
    },
    now,
  )
}

// ─── 답 → 사람 정답 ───────────────────────────────────

/** 카드 · 도구의 답 하나를 RouteLabel 한 줄로. 업무 연결은 바꾸지 않는다 */
export async function saveClassifyAnswer(
  row: { id: string; userId: string; payload: unknown },
  answer: string,
  via: PromptVia,
  now: Date,
): Promise<void> {
  const c = choiceOf(answer)
  const payload = row.payload as PromptPayload
  if (!c || !payload.piece) return
  const cands = payload.candidates ?? []
  await prisma.routeLabel.create({
    data: {
      pieceKey: payload.piece.key,
      messageId: payload.piece.messageId,
      userId: row.userId,
      promptId: row.id,
      source: payload.piece.source,
      choice: c.choice,
      taskId: c.cand !== null ? (cands[c.cand]?.taskId ?? null) : null,
      shown: cands.map((x) => x.taskId),
      via,
      createdAt: now,
    },
  })
}

// ─── 앞뒤 대화 ────────────────────────────────────────

export interface ContextLine {
  id: string
  author: string
  at: string
  text: string
  files: string[]
  focus: boolean
}

/** 카드의 「앞뒤 대화」 — 그 글 앞뒤 6개씩. 물은 사람의 카드이고 그 방을 지금도 읽을 수 있어야 한다 */
export async function classifyContext(userId: string, promptId: string, around = 6): Promise<{ room: string; lines: ContextLine[] } | null> {
  const row = await prisma.omnisPrompt.findFirst({ where: { id: promptId, userId, kind: "classify_check" }, select: { payload: true } })
  const piece = (row?.payload as PromptPayload | undefined)?.piece
  if (!piece) return null
  if ((await roomAccess(piece.roomId, userId)) !== "ok") return null
  const focus = await prisma.chatMessage.findUnique({ where: { id: piece.messageId }, select: { createdAt: true } })
  if (!focus) return null
  const where = { roomId: piece.roomId, deletedAt: null, kind: "NORMAL" as const, authorId: { not: SYSTEM_USER_ID } }
  const sel = { id: true, content: true, createdAt: true, author: { select: { name: true } }, externalSpeaker: { select: { name: true } }, files: { select: { name: true } } }
  const [before, after] = await Promise.all([
    prisma.chatMessage.findMany({ where: { ...where, createdAt: { lte: focus.createdAt } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: around + 1, select: sel }),
    prisma.chatMessage.findMany({ where: { ...where, createdAt: { gt: focus.createdAt } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: around, select: sel }),
  ])
  const lines = [...before.reverse(), ...after].map((m) => ({
    id: m.id,
    author: m.externalSpeaker?.name ?? m.author.name,
    at: m.createdAt.toISOString(),
    text: bodyOf(m.content).trim(),
    files: m.files.map((f) => f.name),
    focus: m.id === piece.messageId,
  }))
  return { room: piece.roomName, lines }
}

export const whyLabel = (why: ClassifyWhy) => CLASSIFY_WHY_LABEL[why]
