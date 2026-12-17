// 메시지 분류 새 흐름 — 진입 함수 routeMessage(글 하나). 규칙은 route-rules.ts(순수).
// 설계: ~/work/omnis-reports/message-routing-flow-261215.md, 그림: pipeline-261215/omnis-flow.mmd, 나눈 일: pipeline-261215/brief.md 의 C.
//
// 부르는 곳은 입구(A, 순서 맞추기)다 — 방별 시간순으로 한 글씩. 미디어 처리(B)의 describeMedia 는 deps 로 받는다.
// 스위치(lib/flags-rules.ts):
//   OMNIS_ROUTE       off(기본) · dry(실행 기록만) · on(연결 · 제안 — 글쓴이가 route.users 에 있을 때만, 아니면 dry 처럼)
//   OMNIS_ROUTE_SPLIT off(기본, 글 전체 한 조각) · on(Gemini 로 나눔)
//   OMNIS_ROUTE_STATE off(기본) · line · open · both — 업무 후보의 상태 한 줄 · 열린 질문 업무 넣기(라벨 비교 뒤)
// 실행 기록: ActivityLog id route-<글 id>(글마다 처리 collect-<id> 와 따로) · action classify.run · entityId 모드.
//   원문 · 조각 글은 넣지 않는다 — 조각은 원문 위치만, 업무는 id 만.
// 비용: 글분류 시스템 월 상한과 같은 몫(AiUsage feature classify.collect · userId 없음).
import type { Prisma, PrismaClient } from "@/generated/prisma/client"
import { prisma } from "@/lib/db"
import { callGemini, embedTexts } from "@/lib/ai"
import { classifySpend, loadBudget } from "@/lib/ai-budget"
import { COLLECT_FEATURE, collectBudgetOpen } from "@/lib/ai-budget-rules"
import { flagEnv, people as peopleOf } from "@/lib/flags"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { OBJECT_TYPES } from "@/lib/objects"
import { gatewayJevMany, JevError, JEV_MODEL, type JevManyCall } from "../collect/jev"
import { classifyConfig } from "./config"
import { sourceWhere } from "./source"
import { kstDate } from "./route-date"
import { CLASSIFY_ENTITY, CLASSIFY_RUN_ACTION } from "./source"
import {
  addressBook, askedTasks, bodyOf, classOf, kindAsk, mergeCandidates, KNOW_Q, mediaPieces, needsSplit, openForceOn, openQuestionFor, parsePick, parseSplit, pickAsk, pieceState,
  retrieveQuery, ROUTE, dedupNew, nearest, proposalDoc, routeMode, routeSplitOn, routeStateMode, routeTitle, splitPrompt, stateLine, stateLineOn, taskAction, WORK_Q,
  type AskedMsg, type DupAt, type Line, type Person, type Piece, type PieceLog, type RouteMode, type TaskCard,
} from "./route-rules"

type Db = PrismaClient | Prisma.TransactionClient

export const routeRunId = (messageId: string) => `route-${messageId}`
export const ROUTE_PEOPLE_KEY = "route.users"
const DAY_MS = 86_400_000

export interface RouteDeps {
  /** 미디어 처리(B) — 첨부 설명. 없으면 본문만 */
  describeMedia?: (messageId: string) => Promise<{ text: string; kind: string }[]>
  jev?: JevManyCall
  /** 조각 나누기 모델 — 시험 · 건식 스크립트가 바꾼다. 원 단위 비용을 같이 돌려준다 */
  split?: (prompt: string) => Promise<{ text: string; costKrw: number }>
  /** 후보 추리기 질의 임베딩 */
  embed?: (text: string) => Promise<number[]>
  now?: Date
  env?: Record<string, string | undefined>
  skipBudget?: boolean
  db?: Db
  /** false 면 아무것도 쓰지 않는다(운영 읽기 전용 건식 스크립트). 기본 true */
  write?: boolean
  /** on 을 받을 글쓴이 — 기본은 스위치 route.users */
  routePeople?: { ids: string[]; all: boolean }
  /** 후보 수 바꾸기 — 시험 · 건식 비교용. 기본은 ROUTE */
  retrieve?: { top?: number; askedExtra?: number; roomExtra?: number }
  /** 받아들이지 않은 새 업무 제안(그 시점 앞 proposalDays 안) — 기본은 route 실행 기록에서 읽는다. 시험 · 시뮬레이션이 바꾼다 */
  proposals?: (at: Date) => Promise<PendingProposal[]>
  /** 새 업무 제안 줄이기 문턱 — 건식 비교용. 기본은 ROUTE */
  dedup?: Partial<DupAt>
  /** 제안 색인 문서 임베딩 */
  embedDocs?: (texts: string[]) => Promise<number[][]>
}

