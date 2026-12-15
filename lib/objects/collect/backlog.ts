// 순서 맞추기 — 수집 입구의 큐. 채팅 글(앱에서 쓴 글 · 카톡 이식 글 모두, 원천 값 chat)을 방마다 글 시각 순서로 하나씩
// 같은 진입점(collectMessage)에 넣는다. 몰려 들어와도 한 방에는 한 실행만 돌아서, 뒤 글은 앞 글이 처리된 다음에 앞 글을 맥락으로 본다.
//
// 들어오는 길 두 가지:
//   - 글 쓰기(lib/chat-post · lib/chat-people · 업무 만들기 · 옴니스 질문)가 응답 뒤 collectAfterPost → collectRoom(그 방)
//   - 크론(/api/cron/collect-backlog)이 처리 기록이 없는 글이 있는 방을 차례로 collectRoom — 카톡 이식은 운영 DB 에 바로 쓰므로 이 길로 들어온다
// 처리 기록(collect-<글 id>)이 있거나 건너뛴 기억에 있는 글은 다시 보지 않는다. 규칙은 ./backlog-rules.ts
import { prisma } from "@/lib/db"
import { flagEnv } from "@/lib/flags"
import { classifyConfig } from "../classify/config"
import { sourceWhere } from "../classify/source"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { collectMode } from "./config"
import { collectRunId } from "./ids"
import { collectMessage, type CollectOut } from "./index"
import { backlogPick, backlogSince, pruneSkipped, retryLater, type BacklogSkipped } from "./backlog-rules"
import { routeMessage } from "../classify/route"
import { describeMedia } from "./media"

const ENTITY = "collect"
/** 방 잠금 · 건너뛴 기억 줄 — 실행 기록(collect-…)과 섞이지 않게 「collect.」 로 시작한다 */
export const roomLockId = (roomId: string) => `collect.order.lock.${roomId}`
const roomStateId = (roomId: string) => `collect.order.state.${roomId}`
/** 잠금이 이보다 오래면 멈춘 실행으로 보고 넘겨받는다(함수 수명 300초 + 여유) */
const LOCK_STALE_MS = 6 * 60_000
/** 글 하나가 최대 40초(COLLECT_LIMIT_MS) — 그만큼 남지 않았으면 다음 차례로 */
const PER_MESSAGE_MS = 45_000
/** 한 번에 고르는 글 수 — 넘으면 다음 차례에 이어서 */
const TAKE = 1000

type Env = Record<string, string | undefined>
type Run = (id: string, deadline: number) => Promise<CollectOut>

/**
 * 글 하나마다 collectMessage 뒤에 순서대로 부르는 단계 — 방 차례 안이라 앞 글의 단계가 끝난 뒤에 뒤 글이 들어간다.
 * 분류 파이프라인 진입 함수(C, lib/objects/classify/route.ts routeMessage)는 머지되면 여기에 한 줄로 더한다(brief 「약속 기록」).
 * 단계 오류는 기록만 하고 다음 단계 · 다음 글로 간다. 스위치(OMNIS_ROUTE 등)는 단계가 스스로 읽는다
 */
const ORDER_STEPS: { label: string; run: (messageId: string) => Promise<unknown> }[] = [
  // 글 분류 새 흐름(C) — OMNIS_ROUTE 가 off(기본)면 바로 돌아온다. 첨부 설명은 미디어 처리(B)
  { label: "route", run: (id) => routeMessage(id, { describeMedia }) },
]

async function runInOrder(id: string, env: Env, deadline: number): Promise<CollectOut> {
  const out = await collectMessage(id, { env, deadline })
  for (const step of ORDER_STEPS) {
    await step.run(id).catch((err) => console.error(`[collect:order] ${step.label} 실패`, { messageId: id, err: err instanceof Error ? err.name : "error" }))
  }
  return out
}

export interface RoomOut {
  skipped: string | null
  done: number
  imported: number
  skippedNow: Record<string, number>
  left: number
  /** 처리한 글 id — 순서 시험용 */
  order: string[]
}

export interface BacklogOut {
  skipped: string | null
  rooms: number
  done: number
  imported: number
  skippedNow: Record<string, number>
  left: number
}

/** 사람별 메일 차례 잠금 — 메일도 한 사람에 한 실행만, 메일 시각 순서로(./mail.ts) */
export const mailLockId = (userId: string) => `collect.order.lock.mail.${userId}`

