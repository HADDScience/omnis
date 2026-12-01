// 지원자 AI 요약 백필 — 요약이 없는 지원서(접수 끝 · 파기 전)에 한 번씩 만든다 (2026-12-01, plans/2026-12-01-hr-ai-summary.md).
//
//   npx tsx --tsconfig ./tsconfig.json scripts/backfill-hr-summary.ts                 대상만 찍는다(모델을 부르지 않는다)
//   npx tsx --tsconfig ./tsconfig.json scripts/backfill-hr-summary.ts --apply         만든다 — 건당 모델 호출 1회(AI 비용 · aiUsage 에 남는다)
//   ... --job <slug>                                                                  공고 하나만
//
// 대상 DB 는 DATABASE_URL 이다. 운영에 돌리려면 마이그레이션(20261201130000_job_application_summary)이 먼저 있어야 한다.
// NAS(채용 폴더)와 모델 키(OPENAI_API_KEY 등)가 필요하다. 지원서 내용 · 요약은 찍지 않는다(접수 번호 · 결과만).
import "dotenv/config"
import { prisma } from "@/lib/db"
import { generateApplicationSummary } from "@/lib/hr/summary-server"

const args = process.argv.slice(2)
const apply = args.includes("--apply")
const job = (() => { const i = args.indexOf("--job"); return i >= 0 ? args[i + 1] : undefined })()

async function main() {
  const rows = await prisma.jobApplication.findMany({
    where: { stage: { not: "RECEIVING" }, purgedAt: null, code: { not: null }, aiSummary: null, ...(job ? { jobSlug: job } : {}) },
    orderBy: { receivedAt: "asc" },
    select: { id: true, code: true, jobSlug: true },
  })
  console.log(`대상 ${rows.length}건${apply ? "" : " (--apply 없이 찍기만)"}`)
  for (const r of rows) {
    if (!apply) {
      console.log(r.code, r.jobSlug)
      continue
    }
    const out = await generateApplicationSummary(r.id, null)
    console.log(r.code, out.ok ? "만듦" : `실패 — ${out.error}`)
  }
}

main().finally(() => prisma.$disconnect())