/** 받아들이지 않은 새 업무 제안 하나 — ref 는 「글 id:조각 시작」 */
export interface PendingProposal {
  ref: string
  authorId: string
  at: Date
  vec: number[]
}

export interface RouteOut {
  runId: string | null
  skipped: string | null
  mode?: RouteMode
  /** 실제로 반영했나(on · 대상 글쓴이) */
  applied?: boolean
  pieces?: PieceLog[]
  split?: { called: boolean; verbatim: boolean; covers: boolean }
  costKrw?: { jev: number; gemini: number }
  links?: { taskId: string; primary: boolean }[]
  ms?: number
}

const SELECT = {
  id: true,
  content: true,
  createdAt: true,
  roomId: true,
  taskId: true,
  authorId: true,
  kind: true,
  author: { select: { name: true } },
  externalSpeaker: { select: { name: true } },
  room: { select: { kind: true } },
  mentions: { where: { type: "USER" as const }, select: { userId: true } },
} as const

const geminiSplit =
  (model: string) =>
  async (prompt: string): Promise<{ text: string; costKrw: number }> => {
    let costKrw = 0
    const text = await callGemini(prompt, COLLECT_FEATURE, undefined, 0, { model, json: true, maxOutputTokens: 2048, thinkingLevel: "MINIMAL", onResult: (r) => (costKrw = r.costKrw) })
    return { text, costKrw }
  }

const geminiEmbed = async (text: string) => (await embedTexts([text], "RETRIEVAL_QUERY"))[0]
const geminiEmbedDocs = (texts: string[]) => embedTexts(texts, "RETRIEVAL_DOCUMENT")
const cosine = (a: readonly number[], b: readonly number[]) => {
  let s = 0
  let x = 0
  let y = 0
  for (let i = 0; i < a.length; i++) {
    s += a[i] * b[i]
    x += a[i] * a[i]
    y += b[i] * b[i]
  }
  return x && y ? Math.round((s / Math.sqrt(x * y)) * 10000) / 10000 : 0
}

