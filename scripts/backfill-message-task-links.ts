// 메시지–업무 연결표 백필 — 지금 taskId 가 있는 글을 주 연결(primary) 행으로 (2026-12-15 설계서 §4).
//
//   npx tsx scripts/backfill-message-task-links.ts                       로컬, 셀 것만 찍는다
//   npx tsx scripts/backfill-message-task-links.ts --apply               로컬에 쓴다
//   npx tsx scripts/backfill-message-task-links.ts --target prod         운영, 읽기 전용 연결로 세기만
//
// 운영 쓰기는 이 스크립트로 하지 않는다(2026-12-15 brief 「데이터 메우기는 dry 기록만」) — --target prod 와 --apply 를 함께 주면 멈춘다.
// source: 카톡 이식 글(sourceId kakao:…)은 import, 나머지는 post. 이미 있는 행은 건드리지 않는다(멱등).
import "dotenv/config"
import { existsSync, readFileSync } from "fs"

const args = process.argv.slice(2)
const flag = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined }
const target = flag("--target") ?? "local"
const apply = args.includes("--apply")

if (target === "prod") {
  if (apply) throw new Error("운영에는 쓰지 않는다 — 운영은 세기만(--apply 없이)")
  const envFile = ".env.production.local"
  if (!existsSync(envFile)) throw new Error(`${envFile} 없음`)
  const env = Object.fromEntries(
    readFileSync(envFile, "utf-8").split("\n").filter((l) => l.includes("=") && !l.startsWith("#"))
      .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, "")] }),
  )
  const url = env.POSTGRES_URL_NON_POOLING ?? env.DATABASE_URL_UNPOOLED
  if (!url?.includes("neon.tech")) throw new Error("프로덕션 DB 주소가 아니다")
  // 연결 전체를 읽기 전용으로 — 쓰기 문장은 DB 가 거절한다
  process.env.DATABASE_URL = `${url}${url.includes("?") ? "&" : "?"}options=${encodeURIComponent("-c default_transaction_read_only=on")}`
} else if (!(process.env.DATABASE_URL ?? "").includes("localhost")) {
  throw new Error("로컬 대상인데 DATABASE_URL 이 localhost 가 아니다")
}

const { prisma } = await import("../lib/db")

const COUNT = `
  SELECT
    count(*)::int AS "withTask",
    count(*) FILTER (WHERE m."sourceId" LIKE 'kakao:%')::int AS "imported",
    count(l."messageId")::int AS "already"
  FROM "ChatMessage" m
  LEFT JOIN "ChatMessageTask" l ON l."messageId" = m.id AND l."taskId" = m."taskId"
  WHERE m."taskId" IS NOT NULL`

const INSERT = `
  INSERT INTO "ChatMessageTask" ("messageId", "taskId", "primary", "source", "createdAt")
  SELECT m.id, m."taskId", true, CASE WHEN m."sourceId" LIKE 'kakao:%' THEN 'import' ELSE 'post' END, m."createdAt"
  FROM "ChatMessage" m
  WHERE m."taskId" IS NOT NULL
  ON CONFLICT ("messageId", "taskId") DO NOTHING`

async function main() {
  const [c] = await prisma.$queryRawUnsafe<{ withTask: number; imported: number; already: number }[]>(COUNT)
  console.log(`대상 ${target}${apply ? "" : " — 세기만 (--apply 없음)"}`)
  console.log(`taskId 있는 글 ${c.withTask} (카톡 이식 ${c.imported}) · 이미 연결표에 ${c.already} · 넣을 것 ${c.withTask - c.already}`)
  if (!apply) return
  const n = await prisma.$executeRawUnsafe(INSERT)
  console.log(`넣음 ${n}`)
}

main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
