// 반복 업무 실행(2026-12-30) — 저장 · 차례가 온 회차 만들기 · 남은 회차 고치기 · 멈추기. 규칙은 lib/task-series.ts.
// 화면(app/api/tasks · app/api/task-series) · MCP(create_task · list_task_series · update_task_series) · 크론(cron/daily)이 같은 함수를 부른다.
//
// 크론이 겹치거나 하루 빠져도 회차마다 업무는 하나다
//   1. TaskSeriesRound.createdTaskAt 을 조건부 updateMany 로 먼저 차지한 실행만 업무를 만든다. 차지하기와 만들기는 한 트랜잭션이다
//   2. 알림 · 카드는 그 뒤에 하고 announcedAt 을 찍는다. 그 사이 끊기면 다음 실행이 이어서 한다(이미 보낸 것은 다시 보내지 않는다)
//   3. 밀린 회차는 다음 실행이 한꺼번에 만든다(dueRoundIndexes)
import { randomBytes } from "node:crypto"
import { prisma, prismaAll } from "@/lib/db"
import type { Prisma, Priority } from "@/generated/prisma/client"
import { ACTIVE_MEMBER_WHERE } from "@/lib/active-members"
import { syncEmbeddingsSafe } from "@/lib/embeddings"
import { createNotification } from "@/lib/notifications"
import { assignmentTargets } from "@/lib/notify-rules"
import type { SeriesPatch } from "@/lib/schemas/task-series"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { recordTaskEvents } from "@/lib/task-events"
import { loadTaskOrigin, postTaskInstruction } from "@/lib/task-origin"
import { ensureTaskRoom } from "@/lib/task-room"
import { deadlineAt, dueRoundIndexes, roundsProblem, seoulToday, type SeriesFreq, type SeriesPlan } from "@/lib/task-series"
import { canSeeTask, type TaskVisibility } from "@/lib/task-visibility"

const LEASE_MS = 10 * 60_000

/** 재직 중인 사람만 — 요청한 사람이 모두 있어야 true */
async function allActive(ids: string[]): Promise<boolean> {
  const uniq = [...new Set(ids)]
  return (await prisma.user.count({ where: { id: { in: uniq }, ...ACTIVE_MEMBER_WHERE } })) === uniq.length
}

/** 지시할 때의 반복 값 확인 — 안 되면 까닭 */
export async function seriesProblem(plan: SeriesPlan, now: Date = new Date()): Promise<string | null> {
  const bad = roundsProblem(plan.rounds)
  if (bad) return bad
  if (plan.rounds[0].dueDate < seoulToday(now)) return "첫 마감일이 지났습니다"
  if (!(await allActive(plan.rounds.flatMap((r) => (r.skipped ? [] : r.assigneeIds))))) return "담당자 중에 재직 중이 아닌 사람이 있습니다"
  return null
}

/** 지시할 때 바로 만드는 회차 — 건너뛰지 않은 첫 회차 */
export const firstRound = (plan: SeriesPlan) => plan.rounds.find((r) => !r.skipped)!

export interface NewSeries {
  plan: SeriesPlan
  taskId: string
  name: string
  instructorId: string
  roomId: string | null
  visibility: TaskVisibility
  projectId: string | null
  productId: string | null
  parentTaskId: string | null
  priority: Priority
  background: string | null
  checklist: string[]
}

/** 반복을 저장한다. 첫 업무(taskId)를 만든 그 트랜잭션에서 부른다 — 알림 · 카드는 부르는 쪽이 평소처럼 한다 */
export async function saveSeries(tx: Prisma.TransactionClient, { plan, taskId, ...series }: NewSeries): Promise<string> {
  const first = plan.rounds.indexOf(firstRound(plan))
  const now = new Date()
  const row = await tx.taskSeries.create({
    data: {
      ...series,
      freq: plan.freq,
      rotate: plan.rotate,
      rounds: {
        create: plan.rounds.map((r, i) => ({
          seq: i + 1,
          dueDate: r.dueDate,
          assigneeIds: r.assigneeIds,
          skipped: r.skipped,
          ...(i === first ? { taskId, createdTaskAt: now, announcedAt: now } : {}),
        })),
      },
    },
    select: { id: true },
  })
  return row.id
}