/** 글 하나 분류 — 오류를 던지지 않게 부르는 쪽이 catch 한다(입구 A). 같은 글은 한 번만(실행 기록 id 가 잠금) */
export async function routeMessage(messageId: string, deps: RouteDeps = {}): Promise<RouteOut> {
  const env = deps.env ?? (await flagEnv())
  const mode = routeMode(env.OMNIS_ROUTE)
  if (mode === "off") return { runId: null, skipped: "off" }
  const db = deps.db ?? prisma
  const write = deps.write !== false
  const now = deps.now ?? new Date()
  const t0 = Date.now()
  const cfg = classifyConfig(env)

  const msg = await db.chatMessage.findFirst({ where: { AND: [{ id: messageId, kind: "NORMAL", deletedAt: null }, sourceWhere(cfg.sources)] }, select: SELECT })
  if (!msg) return { runId: null, skipped: "원천 밖" }
  const body = bodyOf(msg.content)
  if (msg.content.startsWith("__TASK_CREATED__")) return { runId: null, skipped: "시스템" }
  if (!deps.skipBudget) {
    const [b, spent] = await Promise.all([loadBudget(), classifySpend(now)])
    if (!collectBudgetOpen(spent.collectKrw, b)) return { runId: null, skipped: "시스템 상한" }
  }

  const runId = routeRunId(msg.id)
  if (write) {
    try {
      await db.activityLog.create({ data: { id: runId, userId: null, action: CLASSIFY_RUN_ACTION, entity: CLASSIFY_ENTITY, entityId: mode, title: `글 분류 ${mode} · 처리 중`, metadata: { trigger: "route", messageId: msg.id } } })
    } catch (err) {
      if ((err as { code?: string }).code === "P2002") return { runId: null, skipped: "이미 처리함" }
      throw err
    }
  }

  const author = msg.externalSpeaker?.name ?? msg.author.name
  const media = deps.describeMedia ? await deps.describeMedia(msg.id).catch((err) => (console.error("[route] 첨부 설명 실패", { messageId: msg.id, err }), [])) : []
  const cost = { jev: 0, gemini: 0 }

  // ─── 0) 조각 나누기 ───
  let pieces: Piece[] = body ? [{ start: 0, end: body.length, text: body, from: "body" }] : []
  const split = { called: false, verbatim: true, covers: true }
  if (body && routeSplitOn(env.OMNIS_ROUTE_SPLIT) && needsSplit(body)) {
    split.called = true
    try {
      const r = await (deps.split ?? geminiSplit(cfg.pickModel))(splitPrompt(body))
      cost.gemini += r.costKrw
      const s = parseSplit(r.text, body)
      pieces = s.pieces
      split.verbatim = s.verbatim
      split.covers = s.covers
    } catch (err) {
      console.error("[route] 조각 나누기 실패 — 글 전체 한 조각", err instanceof Error ? err.message : err)
      split.verbatim = false
    }
  }
  pieces = [...pieces, ...mediaPieces(media)]
  if (!pieces.length) {
    if (write) await db.activityLog.update({ where: { id: runId }, data: { title: `글 분류 ${mode} · 빈 글`, metadata: { trigger: "route", messageId: msg.id, skipped: "빈 글" } } })
    return { runId, skipped: "빈 글", mode }
  }

  const context: Line[] = (
    await db.chatMessage.findMany({
      where: { roomId: msg.roomId, createdAt: { lt: msg.createdAt }, kind: "NORMAL", deletedAt: null, NOT: { authorId: SYSTEM_USER_ID, externalSpeakerId: null } },
      orderBy: { createdAt: "desc" },
      take: ROUTE.contextPrev,
      select: { content: true, author: { select: { name: true } }, externalSpeaker: { select: { name: true } } },
    })
  )
    .reverse()
    .map((m) => ({ author: m.externalSpeaker?.name ?? m.author.name, content: m.content }))

  const jev = recorded(deps.jev ?? gatewayJevMany(), write ? db : null, cost)
  const stateMode = routeStateMode(env.OMNIS_ROUTE_STATE)
  // 부르는 말(기다리는 질문 찾기 · 상태 한 줄)에 쓴다 — 업무 조각이 있을 때 한 번만
  let people: Person[] = []
  let book = addressBook(people)
  let peopleLoaded = false
  const loadBook = async () => {
    if (!peopleLoaded) {
      people = await loadPeople(db)
      book = addressBook(people)
      peopleLoaded = true
    }
  }
  if (stateMode !== "off") await loadBook()
  const rt = { top: deps.retrieve?.top ?? ROUTE.top, askedExtra: deps.retrieve?.askedExtra ?? ROUTE.askedExtra, roomExtra: deps.retrieve?.roomExtra ?? ROUTE.roomExtra }
  let pool: string[] | null = null
  // 글마다 한 번 — 이 글쓴이를 기다리는 질문의 업무 · 같은 방 최근 업무
  let around: { asked: string[]; room: string[] } | null = null
  const logs: PieceLog[] = []
  const links: { taskId: string; primary: boolean; piece: Piece; p: number | null }[] = []
  const dupAt: DupAt = { sameDayAt: deps.dedup?.sameDayAt ?? ROUTE.sameDayAt, dupTaskAt: deps.dedup?.dupTaskAt ?? ROUTE.dupTaskAt, dupProposalAt: deps.dedup?.dupProposalAt ?? ROUTE.dupProposalAt }
  // 받아들이지 않은 제안 — 새 업무로 갈 조각이 처음 나올 때 한 번 읽고, 이 글에서 새로 낸 제안을 뒤에 더한다
  let pending: PendingProposal[] | null = null
  const myDay = kstDate(msg.createdAt)
  // record 로 고른 조각 글(첨부 설명 포함) — 값 채우기는 글 본문이 아니라 이것을 읽는다(사진만 있는 글도 record 로 갈 수 있게)
  const recordTexts: string[] = []

  for (let k = 0; k < pieces.length; k++) {
    const pc = pieces[k]
    const log: PieceLog = { from: pc.from, start: pc.start, end: pc.end, class: "error" }
    logs.push(log)
    const state = pieceState(author, pieces, k, context, msg.createdAt)
    // ─── 1) 업무 · 지식 ───
    let a
    try {
      a = await jev({ state, questions: { work: WORK_Q, knowledge: KNOW_Q } })
    } catch (err) {
      log.error = err instanceof JevError ? err.message : "오류"
      continue
    }
    const w = a.answers.work
    const kn = a.answers.knowledge
    log.class = classOf(w.choice, kn.choice)
    log.pWork = w.probabilities.Y
    log.pKnow = kn.probabilities.Y

    // ─── 2-1) 업무 고르기 ───
    if (log.class === "work" || log.class === "both") {
      try {
        pool ??= await candidatePool(db, msg.createdAt)
        const vec = await (deps.embed ?? geminiEmbed)(retrieveQuery(author, pc.text, context, msg.createdAt))
        const ranked = await rankTasks(db, vec, pool, rt.top)
        if (!around) {
          await loadBook()
          around = await aroundOf(db, msg, book)
        }
        let open: string[] = []
        if (openForceOn(stateMode)) {
          const recentAll = await recentOf(db, pool, msg.createdAt, ROUTE.openDays)
          open = pool.filter((id) => openQuestionFor(msg.authorId, recentAll.get(id) ?? [], msg.createdAt, book))
        }
        const cands = mergeCandidates(ranked, [
          { via: "asked", ids: around.asked, max: rt.askedExtra },
          { via: "room", ids: around.room, max: rt.roomExtra },
          { via: "open", ids: open, max: ROUTE.openExtra },
        ], pool)
        const ids = cands.map((c) => c.taskId)
        if (!ids.length) {
          log.task = { candidates: [], choice: "N", taskId: null, p: null, action: "propose_task", state: false }
        } else {
          const cards = await taskCards(db, ids, msg.createdAt, stateLineOn(stateMode) ? { people, book } : null)
          const { ask, order } = pickAsk(cards, msg.id)
          const r = await jev({ state: { date: state.date, context: state.context, piece: state.piece }, questions: { task: ask } })
          const choice = r.answers.task.choice
          const pick = parsePick(choice, order)
          const p = r.answers.task.probabilities[choice] ?? null
          const action = taskAction(pick, p)
          log.task = {
            candidates: cands,
            choice,
            taskId: pick?.kind === "task" ? pick.taskId : null,
            p,
            action,
            state: stateLineOn(stateMode),
          }
          if (action === "link" && pick?.kind === "task") links.push({ taskId: pick.taskId, primary: false, piece: pc, p })
          // 고른 업무 쪽 확률이 낮은데 업무가 아니라고 본 것(X)은 잡담처럼 둔다
          if (pick?.kind === "none") log.class = log.class === "both" ? "knowledge" : "chat"
        }
        // ─── 2-1b) 새 업무 제안 줄이기 — 실제 업무 · 받아들이지 않은 제안과 견준다 ───
        if (log.task?.action === "propose_task") {
          pending ??= await (deps.proposals ?? ((at: Date) => pendingProposals(db, at, deps.embedDocs ?? geminiEmbedDocs)))(msg.createdAt)
          const refs = new Set(pending.map((p) => p.ref))
          const near = nearest(
            ranked.filter((r) => !refs.has(r.taskId)),
            pending.map((p) => ({ ref: p.ref, authorId: p.authorId, day: kstDate(p.at), score: cosine(vec, p.vec) })),
            { authorId: msg.authorId, day: myDay },
          )
          log.task.near = near
          const d = dedupNew(near, dupAt)
          if (d) {
            log.task.action = d.action
            log.task.dup = d.hit
          } else {
            // 이 글의 뒤 조각이 같은 제안에 합쳐질 수 있게
            const [pv] = await (deps.embedDocs ?? geminiEmbedDocs)([proposalDoc(author, pc.text)])
            if (pv) pending.push({ ref: `${msg.id}:${pc.start ?? "m"}`, authorId: msg.authorId, at: msg.createdAt, vec: pv })
          }
        }
      } catch (err) {
        log.error = err instanceof JevError ? err.message : `업무 고르기 실패: ${err instanceof Error ? err.message.slice(0, 80) : "오류"}`
      }
    }

    // ─── 2-2) 지식 — 유형 고르기 ───
    if (log.class === "knowledge" || log.class === "both") {
      try {
        const r = await jev({ state: { context: state.context, piece: state.piece }, questions: { kind: kindAsk(OBJECT_TYPES) } })
        const choice = r.answers.kind.choice
        // 값 채우기 · 관계 가리기 · 제안은 record 만 길이 있다(글마다 처리 C2 와 같은 pipeline). 그 밖의 유형은 제안 틀이 없어 기록만
        log.kind = { choice, p: r.answers.kind.probabilities[choice] ?? null, outcome: choice === "record" ? "record_pipeline" : choice === "X" ? "card" : "no_proposal_type" }
        if (choice === "record") recordTexts.push(pc.text)
      } catch (err) {
        log.error = err instanceof JevError ? err.message : "유형 고르기 실패"
      }
    }
  }

  // ─── 3) 반영 — on 이고 글쓴이가 대상일 때만. 연결은 업무마다 한 줄, 주 연결이 없으면 첫 연결이 주 연결 ───
  const target = mode === "on" && allowed(deps.routePeople ?? (await peopleOf(ROUTE_PEOPLE_KEY)), msg.authorId)
  const uniq = [...new Map(links.map((l) => [l.taskId, l])).values()]
  if (!msg.taskId && uniq.length) uniq[0].primary = true
  if (target && write) {
    for (const l of uniq) {
      await db.chatMessageTask
        .upsert({
          where: { messageId_taskId: { messageId: msg.id, taskId: l.taskId } },
          create: { messageId: msg.id, taskId: l.taskId, primary: l.primary, source: "route", pieceStart: l.piece.start, pieceEnd: l.piece.end, confidence: l.p },
          // 사람이 뗀 연결(removedAt)은 다시 붙이지 않는다
          update: {},
        })
        .catch((err) => console.error("[route] 연결 실패", { messageId: msg.id, taskId: l.taskId, err }))
      if (l.primary) await db.chatMessage.updateMany({ where: { id: msg.id, taskId: null }, data: { taskId: l.taskId } })
    }
  }

  // 지식 · record — 값 채우기(Gemini, 칸마다 원문 인용) → 관계 가리기(Jev, 같음 · 고침 · 새것) → 제안. 글마다 처리(C2)와 같은 pipeline 을 이 글 하나로.
  // dry 는 부르지 않는다(C2 dry 가 같은 글로 이미 잰다 — 비용 두 번을 피한다). 이미 근거로 쓴 글이면 pipeline 이 건너뛴다(used)
  let record: { outcomes: Record<string, number>; created?: number } | null = null
  if (target && write && logs.some((l) => l.kind?.choice === "record")) {
    try {
      record = await recordPipeline({ id: msg.id, at: msg.createdAt, author, roomId: msg.roomId, taskId: msg.taskId }, recordTexts.join("\n"), env, now)
    } catch (err) {
      console.error("[route] 지식 제안 실패", { messageId: msg.id, err })
    }
  }

  const ms = Date.now() - t0
  const out: RouteOut = { runId: write ? runId : null, skipped: null, mode, applied: Boolean(target), pieces: logs, split, costKrw: { jev: round(cost.jev), gemini: round(cost.gemini) }, links: uniq.map((l) => ({ taskId: l.taskId, primary: l.primary })), ms }
  if (write) {
    await db.activityLog.update({
      where: { id: runId },
      data: {
        title: routeTitle(mode, logs, cost.jev + cost.gemini),
        metadata: JSON.parse(
          JSON.stringify({
            trigger: "route",
            messageId: msg.id,
            mode,
            applied: out.applied,
            stateMode,
            split,
            pieces: logs,
            current: msg.taskId,
            links: out.links,
            ...(record ? { record } : {}),
            media: media.length,
            cost: out.costKrw,
            models: { jev: JEV_MODEL, split: split.called ? cfg.pickModel : null },
            ms,
          })
        ),
      },
    })
  }
  return out
}