/** 차례 잠금 — 잡았으면 true. 놓기는 releaseLock */
export async function takeLock(id: string, now: Date): Promise<boolean> {
  const create = () => prisma.activityLog.create({ data: { id, userId: null, action: "collect.order.lock", entity: ENTITY, title: "글마다 처리 · 방 차례" } })
  try {
    await create()
    return true
  } catch (err) {
    if ((err as { code?: string }).code !== "P2002") throw err
  }
  const held = await prisma.activityLog.findUnique({ where: { id }, select: { createdAt: true } })
  if (held && now.getTime() - held.createdAt.getTime() < LOCK_STALE_MS) return false
  // 멈춘 실행의 잠금 — 같은 시각의 줄만 지우고 다시 잡는다(그사이 다른 실행이 잡았으면 실패한다)
  await prisma.activityLog.deleteMany({ where: { id, ...(held ? { createdAt: held.createdAt } : {}) } })
  try {
    await create()
    return true
  } catch {
    return false
  }
}

export async function releaseLock(id: string): Promise<void> {
  await prisma.activityLog.deleteMany({ where: { id } }).catch(() => {})
}

/** 원천 범위의 처리할 수 있는 글 — 옴니스의 답(작성자 system · 화자 없음)은 빼고, 카톡에서 옮긴 바깥 사람 글(작성자 system · 화자 있음)은 넣는다 */
function pendingWhere(env: Env, since: Date, until: Date, extra: object) {
  const cfg = classifyConfig(env)
  return { AND: [sourceWhere(cfg.sources), { kind: "NORMAL" as const, deletedAt: null, createdAt: { gte: since, lte: until }, NOT: { authorId: SYSTEM_USER_ID, externalSpeakerId: null } }, extra] }
}

async function roomRound(roomId: string, o: { env: Env; now: Date; deadline: number; run: Run; onlyIds?: string[] }, out: RoomOut): Promise<boolean> {
  const since = backlogSince(o.now)
  const rows = await prisma.chatMessage.findMany({
    where: pendingWhere(o.env, since, new Date(), { roomId, ...(o.onlyIds ? { id: { in: o.onlyIds } } : {}) }),
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: TAKE,
    select: { id: true, createdAt: true, sourceId: true },
  })
  if (rows.length === 0) return false
  const logs = await prisma.activityLog.findMany({ where: { id: { in: rows.map((r) => collectRunId(r.id)) } }, select: { id: true } })
  const done = new Set(logs.map((l) => l.id.slice("collect-".length)))
  const state = await prisma.activityLog.findUnique({ where: { id: roomStateId(roomId) }, select: { metadata: true } })
  const skipped: BacklogSkipped = pruneSkipped(((state?.metadata as { skipped?: BacklogSkipped } | null)?.skipped ?? {}) as BacklogSkipped, since)
  const todo = backlogPick(rows, { done, skipped })
  if (todo.length === 0) return false
  let i = 0
  let stop = false
  for (; i < todo.length; i++) {
    if (Date.now() > o.deadline - PER_MESSAGE_MS) break
    const r = todo[i]
    const res = await o.run(r.id, o.deadline).catch((err) => {
      console.error("[collect:order] 처리 실패", { messageId: r.id, err: err instanceof Error ? err.name : "error" })
      return null
    })
    if (!res) {
      stop = true
      break
    }
    out.order.push(r.id)
    if (!res.skipped) {
      out.done++
      if (r.sourceId?.startsWith("kakao:")) out.imported++
      continue
    }
    out.skippedNow[res.skipped] = (out.skippedNow[res.skipped] ?? 0) + 1
    if (!retryLater(res.skipped)) skipped[r.id] = { why: res.skipped, at: r.createdAt.toISOString() }
    // 상한 · 예산 · 꺼짐이면 뒤 글도 같다 — 다음 차례에(이 글부터 다시)
    else if (res.skipped !== "이미 처리함") {
      stop = true
      break
    }
  }
  out.left = todo.length - i
  const meta = { skipped, since: since.toISOString(), last: { at: o.now.toISOString(), done: out.done, imported: out.imported, skipped: out.skippedNow, left: out.left } }
  await prisma.activityLog.upsert({
    where: { id: roomStateId(roomId) },
    create: { id: roomStateId(roomId), userId: null, action: "collect.order.state", entity: ENTITY, title: "글마다 처리 · 방 차례 · 건너뛴 글", metadata: meta },
    update: { metadata: meta },
  })
  // 다 했고 막힌 데가 없으면 — 그사이 들어온 글이 있는지 한 번 더 본다
  return !stop && out.left === 0
}

