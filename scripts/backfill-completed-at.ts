/**
 * 이미 완료된 업무의 완료 시각(Task.completedAt)을 남아 있는 기록으로 채운다.
 *
 * 기록이 없으면 비워 둔다 — updatedAt · workEnd · 마지막 대화 시각으로 짐작해 넣지 않는다.
 * 기록을 믿는 순서(앞의 것이 있으면 뒤는 보지 않는다):
 *   1. TaskEvent        상태 변경 이력의 마지막이 DONE 이면 그 시각(2026-10-19 부터 남는다)
 *   2. ActivityLog      task.updated 기록에서 완료가 아니던 상태 → 완료로 바뀐 첫 기록.
 *                       앞에 완료 아닌 기록이 없으면, 앱에서 만든 업무(sourceId 없음 — 늘 할 일로 시작)일 때만 믿는다.
 *                       2026-09-08 카톡 일괄 완료(metadata.backfill)는 완료한 때가 아니라 정리한 때라 쓰지 않는다
 *   3. 알림              「업무 완료」(task_status_changed) — 완료 확인을 누른 때 지시자에게 간다
 *   4. 알림              완료 확인(confirm_done)을 처리한 시각 — 일괄 완료가 한꺼번에 처리한 것은 뺀다
 *   5. 제안              업무가 끝나면 부르는 카드 · 연혁 제안(trigger task_done)을 만든 시각
 * 2~5 는 마지막으로 완료가 풀린 기록보다 뒤의 것만 쓴다.
 *
 *   npx tsx scripts/backfill-completed-at.ts --target local --dry
 *   npx tsx scripts/backfill-completed-at.ts --target prod --dry
 *   npx tsx scripts/backfill-completed-at.ts --target prod              (적용 — 채운 목록을 --out 에 남긴다)
 *   npx tsx scripts/backfill-completed-at.ts --target prod --rollback <out.json>
 */
import { existsSync, readFileSync, writeFileSync } from "fs"

const args = process.argv.slice(2)
const flagOf = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined }
const target = flagOf("--target") ?? "local"
const dry = args.includes("--dry")
const rollback = flagOf("--rollback")
const out = flagOf("--out") ?? `completed-at-${target}-${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}.json`

if (target === "prod") {
  const envFile = ".env.production.local"
  if (!existsSync(envFile)) throw new Error(`${envFile} 없음`)
  const env = Object.fromEntries(
    readFileSync(envFile, "utf-8").split("\n").filter((l) => l.includes("=") && !l.startsWith("#"))
      .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, "")] }),
  )
  if (!env.POSTGRES_URL_NON_POOLING?.includes("neon.tech")) throw new Error("프로덕션 DB 주소가 아니다")
  process.env.DATABASE_URL = env.POSTGRES_URL_NON_POOLING
}

const { prisma } = await import("../lib/db")

type Source = "event" | "activity" | "notice_done" | "confirm_done" | "proposal"
type Miss = "kakao_bulk" | "imported_done" | "no_record"
type Row = { id: string; at: string; source: Source }

const HOUR = 60 * 60 * 1000