/** record 로 고른 조각 — 값 채우기 · 관계 가리기까지(제안은 만들지 않는다). 건식 스크립트도 이것을 부른다 */
export interface RecordMsg {
  id: string
  at: Date
  author: string
  roomId: string
  taskId: string | null
}

/**
 * record 하나 — loadClassifyInput(이 글 하나, 본문 대신 record 로 고른 조각 글) → classify(on, 관계 가리기 Jev).
 * 조각 글에는 첨부 설명이 들어 있다 — 사진만 있는 글(빈 본문)도 값 채우기가 읽을 것이 있다
 */
export async function recordClassify(m: RecordMsg, text: string, env: Record<string, string | undefined>, now: Date, db: Db = prisma) {
  const { classify } = await import("./pipeline")
  const { loadClassifyInput } = await import("./source")
  const { geminiCaller } = await import("./index")
  const { loadRelatePool, recordedJev } = await import("../collect")
  const { gatewayJev } = await import("../collect/jev")
  const cfg = { ...classifyConfig(env), mode: "on" as const }
  if (!text.trim()) return null
  const [room, task] = await Promise.all([
    db.chatRoom.findUnique({ where: { id: m.roomId }, select: { id: true, kind: true } }),
    m.taskId ? db.task.findUnique({ where: { id: m.taskId }, select: { name: true } }) : null,
  ])
  if (!room) return null
  const msgs = [{ id: m.id, at: m.at, author: m.author, content: text, task: task?.name ?? null, room }]
  const input = await loadClassifyInput(db, { since: m.at, until: new Date(m.at.getTime() + 1), now, lookbackDays: cfg.lookbackDays, sources: cfg.sources, msgs })
  if (!input.msgs.length) return null
  return classify({ ...input, seen: new Set() }, cfg, geminiCaller(cfg, COLLECT_FEATURE), { mode: "on", now, relatePool: await loadRelatePool(now), relateJev: recordedJev(gatewayJev()) })
}

