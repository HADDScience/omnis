// 글마다 처리의 카톡 원천 — 이식으로 들어온 전사방 글을 시간 순서로 하나씩 글마다 처리(dry)에 넣는다.
// 이식(omnis-kakao)은 운영 DB 에 바로 쓰고 앱 라우트를 거치지 않는다. 그래서 앱 쪽 크론(/api/cron/collect-kakao)이 새로 들어온 이식 글을 찾아 처리한다.
// 한 번에 한 실행만(잠금 줄) — 동시에 돌면 순서가 섞이고 앞 글을 맥락으로 못 본다. 규칙은 ./kakao-rules.ts
import { prisma } from "@/lib/db"
import { flagEnv } from "@/lib/flags"
import { classifyConfig } from "../classify/config"
import { sourceWhere } from "../classify/source"
import { collectMode } from "./config"
import { collectKakaoRunId } from "./ids"
import { collectMessage, type CollectOut } from "./index"
import { kakaoMode, kakaoPick, kakaoSince, pruneSkipped, retryLater, type KakaoSkipped } from "./kakao-rules"

/** 잠금 · 건너뛴 기억 줄 — 실행 기록(collect-…)과 섞이지 않게 「collect.」 로 시작한다 */
const LOCK_ID = "collect.kakao.lock"
const STATE_ID = "collect.kakao.state"
const ENTITY = "collect"
/** 잠금이 이보다 오래면 멈춘 실행으로 보고 넘겨받는다(크론 함수 수명 300초 + 여유) */
const LOCK_STALE_MS = 6 * 60_000

export interface KakaoBacklogOut {
  skipped: string | null
  done: number
  skippedNow: Record<string, number>
  left: number
}

async function takeLock(now: Date): Promise<boolean> {
  const create = () => prisma.activityLog.create({ data: { id: LOCK_ID, userId: null, action: "collect.kakao.lock", entity: ENTITY, title: "카톡 글마다 처리 · 도는 중" } })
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
 * 새로 들어온 카톡 이식 글을 처리한다 — 원천 범위(OMNIS_CLASSIFY_SOURCES, 지금은 전사방)의 이식 글 중
 * 실행 기록(collect-kakao-<글 id>)도 건너뛴 기억도 없는 것을 글 시각 순서대로, deadline 까지.
 * run 은 시험용(가짜 모델을 넣은 collectMessage)
 */
export async function collectKakaoBacklog(
  opts: { deadline: number; now?: Date; env?: Record<string, string | undefined>; run?: (id: string, deadline: number) => Promise<CollectOut> } = { deadline: Date.now() + 240_000 }
): Promise<KakaoBacklogOut> {
  const out: KakaoBacklogOut = { skipped: null, done: 0, skippedNow: {}, left: 0 }
  const env = opts.env ?? (await flagEnv())
  if (collectMode(env.OMNIS_COLLECT) === "off" || kakaoMode(env.OMNIS_COLLECT_KAKAO) === "off") return { ...out, skipped: "off" }
  const now = opts.now ?? new Date()
  if (!(await takeLock(now))) return { ...out, skipped: "다른 실행이 도는 중" }
  try {
    const since = kakaoSince(now)
    const cfg = classifyConfig(env)
    const rows = await prisma.chatMessage.findMany({
      where: { AND: [sourceWhere(cfg.sources), { sourceId: { startsWith: "kakao:" }, kind: "NORMAL", deletedAt: null, createdAt: { gte: since } }] },
      orderBy: { createdAt: "asc" },
      take: 1000,
      select: { id: true, createdAt: true },
    })
    const logs = await prisma.activityLog.findMany({ where: { id: { in: rows.map((r) => collectKakaoRunId(r.id)) } }, select: { id: true } })
    const done = new Set(logs.map((l) => l.id.slice("collect-kakao-".length)))
    const state = await prisma.activityLog.findUnique({ where: { id: STATE_ID }, select: { metadata: true } })
    const skipped: KakaoSkipped = pruneSkipped(((state?.metadata as { skipped?: KakaoSkipped } | null)?.skipped ?? {}) as KakaoSkipped, since)
    const todo = kakaoPick(rows, { done, skipped })
    const run = opts.run ?? ((id: string, deadline: number) => collectMessage(id, { origin: "kakao", env, deadline }))
    let i = 0
    for (; i < todo.length; i++) {
      // 글 하나가 최대 40초(COLLECT_LIMIT_MS) — 그만큼 남지 않았으면 다음 차례로
      if (Date.now() > opts.deadline - 45_000) break
      const r = todo[i]
      const res = await run(r.id, opts.deadline).catch((err) => {
        console.error("[collect:kakao] 처리 실패", { messageId: r.id, err: err instanceof Error ? err.name : "error" })
        return null
      })
      if (!res) break
      if (res.skipped) {
        out.skippedNow[res.skipped] = (out.skippedNow[res.skipped] ?? 0) + 1
        if (!retryLater(res.skipped)) skipped[r.id] = { why: res.skipped, at: r.createdAt.toISOString() }
        // 상한 · 예산이면 뒤 글도 같다 — 다음 차례에
        else if (res.skipped !== "이미 처리함") {
          i++
          break
        }
      } else out.done++
    }
    out.left = todo.length - i
    const meta = { skipped, since: since.toISOString(), last: { at: now.toISOString(), done: out.done, skipped: out.skippedNow, left: out.left } }
    await prisma.activityLog.upsert({
      where: { id: STATE_ID },
      create: { id: STATE_ID, userId: null, action: "collect.kakao.state", entity: ENTITY, title: "카톡 글마다 처리 · 건너뛴 글", metadata: meta },
      update: { metadata: meta },
    })
    console.info("[collect:kakao]", { done: out.done, skipped: out.skippedNow, left: out.left })
    return out
  } finally {
    await prisma.activityLog.deleteMany({ where: { id: LOCK_ID } }).catch(() => {})
  }
}