// ─── 차례가 온 회차 만들기 ───────────────────────────────

const SERIES_INCLUDE = {
  rounds: { orderBy: { seq: "asc" } },
  instructor: { select: { id: true, name: true, role: true } },
} satisfies Prisma.TaskSeriesInclude
type SeriesRow = Prisma.TaskSeriesGetPayload<{ include: typeof SERIES_INCLUDE }>

const slugOf = (name: string) => name.toLowerCase().replace(/[^\w\s가-힣]/g, "").replace(/\s+/g, "-").slice(0, 50) || "업무"

/** 회차 하나를 업무로 — 다른 실행이 먼저 차지했거나 그 사이 멈췄으면 null */
async function createRoundTask(series: SeriesRow, roundId: string, now: Date): Promise<string | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const claimed = await tx.taskSeriesRound.updateMany({
          where: { id: roundId, createdTaskAt: null, skipped: false, series: { stoppedAt: null } },
          data: { createdTaskAt: now, announcingAt: now },
        })
        if (claimed.count === 0) return null
        // 차지한 뒤 다시 읽는다 — 읽고 나서 지시자가 담당 · 날짜를 바꿨을 수 있다
        const round = await tx.taskSeriesRound.findUniqueOrThrow({ where: { id: roundId } })
        const [project, product, parent] = await Promise.all([
          series.projectId ? tx.project.findUnique({ where: { id: series.projectId }, select: { id: true } }) : null,
          series.productId ? tx.product.findUnique({ where: { id: series.productId }, select: { id: true } }) : null,
          // 상위가 「참여자만」 이어도 찾는다 — 지시할 때 이미 확인한 상위다
          series.parentTaskId ? prismaAll.task.findUnique({ where: { id: series.parentTaskId }, select: { id: true } }) : null,
        ])
        const deadline = deadlineAt(round.dueDate)
        const base = `${slugOf(series.name)}-${round.dueDate.slice(5).replace("-", "")}`
        const task = await tx.task.create({
          data: {
            name: series.name,
            slug: attempt === 0 ? base : `${base}-${randomBytes(3).toString("hex")}`,
            instructorId: series.instructorId,
            visibility: series.visibility,
            projectId: project?.id ?? null,
            productId: product?.id ?? null,
            parentTaskId: parent?.id ?? null,
            priority: series.priority,
            background: series.background,
            deadline,
            assignees: { create: round.assigneeIds.map((userId) => ({ userId })) },
            checklists: { create: series.checklist.map((name) => ({ name })) },
          },
          select: { id: true },
        })
        await tx.taskSeriesRound.update({ where: { id: roundId }, data: { taskId: task.id } })
        await recordTaskEvents(task.id, null, "series", [
          { field: "created", before: null, after: { status: "TODO", assignees: [...round.assigneeIds].sort(), deadline: deadline.toISOString() } },
        ], tx)
        return task.id
      })
    } catch (e) {
      // slug 가 겹치면 접미사를 붙여 다시 — 트랜잭션이 통째로 되돌아가 차지한 것도 풀려 있다
      if ((e as { code?: string }).code !== "P2002" || attempt >= 4) throw e
    }
  }
}

/** 평소 업무 지시와 같은 알림 + 처음 지시한 방에 카드. 끊긴 뒤 다시 불러도 이미 한 것은 건너뛴다 */
async function announceRound(series: SeriesRow, roundId: string, taskId: string): Promise<void> {
  const task = await prismaAll.task.findUnique({
    where: { id: taskId },
    select: { id: true, slug: true, name: true, visibility: true, assignees: { select: { userId: true } } },
  })
  if (task) {
    const assigneeIds = task.assignees.map((a) => a.userId)
    for (const userId of assignmentTargets({ previous: [], next: assigneeIds, actorId: series.instructorId, systemUserId: SYSTEM_USER_ID })) {
      if (await prisma.notification.findFirst({ where: { userId, entityId: taskId, type: "task_assigned" }, select: { id: true } })) continue
      await createNotification(userId, "task_assigned", `새 업무: ${task.name}`, `${series.instructor.name}님이 업무를 지시했습니다.`, taskId, "accept_task")
    }
    await ensureTaskRoom(taskId)
    if (!(await prisma.chatMessage.findFirst({ where: { taskId, kind: "TASK_CREATED" }, select: { id: true } }))) {
      // 지시자가 그 방에서 나갔거나 방이 없어졌으면 null — 업무방에만 올린다
      const origin = series.roomId ? await loadTaskOrigin(series.roomId, series.instructorId) : null
      // 새벽이다 — 방 사람 모두에게는 푸시하지 않는다. 담당자는 위에서 알림을 받았다
      await postTaskInstruction({ task, author: series.instructor, assigneeIds, text: null, origin, quiet: true })
    }
    await syncEmbeddingsSafe("TASK", taskId, series.instructorId)
  }
  await prisma.taskSeriesRound.update({ where: { id: roundId }, data: { announcedAt: new Date() } })
}