/** record 하나 — recordClassify → applyActions(제안 · 근거 · 자동 승인 규칙 그대로) */
async function recordPipeline(m: RecordMsg, text: string, env: Record<string, string | undefined>, now: Date) {
  const { applyActions } = await import("./store")
  const res = await recordClassify(m, text, env, now)
  if (!res) return { outcomes: {} }
  const applied = await applyActions(res, routeRunId(m.id))
  return { outcomes: res.outcomes as Record<string, number>, created: applied.created }
}

const round = (n: number) => Math.round(n * 1000) / 1000
const allowed = (p: { ids: string[]; all: boolean }, userId: string) => p.all || p.ids.includes(userId)

/** Jev 비용을 시스템 몫으로 남기고(write 일 때) 실행 합계에 더한다 */
function recorded(call: JevManyCall, db: Db | null, cost: { jev: number }): JevManyCall {
  return async (q) => {
    const out = await call(q)
    cost.jev += out.costKrw
    if (db)
      await db.aiUsage
        .create({ data: { vendor: "typesafe", model: JEV_MODEL, feature: COLLECT_FEATURE, inputTokens: out.inputTokens, outputTokens: out.outputTokens, costUsd: out.costUsd, costKrw: out.costKrw, userId: null } })
        .catch((err) => console.error("[route] Jev 사용량 기록 실패", err))
    return out
  }
}