async function main() {
  if (rollback) {
    const rows: Row[] = JSON.parse(readFileSync(rollback, "utf-8"))
    console.log(`되돌리기 ${rows.length}건 (${target})${dry ? " — dry" : ""}`)
    if (!dry) {
      // 이 스크립트가 넣은 값 그대로인 것만 비운다 — 그 뒤 사람이 다시 완료한 것은 건드리지 않는다
      let n = 0
      for (const r of rows) n += (await prisma.task.updateMany({ where: { id: r.id, completedAt: new Date(r.at) }, data: { completedAt: null } })).count
      console.log(`비움 ${n}건`)
    }
    return
  }

  // 건식은 마이그레이션 전에도 돈다 — 칸이 아직 없으면 완료 업무 전부를 본다
  const hasColumn = ((await prisma.$queryRaw<{ n: number }[]>`select count(*)::int n from information_schema.columns where table_name = 'Task' and column_name = 'completedAt'`)[0]?.n ?? 0) > 0
  if (!hasColumn && !dry) throw new Error("Task.completedAt 칸이 없다 — 마이그레이션(db:deploy)을 먼저")
  const tasks = await prisma.task.findMany({
    where: { status: "DONE", ...(hasColumn ? { completedAt: null } : {}) },
    select: { id: true, sourceId: true },
  })
  const ids = tasks.map((t) => t.id)
  console.log(`완료 업무 중 완료 시각이 빈 것 ${ids.length}건 (${target}${dry ? ", dry" : ""})`)
  if (ids.length === 0) return

  const [events, logs, notices, confirms, cardProps, props] = await Promise.all([
    prisma.taskEvent.findMany({ where: { taskId: { in: ids }, field: { in: ["status", "created"] } }, select: { taskId: true, field: true, via: true, after: true, createdAt: true }, orderBy: { createdAt: "asc" } }),
    prisma.activityLog.findMany({ where: { entity: "TASK", entityId: { in: ids }, action: { in: ["task.updated", "task.created"] } }, select: { entityId: true, action: true, metadata: true, createdAt: true }, orderBy: { createdAt: "asc" } }),
    prisma.notification.findMany({ where: { entityId: { in: ids }, type: "task_status_changed", title: "업무 완료" }, select: { entityId: true, createdAt: true } }),
    prisma.notification.findMany({ where: { entityId: { in: ids }, actionType: "confirm_done", resolvedAt: { not: null } }, select: { entityId: true, resolvedAt: true } }),
    prisma.cardProposal.findMany({ where: { triggerTaskId: { in: ids }, trigger: "task_done" }, select: { triggerTaskId: true, createdAt: true } }),
    prisma.proposal.findMany({ where: { trigger: "task_done", triggerRef: { in: ids.map((id) => `task:${id}`) } }, select: { triggerRef: true, createdAt: true } }),
  ])

  const group = <T,>(list: T[], key: (x: T) => string | null | undefined) => {
    const m = new Map<string, T[]>()
    for (const x of list) { const k = key(x); if (!k) continue; const a = m.get(k) ?? []; a.push(x); m.set(k, a) }
    return m
  }
  const evBy = group(events, (e) => e.taskId)
  const logBy = group(logs, (l) => l.entityId)
  const noticeBy = group(notices, (n) => n.entityId)
  const confirmBy = group(confirms, (n) => n.entityId)
  const cardBy = group(cardProps, (c) => c.triggerTaskId)
  const propBy = group(props, (p) => p.triggerRef?.slice(5))

  const meta = (l: { metadata: unknown }) => (l.metadata ?? {}) as { status?: string; backfill?: string }
  const filled: Row[] = []
  const missed = new Map<Miss, number>()
  const bySource = new Map<Source, number>()
  let disagree = 0

  for (const t of tasks) {
    const ev = evBy.get(t.id) ?? []
    const statusEv = ev.filter((e) => e.field === "status")
    const lastEv = statusEv.at(-1)
    const updates = (logBy.get(t.id) ?? []).filter((l) => l.action === "task.updated" && meta(l).status)
    const bulk = updates.filter((l) => meta(l).backfill)
    const normal = updates.filter((l) => !meta(l).backfill)

    // 마지막으로 완료가 풀린 때 — 이보다 앞선 완료 흔적은 지금의 완료가 아니다
    const undone = [
      ...statusEv.filter((e) => e.after !== "DONE").map((e) => e.createdAt),
      ...normal.filter((l) => meta(l).status !== "DONE").map((l) => l.createdAt),
    ].sort((a, b) => a.getTime() - b.getTime()).at(-1)
    const after = (d: Date) => !undone || d > undone
    const latest = (ds: Date[]) => ds.filter(after).sort((a, b) => a.getTime() - b.getTime()).at(-1)

    const candidates: [Source, Date | undefined][] = []
    // 1) 상태 변경 이력
    candidates.push(["event", lastEv && lastEv.after === "DONE" ? lastEv.createdAt : undefined])
    // 2) 활동 기록 — 완료 아니던 기록 뒤의 첫 완료 기록
    let act: Date | undefined
    const lastNot = normal.map((l) => meta(l).status !== "DONE").lastIndexOf(true)
    const firstDone = normal.slice(lastNot + 1).find((l) => meta(l).status === "DONE")
    const lastBulk = bulk.at(-1)?.createdAt
    if (firstDone && (!lastBulk || firstDone.createdAt > lastBulk)) {
      if (lastNot >= 0 || !t.sourceId) act = firstDone.createdAt
    }
    candidates.push(["activity", act])
    // 3) 「업무 완료」 알림
    candidates.push(["notice_done", latest((noticeBy.get(t.id) ?? []).map((n) => n.createdAt))])
    // 4) 완료 확인 처리 — 일괄 완료가 같은 때 한꺼번에 처리한 것은 뺀다
    const nearBulk = (d: Date) => bulk.some((l) => Math.abs(l.createdAt.getTime() - d.getTime()) < HOUR)
    candidates.push(["confirm_done", latest((confirmBy.get(t.id) ?? []).map((n) => n.resolvedAt!).filter((d) => !nearBulk(d)))])
    // 5) 완료 뒤 부르는 제안
    candidates.push(["proposal", latest([...(cardBy.get(t.id) ?? []), ...(propBy.get(t.id) ?? [])].map((p) => p.createdAt).filter((d) => !nearBulk(d)))])

    const hit = candidates.find(([, d]) => d && after(d)) as [Source, Date] | undefined
    if (hit) {
      filled.push({ id: t.id, at: hit[1].toISOString(), source: hit[0] })
      bySource.set(hit[0], (bySource.get(hit[0]) ?? 0) + 1)
      // 다른 기록과 5분 넘게 어긋나면 센다(맞는지 보는 눈금)
      if (candidates.some(([s, d]) => s !== hit[0] && d && after(d) && Math.abs(d.getTime() - hit[1].getTime()) > 5 * 60 * 1000)) disagree++
      continue
    }
    const createdDone = ev.some((e) => e.field === "created" && (e.after as { status?: string } | null)?.status === "DONE")
    const why: Miss = bulk.length ? "kakao_bulk" : createdDone || t.sourceId ? "imported_done" : "no_record"
    missed.set(why, (missed.get(why) ?? 0) + 1)
  }

  const nMiss = [...missed.values()].reduce((a, b) => a + b, 0)
  console.log(`채울 수 ${filled.length}건 · 못 채울 수 ${nMiss}건`)
  console.log("  근거별:", Object.fromEntries(bySource))
  console.log("  못 채운 까닭:", Object.fromEntries(missed), "(kakao_bulk = 9/8 카톡 일괄 완료 · imported_done = 이식 때 완료로 들어온 것 · no_record = 기록 없음)")
  console.log(`  다른 기록과 5분 넘게 어긋난 것 ${disagree}건`)
  if (dry) return

  writeFileSync(out, JSON.stringify(filled, null, 2))
  console.log("채운 목록:", out)
  let n = 0
  for (const r of filled) {
    // 그새 사람이 완료 시각을 적었거나 완료를 풀었으면 건드리지 않는다
    n += (await prisma.task.updateMany({ where: { id: r.id, status: "DONE", completedAt: null }, data: { completedAt: new Date(r.at) } })).count
  }
  console.log(`적용 ${n}건`)
}

await main().finally(() => prisma.$disconnect())
