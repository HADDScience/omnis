/**
 * 옛 제안 표(RecordProposal · CardProposal)의 PENDING 을 옴니스 코어 Proposal 로 옮긴다 — P7, 결정 Q1 (b).
 *
 *   pnpm tsx scripts/migrate-legacy-proposals.ts              # 건식: 옮길 것 · 근거 · 못 찾은 인용만 센다. 쓰지 않는다
 *   pnpm tsx scripts/migrate-legacy-proposals.ts --apply      # 한 트랜잭션으로 옮긴다. 다시 돌려도 이미 옮긴 것은 건너뛴다(legacyRef)
 *   pnpm tsx scripts/migrate-legacy-proposals.ts --rollback   # 옮긴 것 중 아직 확인 대기인 것만 지운다(근거 포함). 판단된 것은 남기고 알린다
 *
 * 운영(Neon)을 가리키면 --prod 를 함께 줘야 쓴다. 운영 실행은 작업지시자 승인 뒤, 배포 절차에서 objects:sync 다음에.
 * 유형 record · card 가 DB 에 있어야 한다(pnpm run objects:sync -- --apply). 옛 표의 행은 고치지 않는다.
 * 변환 규칙: lib/objects/legacy-proposals.ts(시험 lib/objects/legacy-proposals.test.ts)
 */
import "dotenv/config"
import { prisma } from "@/lib/db"
import { createProposal, typeVersion, type NewProposal } from "@/lib/objects/proposal-store"
import {
  cardToProposal,
  legacyEvidence,
  legacyMessageIds,
  recordToProposal,
  type MappedEvidence,
  type SourceMessage,
} from "@/lib/objects/legacy-proposals"

const APPLY = process.argv.includes("--apply")
const ROLLBACK = process.argv.includes("--rollback")
const PROD_OK = process.argv.includes("--prod")

function target(): { host: string; db: string; prod: boolean } {
  const url = process.env.DATABASE_URL ?? ""
  const m = /@([^/:?]+)(?::\d+)?\/([^?]+)/.exec(url)
  const host = m?.[1] ?? "(알 수 없음)"
  return { host, db: m?.[2] ?? "", prod: host.endsWith("neon.tech") }
}

async function sourceMessages(ids: string[]): Promise<Map<string, SourceMessage>> {
  const rows = ids.length
    ? await prisma.chatMessage.findMany({ where: { id: { in: ids } }, select: { id: true, content: true, deletedAt: true, room: { select: { id: true, kind: true } } } })
    : []
  return new Map(rows.map((r) => [r.id, { id: r.id, content: r.content, deleted: !!r.deletedAt, room: r.room }]))
}

interface Plan {
  kind: "record" | "card"
  legacyPending: number
  already: number
  move: NewProposal[]
  noEvidence: string[]
  stale: number
  evidence: number
  quoteMissed: number
  gone: number
}

async function planAll(now: Date): Promise<Plan[]> {
  const [recs, cards, moved] = await Promise.all([
    prisma.recordProposal.findMany({ where: { status: "PENDING" }, orderBy: { createdAt: "asc" } }),
    prisma.cardProposal.findMany({ where: { status: "PENDING" }, orderBy: { createdAt: "asc" } }),
    prisma.proposal.findMany({ where: { legacyRef: { not: null } }, select: { legacyRef: true } }),
  ])
  const done = new Set(moved.map((m) => m.legacyRef!))
  const msgs = await sourceMessages([...recs, ...cards].flatMap((r) => legacyMessageIds(r.sourceRefs)))

  const build = <R extends { id: string; sourceRefs: unknown }>(kind: "record" | "card", rows: R[], map: (r: R, ev: MappedEvidence) => NewProposal | null): Plan => {
    const p: Plan = { kind, legacyPending: rows.length, already: 0, move: [], noEvidence: [], stale: 0, evidence: 0, quoteMissed: 0, gone: 0 }
    for (const r of rows) {
      if (done.has(`${kind}:${r.id}`)) {
        p.already++
        continue
      }
      const ev = legacyEvidence(r.sourceRefs, msgs, now)
      const np = map(r, ev)
      if (!np) {
        p.noEvidence.push(r.id)
        continue
      }
      p.move.push(np)
      p.evidence += np.evidence.length
      p.quoteMissed += ev.quoteMissed
      p.gone += ev.gone
      if (np.status === "stale") p.stale++
    }
    return p
  }
  return [build("record", recs, recordToProposal), build("card", cards, cardToProposal)]
}

function printPlan(plans: Plan[]) {
  for (const p of plans) {
    console.log(
      `${p.kind}: 옛 PENDING ${p.legacyPending} · 이미 옮김 ${p.already} · 옮길 것 ${p.move.length}(낡음 ${p.stale}) · 근거 없음 ${p.noEvidence.length} · 근거 ${p.evidence}행(원문에서 못 찾은 인용 ${p.quoteMissed} · 지워진 글 ${p.gone})`
    )
    for (const id of p.noEvidence) console.log(`  근거 없음 — 옮기지 않는다: ${p.kind}:${id}`)
  }
}

async function main() {
  const t = target()
  console.log(`대상 DB: ${t.host}/${t.db}${t.prod ? " (운영)" : ""} · ${ROLLBACK ? "되돌리기" : APPLY ? "실행" : "건식"}`)
  if ((APPLY || ROLLBACK) && t.prod && !PROD_OK) throw new Error("운영 DB 다 — 작업지시자 승인 뒤 --prod 를 함께 준다")

  if (ROLLBACK) {
    const rows = await prisma.proposal.findMany({ where: { legacyRef: { not: null } }, select: { id: true, legacyRef: true, status: true } })
    const keep = rows.filter((r) => r.status !== "pending" && r.status !== "stale" && r.status !== "superseded")
    const drop = rows.filter((r) => !keep.includes(r))
    for (const k of keep) console.log(`  남김(이미 판단됨 ${k.status}): ${k.legacyRef}`)
    const ids = drop.map((r) => r.id)
    const r = await prisma.$transaction(async (tx) => {
      const ev = await tx.evidence.deleteMany({ where: { proposalId: { in: ids } } })
      const pr = await tx.proposal.deleteMany({ where: { id: { in: ids } } })
      return { ev: ev.count, pr: pr.count }
    })
    console.log(`지움: 제안 ${r.pr} · 근거 ${r.ev}. 남김 ${keep.length}. 옛 표는 그대로라 옛 PENDING 이 다시 이전 대상이 된다`)
    return
  }

  await Promise.all([typeVersion("record"), typeVersion("card")])
  const now = new Date()
  const plans = await planAll(now)
  printPlan(plans)
  if (!APPLY) {
    console.log("건식 — 쓰지 않았다. --apply 로 옮긴다")
    return
  }
  const all = plans.flatMap((p) => p.move)
  await prisma.$transaction(async (tx) => {
    for (const np of all) await createProposal(np, tx)
  }, { timeout: 60_000 })
  // 대조 — 옛 PENDING = 새 표에서 옛 이름을 단 행(근거 없는 것은 빼고)
  for (const p of plans) {
    const n = await prisma.proposal.count({ where: { legacyRef: { startsWith: `${p.kind}:` } } })
    const want = p.legacyPending - p.noEvidence.length
    console.log(`${p.kind}: 옮긴 행 ${n} / 기대 ${want} ${n === want ? "✓" : "✗ 다르다"}`)
  }
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