/** 후보 업무 — 그 시점에 있었고(만들었거나 글이 있었고), 보관하지 않았고, 열려 있거나 30일 안에 글이 있는 업무 */
async function candidatePool(db: Db, at: Date): Promise<string[]> {
  const rows = await db.task.findMany({
    where: {
      archived: false,
      // 카톡 이식 업무는 글보다 늦게 만들어진다 — 그 시점 전에 글이 있으면 있던 업무로 본다(12/3 실험 start = min(만든 시각, 첫 글))
      AND: [
        { OR: [{ createdAt: { lt: at } }, { messages: { some: { createdAt: { lt: at } } } }] },
        { OR: [{ status: { not: "DONE" } }, { messages: { some: { createdAt: { gte: new Date(at.getTime() - ROUTE.candidateDays * DAY_MS), lt: at } } } }] },
      ],
    },
    select: { id: true },
  })
  return rows.map((r) => r.id)
}

/**
 * 글 둘레의 후보 — 이 글쓴이를 부른 질문 · 요청 중 답이 없는 것의 업무(같은 방 · openDays 안)와
 * 같은 방에서 최근(roomDays 안 마지막 roomLook 개 글) 글이 있던 업무. 둘 다 최근 것부터
 */
async function aroundOf(db: Db, msg: { id: string; roomId: string; authorId: string; createdAt: Date }, book: ReturnType<typeof addressBook>): Promise<{ asked: string[]; room: string[] }> {
  const at = msg.createdAt
  const since = new Date(at.getTime() - ROUTE.openDays * DAY_MS)
  const [qs, mine, recent] = await Promise.all([
    db.chatMessage.findMany({
      where: { roomId: msg.roomId, createdAt: { gte: since, lt: at }, kind: "NORMAL", deletedAt: null, taskId: { not: null }, authorId: { not: msg.authorId } },
      orderBy: { createdAt: "desc" },
      take: 300,
      select: { id: true, taskId: true, authorId: true, content: true, createdAt: true, mentions: { where: { type: "USER" }, select: { userId: true } } },
    }),
    db.chatMessage.findMany({
      where: { authorId: msg.authorId, createdAt: { gte: since, lt: at }, deletedAt: null, id: { not: msg.id } },
      select: { taskId: true, replyToId: true, createdAt: true },
    }),
    db.chatMessage.findMany({
      where: { roomId: msg.roomId, createdAt: { gte: new Date(at.getTime() - ROUTE.roomDays * DAY_MS), lt: at }, kind: "NORMAL", deletedAt: null, taskId: { not: null } },
      orderBy: { createdAt: "desc" },
      take: ROUTE.roomLook,
      select: { taskId: true },
    }),
  ])
  const asked: AskedMsg[] = qs.map((q) => ({ id: q.id, taskId: q.taskId, authorId: q.authorId, content: q.content, at: q.createdAt, mentions: q.mentions.map((x) => x.userId!).filter(Boolean) }))
  return {
    asked: askedTasks(msg.authorId, asked, mine.map((m) => ({ taskId: m.taskId, replyToId: m.replyToId, at: m.createdAt })), at, book),
    room: [...new Set(recent.map((m) => m.taskId!))],
  }
}

