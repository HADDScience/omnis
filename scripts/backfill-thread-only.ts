// 업무방에서 처음 쓴 옛 글에 threadOnly 표시를 채운다 (2026-12-17, ChatMessage.threadOnly).
//
//   npx tsx scripts/backfill-thread-only.ts                       로컬, 바꿀 것만 센다
//   npx tsx scripts/backfill-thread-only.ts --apply               로컬에 쓴다
//   npx tsx scripts/backfill-thread-only.ts --target prod [--apply]
//
// 옛 글에는 「어디서 썼나」 가 남아 있지 않다. 그래서 전사방에서 쓴 뒤 업무에 이어진 글을 모두 빼고 남는 것만 고른다.
//   사람 글: 전사방(COMPANY) · taskId 있음 · NORMAL · 시스템 계정 아님 · 지우지 않음 이면서
//     - 카톡 이식이 아니다(sourceId kakao:)
//     - 전사방 글로 업무를 만든 것이 아니다(isTaskInstruction)
//     - 본문에 그 업무의 #슬러그 가 없다(전사방 #슬러그 글 · MCP task 글은 슬러그가 붙는다)
//     - 업무 만들기 명령 글이 아니다(5초 안에 같은 사람 · 같은 업무의 TASK_CREATED 카드가 따라온다)
//     - 분류 · 사람이 이은 연결(ChatMessageTask)이 없다 — 있으면 전사방 글을 업무에 이은 것이다
//   🤖 결과 글: 위 사람 글 바로 뒤(2분 안) 같은 업무의 시스템 글(재구성 · 완료 확인 · 실패 안내) 중,
//     그 사이에 같은 업무의 다른 사람 글이 없는 것 — 그 사람 글의 재구성 결과다
// 이 스크립트는 threadOnly 한 칸만 바꾼다. 본문 · 업무 연결 · changedAt 은 그대로다.
import "dotenv/config"
import { existsSync, readFileSync } from "fs"

const args = process.argv.slice(2)
const flag = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined }
const target = flag("--target") ?? "local"
const apply = args.includes("--apply")

if (target === "prod") {
  const envFile = ".env.production.local"
  if (!existsSync(envFile)) throw new Error(`${envFile} 없음`)
  const env = Object.fromEntries(
    readFileSync(envFile, "utf-8").split("\n").filter((l) => l.includes("=") && !l.startsWith("#"))
      .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, "")] }),
  )
  if (!env.POSTGRES_URL_NON_POOLING?.includes("neon.tech")) throw new Error("프로덕션 DB 주소가 아니다")
  process.env.DATABASE_URL = env.POSTGRES_URL_NON_POOLING
} else if (!(process.env.DATABASE_URL ?? "").includes("localhost")) {
  throw new Error("로컬 DB(localhost)가 아니다 — 운영은 --target prod")
}

const { PrismaClient } = await import("../generated/prisma/client")
const prisma = new PrismaClient()

/** 업무방에서 처음 쓴 사람 글 */
const HUMAN = `
  SELECT m.id, m."taskId", m."createdAt"
    FROM "ChatMessage" m
    JOIN "ChatRoom" r ON r.id = m."roomId" AND r.kind = 'COMPANY'
    JOIN "Task" t ON t.id = m."taskId"
   WHERE m."taskId" IS NOT NULL AND m.kind = 'NORMAL' AND m."deletedAt" IS NULL AND NOT m."threadOnly"
     AND m."authorId" <> 'system'
     AND (m."sourceId" IS NULL OR m."sourceId" NOT LIKE 'kakao:%')
     AND NOT m."isTaskInstruction"
     AND position('#' || t.slug in m.content) = 0
     AND NOT EXISTS (SELECT 1 FROM "ChatMessage" c WHERE c."roomId" = m."roomId" AND c.kind = 'TASK_CREATED'
                       AND c."taskId" = m."taskId" AND c."authorId" = m."authorId"
                       AND c."createdAt" BETWEEN m."createdAt" AND m."createdAt" + interval '5 seconds')
     AND NOT EXISTS (SELECT 1 FROM "ChatMessageTask" l WHERE l."messageId" = m.id)`

async function main() {
  const humans = await prisma.$queryRawUnsafe<{ id: string; taskId: string; createdAt: Date }[]>(HUMAN)
  const humanIds = humans.map((h) => h.id)
  // 결과 글 — 사람 글 뒤 2분 안, 그 사이 같은 업무의 다른 사람 글이 없는 시스템 글
  const systems = humanIds.length === 0 ? [] : await prisma.$queryRawUnsafe<{ id: string }[]>(`
    SELECT s.id
      FROM "ChatMessage" s
      JOIN "ChatMessage" h ON h.id = ANY($1::text[]) AND h."taskId" = s."taskId"
     WHERE s."authorId" = 'system' AND s."deletedAt" IS NULL AND NOT s."threadOnly" AND s."roomId" = h."roomId"
       AND s."createdAt" > h."createdAt" AND s."createdAt" <= h."createdAt" + interval '2 minutes'
       AND NOT EXISTS (SELECT 1 FROM "ChatMessage" o WHERE o."taskId" = s."taskId" AND o."authorId" <> 'system'
                         AND o.id <> h.id AND o."createdAt" > h."createdAt" AND o."createdAt" < s."createdAt")`, humanIds)
  const systemIds = [...new Set(systems.map((s) => s.id))]
  const byMonth = new Map<string, number>()
  for (const h of humans) {
    const k = h.createdAt.toISOString().slice(0, 7)
    byMonth.set(k, (byMonth.get(k) ?? 0) + 1)
  }
  console.log(`대상 ${target} — 사람 글 ${humanIds.length}건 · 🤖 결과 글 ${systemIds.length}건 · 업무 ${new Set(humans.map((h) => h.taskId)).size}개`)
  console.log(`  달별 사람 글: ${[...byMonth].map(([k, n]) => `${k} ${n}`).join(" · ") || "-"}`)
  if (!apply) {
    console.log("  건식 — 쓰지 않았다. --apply 로 쓴다")
    return
  }
  const ids = [...humanIds, ...systemIds]
  const r = await prisma.chatMessage.updateMany({ where: { id: { in: ids }, threadOnly: false }, data: { threadOnly: true } })
  console.log(`  threadOnly=true ${r.count}건`)
}

await main().finally(() => prisma.$disconnect())