/** 만들지 못한 까닭을 한 번만 알린다 — 지시자에게, 지시자가 재직 중이 아니면 관리자에게 */
async function notifyBlocked(series: SeriesRow, round: SeriesRow["rounds"][number], instructorOk: boolean, now: Date): Promise<void> {
  const claimed = await prisma.taskSeriesRound.updateMany({ where: { id: round.id, blockedAt: null }, data: { blockedAt: now } })
  if (claimed.count === 0) return
  // 알림을 누르면 이 반복으로 만든 가장 최근 업무가 열린다 — 반복은 업무 상세에서 고친다
  const last = [...series.rounds].reverse().find((r) => r.taskId)?.taskId ?? series.id
  // 「참여자만」 업무의 이름은 참여자가 아닌 관리자에게 보이지 않는다
  const secret = !instructorOk && series.visibility === "MEMBERS"
  const receivers = instructorOk
    ? [series.instructorId]
    : (await prisma.user.findMany({ where: { role: "ADMIN", ...ACTIVE_MEMBER_WHERE, id: { not: SYSTEM_USER_ID } }, select: { id: true } })).map((u) => u.id)
  const title = secret ? "반복 업무를 만들지 못했습니다" : `반복 업무를 만들지 못했습니다: ${series.name}`
  const why = instructorOk ? "담당자가 재직 중이 아닙니다. 담당을 바꾸면 만들어집니다." : `지시한 ${series.instructor.name}님이 재직 중이 아닙니다.`
  for (const userId of receivers) await createNotification(userId, "task_series_blocked", title, `${round.seq}회차(마감 ${round.dueDate}) — ${why}`, last)
}

export interface SeriesRunResult {
  created: number
  blocked: number
  resumed: number
  failed: number
}

/** 차례가 온 회차를 모두 만든다. 몇 번을 불러도 회차마다 업무는 하나다 */
export async function runTaskSeries(now: Date = new Date(), opts: { seriesId?: string } = {}): Promise<SeriesRunResult> {
  const today = seoulToday(now)
  const out: SeriesRunResult = { created: 0, blocked: 0, resumed: 0, failed: 0 }
  const only = opts.seriesId ? { id: opts.seriesId } : {}

  const open = await prisma.taskSeries.findMany({
    where: { ...only, stoppedAt: null, rounds: { some: { createdTaskAt: null, skipped: false } } },
    include: SERIES_INCLUDE,
    orderBy: { createdAt: "asc" },
  })
  for (const series of open) {
    const due = dueRoundIndexes(series.rounds, today).map((i) => series.rounds[i])
    if (due.length === 0) continue
    // 인턴은 상위 없는 업무를 만들 수 없다 — 지시자가 인턴으로 바뀌었으면 이어 만들지 않는다
    const instructorOk = series.instructor.role !== "INTERN" && (await allActive([series.instructorId]))
    for (const round of due) {
      // 회차 하나가 실패해도 다음 회차 · 다음 반복은 만든다
      try {
        if (!instructorOk || round.assigneeIds.length === 0 || !(await allActive(round.assigneeIds))) {
          await notifyBlocked(series, round, instructorOk, now)
          out.blocked++
          continue
        }
        const taskId = await createRoundTask(series, round.id, now)
        if (!taskId) continue
        out.created++
        await announceRound(series, round.id, taskId)
      } catch (e) {
        console.error(`[task-series] ${series.id} ${round.seq}회차 실패`, e)
        out.failed++
      }
    }
  }

  // 만들고 나서 알림 · 카드 전에 끊긴 회차 — 이어서 한다
  const stale = new Date(now.getTime() - LEASE_MS)
  const waiting = { createdTaskAt: { not: null }, announcedAt: null, taskId: { not: null }, OR: [{ announcingAt: null }, { announcingAt: { lt: stale } }] } satisfies Prisma.TaskSeriesRoundWhereInput
  for (const round of await prisma.taskSeriesRound.findMany({ where: { ...waiting, ...(opts.seriesId ? { seriesId: opts.seriesId } : {}) }, include: { series: { include: SERIES_INCLUDE } } })) {
    try {
      const claimed = await prisma.taskSeriesRound.updateMany({ where: { id: round.id, ...waiting }, data: { announcingAt: now } })
      if (claimed.count === 0) continue
      await announceRound(round.series, round.id, round.taskId!)
      out.resumed++
    } catch (e) {
      console.error(`[task-series] ${round.seriesId} ${round.seq}회차 알림 실패`, e)
      out.failed++
    }
  }
  return out
}