/** 제안 색인 벡터 — 프로세스 안에서만 기억한다(같은 제안을 글마다 다시 임베딩하지 않게) */
const proposalVecs = new Map<string, number[]>()

/**
 * 받아들이지 않은 새 업무 제안 — route 실행 기록(그 시점 앞 proposalDays 안 글)에서 propose_task 로 끝난 조각.
 * 그 글에 이미 업무가 붙었으면(사람이 업무를 만들었거나 이었다) 받아들인 것으로 보고 뺀다
 */
async function pendingProposals(db: Db, at: Date, embedDocs: (texts: string[]) => Promise<number[][]>): Promise<PendingProposal[]> {
  const since = new Date(at.getTime() - ROUTE.proposalDays * DAY_MS)
  const logs = await db.activityLog.findMany({
    where: { action: CLASSIFY_RUN_ACTION, entity: CLASSIFY_ENTITY, id: { startsWith: "route-" }, createdAt: { gte: since } },
    select: { metadata: true },
    take: 2000,
  })
  const wanted = new Map<string, { start: number | null; end: number | null }[]>()
  for (const l of logs) {
    const md = l.metadata as { messageId?: string; pieces?: PieceLog[] } | null
    const ps = (md?.pieces ?? []).filter((p) => p.task?.action === "propose_task" && p.from === "body")
    if (md?.messageId && ps.length) wanted.set(md.messageId, ps.map((p) => ({ start: p.start, end: p.end })))
  }
  if (!wanted.size) return []
  const msgs = await db.chatMessage.findMany({
    where: { id: { in: [...wanted.keys()] }, createdAt: { gte: since, lt: at }, deletedAt: null, taskId: null, taskLinks: { none: { removedAt: null } } },
    select: { id: true, authorId: true, createdAt: true, content: true, author: { select: { name: true } }, externalSpeaker: { select: { name: true } } },
  })
  const items = msgs.flatMap((m) =>
    wanted.get(m.id)!.map((p) => ({ ref: `${m.id}:${p.start ?? "m"}`, authorId: m.authorId, at: m.createdAt, doc: proposalDoc(m.externalSpeaker?.name ?? m.author.name, bodyOf(m.content).slice(p.start ?? 0, p.end ?? undefined)) })),
  )
  const miss = items.filter((i) => !proposalVecs.has(i.ref))
  for (let i = 0; i < miss.length; i += 50) {
    const chunk = miss.slice(i, i + 50)
    const vecs = await embedDocs(chunk.map((c) => c.doc))
    chunk.forEach((c, j) => vecs[j] && proposalVecs.set(c.ref, vecs[j]))
  }
  return items.flatMap((i) => (proposalVecs.has(i.ref) ? [{ ref: i.ref, authorId: i.authorId, at: i.at, vec: proposalVecs.get(i.ref)! }] : []))
}

