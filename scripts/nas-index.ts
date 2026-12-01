/**
 * NAS 이름 색인(NasEntry)을 처음 채운다 — 매일 크론(app/api/cron/daily)과 같은 함수(lib/nas-index.ts crawlNas)를 시간 예산만 크게 준다.
 * 마이그레이션 20261201090000_nas_entry 를 적용한 뒤 한 번 돌린다(그 뒤로는 크론이 가장 오래된 폴더부터 매일 90초씩 고친다).
 *
 * NAS 에는 읽기 요청(PROPFIND)만 보낸다. 쓰는 곳은 옴니스 DB 의 NasEntry 표뿐이다.
 *
 *   npx tsx scripts/nas-index.ts [--minutes 20] [--max-dirs 5000]          # 로컬 DB
 *   npx tsx scripts/nas-index.ts --prod [--minutes 20]                       # 운영 DB(승인 뒤)
 *
 * 끊겨도 된다 — 다시 돌리면 아직 안 연 폴더부터 이어 간다.
 * localhost 가 아닌 DB 에는 `--prod` 를 붙여야 돈다(mydocs/troubleshootings/pr-traps-2026-09.md).
 */
import "dotenv/config"
import { prisma } from "../lib/db"
import { crawlNas } from "../lib/nas-index"

const arg = (name: string) => {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function main() {
  const target = new URL(process.env.DATABASE_URL!)
  console.log(`DB: ${target.hostname}`)
  if (!["localhost", "127.0.0.1"].includes(target.hostname) && !process.argv.includes("--prod")) {
    console.error("localhost 가 아니다. 운영에 돌리려면 --prod 를 붙인다")
    process.exit(1)
  }
  const minutes = Number(arg("--minutes") ?? 20)
  const maxDirs = arg("--max-dirs") ? Number(arg("--max-dirs")) : undefined
  const r = await crawlNas({ budgetMs: minutes * 60_000, maxDirs, batch: 50 })
  console.log(JSON.stringify(r, null, 2))
  if (r.pending > 0) console.log(`아직 안 연 폴더 ${r.pending}개 — 다시 돌리면 이어 간다`)
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