/**
 * 한 방의 처리 기록 없는 글을 글 시각 순서대로 하나씩, deadline 까지.
 * 다른 실행이 그 방을 잡고 있으면 바로 돌아간다 — 잡고 있는 실행이 놓기 전에 새 글까지 한 번 더 훑는다.
 * run · onlyIds 는 시험용(가짜 모델을 넣은 collectMessage, 시험 DB 의 다른 글을 건드리지 않게)
 */
export async function collectRoom(
  roomId: string,
  opts: { deadline: number; now?: Date; env?: Env; run?: Run; onlyIds?: string[] }
): Promise<RoomOut> {
  const out: RoomOut = { skipped: null, done: 0, imported: 0, skippedNow: {}, left: 0, order: [] }
  const env = opts.env ?? (await flagEnv())
  if (collectMode(env.OMNIS_COLLECT) === "off") return { ...out, skipped: "off" }
  const now = opts.now ?? new Date()
  // 원천 밖 방(1:1 · 단톡 · 옴니스 1:1)이면 잠금 줄을 만들지 않고 돌아간다
  const any = await prisma.chatMessage.findFirst({ where: pendingWhere(env, backlogSince(now), new Date(), { roomId }), select: { id: true } })
  if (!any) return { ...out, skipped: "원천 밖 · 처리할 글 없음" }
  const run: Run = opts.run ?? ((id, deadline) => runInOrder(id, env, deadline))
  const lockId = roomLockId(roomId)
  for (let round = 0; round < 3; round++) {
    if (!(await takeLock(lockId, now))) return round === 0 ? { ...out, skipped: "다른 실행이 도는 중" } : out
    let again = false
    try {
      again = await roomRound(roomId, { env, now, deadline: opts.deadline, run, onlyIds: opts.onlyIds }, out)
    } finally {
      await releaseLock(lockId)
    }
    // 놓은 뒤에 들어온 글의 실행은 잠금에 막혀 돌아갔을 수 있다 — 그 글을 대신 받는다
    if (!again || Date.now() > opts.deadline - PER_MESSAGE_MS) break
    const late = await prisma.chatMessage.findFirst({ where: pendingWhere(env, backlogSince(now), new Date(), { roomId, ...(opts.onlyIds ? { id: { in: opts.onlyIds } } : {}) }), orderBy: { createdAt: "desc" }, select: { id: true } })
    if (!late || out.order.includes(late.id)) break
    const logged = await prisma.activityLog.findUnique({ where: { id: collectRunId(late.id) }, select: { id: true } })
    if (logged) break
  }
  return out
}

/**
 * 크론 — 처리 기록이 없는 글이 있는 방을 차례로(가장 오래 밀린 방부터). 방 안은 collectRoom 이 순서를 지킨다.
 */
export async function collectBacklog(
  opts: { deadline: number; now?: Date; env?: Env; run?: Run; onlyIds?: string[] } = { deadline: Date.now() + 240_000 }
): Promise<BacklogOut> {
  const out: BacklogOut = { skipped: null, rooms: 0, done: 0, imported: 0, skippedNow: {}, left: 0 }
  const env = opts.env ?? (await flagEnv())
  if (collectMode(env.OMNIS_COLLECT) === "off") return { ...out, skipped: "off" }
  const now = opts.now ?? new Date()
  const rooms = await prisma.chatMessage.groupBy({
    by: ["roomId"],
    where: pendingWhere(env, backlogSince(now), now, opts.onlyIds ? { id: { in: opts.onlyIds } } : {}),
    _min: { createdAt: true },
  })
  rooms.sort((a, b) => (a._min.createdAt?.getTime() ?? 0) - (b._min.createdAt?.getTime() ?? 0))
  for (const r of rooms) {
    if (Date.now() > opts.deadline - PER_MESSAGE_MS) break
    const res = await collectRoom(r.roomId, { ...opts, env, now })
    if (res.skipped) {
      out.skippedNow[res.skipped] = (out.skippedNow[res.skipped] ?? 0) + 1
      continue
    }
    out.rooms++
    out.done += res.done
    out.imported += res.imported
    out.left += res.left
    for (const [k, v] of Object.entries(res.skippedNow)) out.skippedNow[k] = (out.skippedNow[k] ?? 0) + v
  }
  console.info("[collect:backlog]", { rooms: out.rooms, done: out.done, imported: out.imported, skipped: out.skippedNow, left: out.left })
  return out
}