// ─── 보기 ─────────────────────────────────────────────────

export interface SeriesRoundView {
  seq: number
  dueDate: string
  assignees: { id: string; name: string }[]
  skipped: boolean
  /** 업무를 만들었나 — 만든 회차는 고칠 수 없다 */
  created: boolean
  /** 볼 수 있는 업무일 때만 */
  taskId: string | null
}

export interface SeriesView {
  id: string
  name: string
  freq: SeriesFreq
  rotate: boolean
  stopped: boolean
  instructor: { id: string; name: string }
  /** 보는 사람이 고치고 멈출 수 있나 — 지시자 */
  canEdit: boolean
  rounds: SeriesRoundView[]
}

type ViewRow = Prisma.TaskSeriesGetPayload<{
  include: { instructor: { select: { id: true; name: true } }; rounds: { include: { task: { select: { id: true; visibility: true; instructorId: true; assignees: { select: { userId: true } } } } } } }
}>
const VIEW_INCLUDE = {
  instructor: { select: { id: true, name: true } },
  rounds: { orderBy: { seq: "asc" }, include: { task: { select: { id: true, visibility: true, instructorId: true, assignees: { select: { userId: true } } } } } },
} satisfies Prisma.TaskSeriesInclude

async function viewsOf(rows: ViewRow[], userId: string, scope?: ReadonlySet<string>): Promise<SeriesView[]> {
  const ids = [...new Set(rows.flatMap((s) => s.rounds.flatMap((r) => r.assigneeIds)))]
  const names = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]))
  return rows.map((s) => ({
    id: s.id,
    name: s.name,
    freq: s.freq,
    rotate: s.rotate,
    stopped: !!s.stoppedAt,
    instructor: s.instructor,
    canEdit: s.instructorId === userId && !scope,
    rounds: s.rounds.map((r) => ({
      seq: r.seq,
      dueDate: r.dueDate,
      assignees: r.assigneeIds.map((id) => ({ id, name: names.get(id) ?? "(없는 사람)" })),
      skipped: r.skipped,
      created: !!r.createdTaskAt,
      taskId: r.task && canSeeTask(r.task, userId) && (!scope || scope.has(r.task.id)) ? r.task.id : null,
    })),
  }))
}

/** 이 업무가 반복의 한 회차면 그 반복. 업무를 볼 수 있는지는 부르는 쪽이 먼저 본다. scope — 인턴 범위 */
export async function seriesOfTask(taskId: string, userId: string, scope?: ReadonlySet<string>): Promise<SeriesView | null> {
  const row = await prisma.taskSeries.findFirst({ where: { rounds: { some: { taskId } } }, include: VIEW_INCLUDE })
  return row ? (await viewsOf([row], userId, scope))[0] : null
}