/** 업무 임베딩(EmbeddingChunk TASK)과 질의의 코사인 유사도 상위 n — 업무에 조각이 여럿이면 가장 가까운 것 */
async function rankTasks(db: Db, vec: number[], pool: string[], n: number): Promise<{ taskId: string; score: number }[]> {
  if (!pool.length) return []
  const lit = `[${vec.join(",")}]`
  const rows = await db.$queryRaw<{ sourceId: string; score: number }[]>`
    SELECT "sourceId", MAX(1 - ("embedding" <=> ${lit}::vector)) AS score
    FROM "EmbeddingChunk"
    WHERE source = 'TASK'::"EmbeddingSource" AND "sourceId" = ANY(${pool}) AND "embedding" IS NOT NULL
    GROUP BY "sourceId" ORDER BY score DESC LIMIT ${n}`
  return rows.map((r) => ({ taskId: r.sourceId, score: Math.round(Number(r.score) * 10000) / 10000 }))
}

type Recent = TaskCard["recent"][number]

/** 업무별 그 시점 이전 글(오래된 것부터) — days 안, 업무마다 최근 몇 개 */
async function recentOf(db: Db, taskIds: string[], at: Date, days: number | null, per: number = ROUTE.stateLook): Promise<Map<string, Recent[]>> {
  const rows = await db.chatMessage.findMany({
    where: {
      taskId: { in: taskIds },
      createdAt: { lt: at, ...(days ? { gte: new Date(at.getTime() - days * DAY_MS) } : {}) },
      kind: "NORMAL",
      deletedAt: null,
      NOT: { authorId: SYSTEM_USER_ID, externalSpeakerId: null },
    },
    orderBy: { createdAt: "desc" },
    take: Math.min(2000, taskIds.length * per * 4),
    select: { taskId: true, authorId: true, content: true, createdAt: true, author: { select: { name: true } }, externalSpeaker: { select: { name: true } }, mentions: { where: { type: "USER" }, select: { userId: true } } },
  })
  const out = new Map<string, Recent[]>()
  for (const m of rows) {
    const c = m.content.trim()
    if (!c || c.startsWith("__")) continue
    const xs = out.get(m.taskId!) ?? []
    if (xs.length >= per) continue
    xs.push({ authorId: m.authorId, author: m.externalSpeaker?.name ?? m.author.name, content: c, at: m.createdAt, mentions: m.mentions.map((x) => x.userId!).filter(Boolean) })
    out.set(m.taskId!, xs)
  }
  for (const xs of out.values()) xs.reverse()
  return out
}

/** 후보 업무 설명 — 이름 · 상태 · 지시 · 담당 + 그 시점 이전 최근 글(+ 상태 한 줄) */
async function taskCards(db: Db, ids: string[], at: Date, state: { people: Person[]; book: ReturnType<typeof addressBook> } | null): Promise<TaskCard[]> {
  const [tasks, recent] = await Promise.all([
    db.task.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, status: true, instructor: { select: { name: true } }, assignees: { select: { user: { select: { name: true } } } } } }),
    recentOf(db, ids, at, null, Math.max(ROUTE.recent, ROUTE.stateLook)),
  ])
  const byId = new Map(tasks.map((t) => [t.id, t]))
  return ids.flatMap((id) => {
    const t = byId.get(id)
    if (!t) return []
    const r = recent.get(id) ?? []
    return [{ id, name: t.name, status: t.status, instructor: t.instructor?.name ?? null, assignees: t.assignees.map((a) => a.user.name), recent: r, state: state ? stateLine(r, at, state.people, state.book) : null }]
  })
}

/** 부르는 말을 만들 사람들 — 구성원(시스템 · 시험 계정 빼고)과 직함 */
async function loadPeople(db: Db): Promise<Person[]> {
  const rows = await db.user.findMany({
    where: { id: { not: SYSTEM_USER_ID } },
    select: { id: true, name: true, position: true, staffProfile: { select: { position: true } } },
  })
  return rows.map((u) => ({
    id: u.id,
    name: u.name,
    titles: [u.staffProfile?.position, ...(u.position ?? "").split(/[·,/]/)].map((s) => (s ?? "").trim()).filter((s) => /^[가-힣]{2,4}$/.test(s)),
  }))
}
