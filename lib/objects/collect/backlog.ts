// 밀린 글 처리 — 글마다 처리를 거치지 않은 전사방(원천 범위) 글을 시간 순서로 하나씩 같은 진입점(collectMessage)에 넣는다.
// 카톡 이식은 운영 DB 에 바로 써서 앱 라우트(응답 뒤 collectAfterPost)를 거치지 않고, 한꺼번에 많은 글이 들어온다.
// 그래서 앱 쪽 크론(/api/cron/collect-backlog)이 처리 기록(collect-<글 id>)이 없는 글을 찾아 처리한다. 이식 글도 원천은 chat 이다.
// 한 번에 한 실행만(잠금 줄) — 동시에 돌면 순서가 섞이고 앞 글을 맥락으로 못 본다. 규칙은 ./backlog-rules.ts
import { prisma } from "@/lib/db"
import { flagEnv } from "@/lib/flags"
import { classifyConfig } from "../classify/config"
import { sourceWhere } from "../classify/source"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { collectMode } from "./config"
import { collectRunId } from "./ids"
import { collectMessage, type CollectOut } from "./index"
import { backlogPick, backlogSince, pruneSkipped, retryLater, type BacklogSkipped } from "./backlog-rules"

/** 잠금 · 건너뛴 기억 줄 — 실행 기록(collect-…)과 섞이지 않게 「collect.」 로 시작한다 */
const LOCK_ID = "collect.backlog.lock"
const STATE_ID = "collect.backlog.state"
const ENTITY = "collect"
/** 잠금이 이보다 오래면 멈춘 실행으로 보고 넘겨받는다(크론 함수 수명 300초 + 여유) */
const LOCK_STALE_MS = 6 * 60_000
/** 라우트가 막 쓴 글은 응답 뒤 처리(collectAfterPost)가 맡는다 — 이보다 오래된 글만 */
const FRESH_GRACE_MS = 2 * 60_000

export interface BacklogOut {
  skipped: string | null
  done: number
  imported: number
  skippedNow: Record<string, number>
  left: number
}

async function takeLock(now: Date): Promise<boolean> {
  const create = () => prisma.activityLog.create({ data: { id: LOCK_ID, userId: null, action: "collect.backlog.lock", entity: ENTITY, title: "밀린 글 처리 · 도는 중" } })
  try {
    await create()
    return true
  } catch (err) {
    if ((err as { code?: string }).code !== "P2002") throw err
  }
  const held = await prisma.activityLog.findUnique({ where: { id: LOCK_ID }, select: { createdAt: true } })
  if (held && now.getTime() - held.createdAt.getTime() < LOCK_STALE_MS) return false
  // 멈춘 실행의 잠금 — 같은 시각의 줄만 지우고 다시 잡는다(그사이 다른 실행이 잡았으면 실패한다)
  await prisma.activityLog.deleteMany({ where: { id: LOCK_ID, ...(held ? { createdAt: held.createdAt } : {}) } })
  try {
    await create()
    return true
  } catch {
    return false
  }
}

/**
 * 처리 기록도 건너뛴 기억도 없는 원천 범위 글을 글 시각 순서대로, deadline 까지.
 * run · onlyIds 는 시험용(가짜 모델을 넣은 collectMessage, 시험 DB 의 다른 글을 건드리지 않게)
 */
export async function collectBacklog(
  opts: { deadline: number; now?: Date; env?: Record<string, string | undefined>; run?: (id: string, deadline: number) => Promise<CollectOut>; onlyIds?: string[] } = { deadline: Date.now() + 240_000 }
): Promise<BacklogOut> {
  const out: BacklogOut = { skipped: null, done: 0, imported: 0, skippedNow: {}, left: 0 }
  const env = opts.env ?? (await flagEnv())
  if (collectMode(env.OMNIS_COLLECT) === "off") return { ...out, skipped: "off" }
  const now = opts.now ?? new Date()
  if (!(await takeLock(now))) return { ...out, skipped: "다른 실행이 도는 중" }
  try {
    const since = backlogSince(now)
    const cfg = classifyConfig(env)
    // 옴니스의 답(작성자 system · 화자 없음)은 빼고, 카톡에서 옮긴 바깥 사람 글(작성자 system · 화자 있음)은 넣는다
    const all = await prisma.chatMessage.findMany({
      where: {
        AND: [sourceWhere(cfg.sources), { kind: "NORMAL", deletedAt: null, createdAt: { gte: since, lt: new Date(now.getTime() - FRESH_GRACE_MS) }, ...(opts.onlyIds ? { id: { in: opts.onlyIds } } : {}), NOT: { authorId: SYSTEM_USER_ID, externalSpeakerId: null } }],
      },
      orderBy: { createdAt: "asc" },
      take: 1000,
      select: { id: true, createdAt: true, sourceId: true },
    })
    const logs = await prisma.activityLog.findMany({ where: { id: { in: all.map((r) => collectRunId(r.id)) } }, select: { id: true } })
    const done = new Set(logs.map((l) => l.id.slice("collect-".length)))
    const state = await prisma.activityLog.findUnique({ where: { id: STATE_ID }, select: { metadata: true } })
    const skipped: BacklogSkipped = pruneSkipped(((state?.metadata as { skipped?: BacklogSkipped } | null)?.skipped ?? {}) as BacklogSkipped, since)
    const todo = backlogPick(all, { done, skipped })
    const run = opts.run ?? ((id: string, deadline: number) => collectMessage(id, { env, deadline }))
    let i = 0
    for (; i < todo.length; i++) {
      // 글 하나가 최대 40초(COLLECT_LIMIT_MS) — 그만큼 남지 않았으면 다음 차례로
      if (Date.now() > opts.deadline - 45_000) break
      const r = todo[i]
      const res = await run(r.id, opts.deadline).catch((err) => {
        console.error("[collect:backlog] 처리 실패", { messageId: r.id, err: err instanceof Error ? err.name : "error" })
        return null
      })
      if (!res) break
      if (!res.skipped) {
        out.done++
        if (r.sourceId?.startsWith("kakao:")) out.imported++
        continue
      }
      out.skippedNow[res.skipped] = (out.skippedNow[res.skipped] ?? 0) + 1
      if (!retryLater(res.skipped)) skipped[r.id] = { why: res.skipped, at: r.createdAt.toISOString() }
      // 상한 · 예산 · 꺼짐이면 뒤 글도 같다 — 다음 차례에(이 글부터 다시)
      else if (res.skipped !== "이미 처리함") break
    }
    out.left = todo.length - i
    const meta = { skipped, since: since.toISOString(), last: { at: now.toISOString(), done: out.done, imported: out.imported, skipped: out.skippedNow, left: out.left } }
    await prisma.activityLog.upsert({
      where: { id: STATE_ID },
      create: { id: STATE_ID, userId: null, action: "collect.backlog.state", entity: ENTITY, title: "밀린 글 처리 · 건너뛴 글", metadata: meta },
      update: { metadata: meta },
    })
    console.info("[collect:backlog]", { done: out.done, imported: out.imported, skipped: out.skippedNow, left: out.left })
    return out
  } finally {
    await prisma.activityLog.deleteMany({ where: { id: LOCK_ID } }).catch(() => {})
  }
}