/** 내가 지시했거나 담당인 회차가 있는 반복 */
export async function listSeries(userId: string, opts: { includeStopped?: boolean } = {}): Promise<SeriesView[]> {
  const rows = await prisma.taskSeries.findMany({
    where: { ...(opts.includeStopped ? {} : { stoppedAt: null }), OR: [{ instructorId: userId }, { rounds: { some: { assigneeIds: { has: userId } } } }] },
    include: VIEW_INCLUDE,
    orderBy: { createdAt: "desc" },
    take: 100,
  })
  return viewsOf(rows, userId)
}

// ─── 고치기 · 멈추기 ─────────────────────────────────────

export type SeriesUpdate = { ok: true; view: SeriesView; made: number } | { ok: false; status: 400 | 404 | 409; error: string }

/** 지시자만 남은 회차의 담당 · 날짜 · 건너뛰기를 고치고 반복을 멈춘다. dryRun 이면 확인만 */
export async function updateSeries(seriesId: string, userId: string, patch: SeriesPatch, opts: { dryRun?: boolean; now?: Date } = {}): Promise<SeriesUpdate> {
  const row = await prisma.taskSeries.findUnique({ where: { id: seriesId }, include: { rounds: { orderBy: { seq: "asc" } } } })
  // 지시자가 아니면 있는지조차 알리지 않는다
  if (!row || row.instructorId !== userId) return { ok: false, status: 404, error: "반복 업무를 찾을 수 없습니다" }
  if (row.stoppedAt) return { ok: false, status: 409, error: "이미 멈춘 반복입니다" }
  const now = opts.now ?? new Date()

  const next = row.rounds.map((r) => ({ ...r }))
  const changed: typeof next = []
  for (const p of patch.rounds ?? []) {
    const r = next.find((x) => x.seq === p.seq)
    if (!r) return { ok: false, status: 400, error: `${p.seq}회차가 없습니다` }
    if (r.createdTaskAt) return { ok: false, status: 409, error: `${p.seq}회차는 이미 업무로 만들어졌습니다` }
    if (p.dueDate && p.dueDate < seoulToday(now)) return { ok: false, status: 400, error: "지난 날짜로는 바꿀 수 없습니다" }
    // 건너뛴 채 지나간 회차를 되살리면 이미 마감이 지난 업무가 생긴다 — 날짜를 함께 바꿀 때만
    if (p.skipped === false && r.skipped && (p.dueDate ?? r.dueDate) < seoulToday(now)) return { ok: false, status: 400, error: `${p.seq}회차는 마감일이 지났습니다` }
    if (p.assigneeIds && !(await allActive(p.assigneeIds))) return { ok: false, status: 400, error: "담당자 중에 재직 중이 아닌 사람이 있습니다" }
    Object.assign(r, { dueDate: p.dueDate ?? r.dueDate, assigneeIds: p.assigneeIds ?? r.assigneeIds, skipped: p.skipped ?? r.skipped })
    changed.push(r)
  }
  if (changed.length) {
    const bad = roundsProblem(next)
    if (bad) return { ok: false, status: 400, error: bad }
  }

  let made = 0
  if (!opts.dryRun) {
    try {
      await prisma.$transaction(async (tx) => {
        for (const r of changed) {
          // blockedAt 을 비운다 — 고친 뒤에도 못 만들면 다시 알린다
          const u = await tx.taskSeriesRound.updateMany({
            where: { id: r.id, createdTaskAt: null },
            data: { dueDate: r.dueDate, assigneeIds: r.assigneeIds, skipped: r.skipped, blockedAt: null },
          })
          if (u.count === 0) throw new RoundTaken(r.seq)
        }
        if (patch.stop) await tx.taskSeries.update({ where: { id: seriesId }, data: { stoppedAt: now } })
      })
    } catch (e) {
      if (e instanceof RoundTaken) return { ok: false, status: 409, error: `${e.seq}회차는 이미 업무로 만들어졌습니다` }
      throw e
    }
    // 막혀 있던 회차의 담당을 바꿨으면 새벽까지 기다리지 않는다
    if (!patch.stop) made = (await runTaskSeries(now, { seriesId })).created
  }
  const fresh = await prisma.taskSeries.findUniqueOrThrow({ where: { id: seriesId }, include: VIEW_INCLUDE })
  return { ok: true, view: (await viewsOf([fresh], userId))[0], made }
}

class RoundTaken extends Error {
  constructor(readonly seq: number) {
    super("round taken")
  }
}
