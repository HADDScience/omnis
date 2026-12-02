/**
 * EmbeddingChunk.typeKey · visibility 채우기(옴니스 코어 P4 칸, P6 에서 「빈 칸만 · 묶음」 으로 바꿨다).
 * 마이그레이션 20261127235200 이 칸만 만들고 비워 둔다. OBJECT 조각(소비기가 만든다)은 처음부터 차 있어 건드리지 않는다.
 *
 *   npx tsx scripts/backfill-embedding-typekey.ts                      # 건식: 묶음마다 채울 건수(쓰지 않는다)
 *   npx tsx scripts/backfill-embedding-typekey.ts --apply [--batch 500] # 묶음마다 한 트랜잭션으로 채운다
 *   운영은 --prod 를 함께 줘야 쓴다(작업지시자 승인 뒤)
 *
 * 빈 칸만 채운다 — 「채우지 않은 행」 은 typeKey 가 빈 행이다. 그 행의 typeKey 를 채우고, visibility 는 비어 있을 때만 채운다
 * (이미 범위가 적힌 행은 그대로 둔다). 이미 채운 행은 고르지 않으므로 다시 돌려도 된다(두 번째는 0건).
 * 묶음: 원천마다 typeKey 가 빈 행을 id 순으로 --batch 개(기본 500)씩 골라 그 묶음만 한 트랜잭션으로 고친다.
 *
 * typeKey: OMNIS_CARD → card · TASK → task · WEEKLY_REPORT → weekly_report · CHAT_MESSAGE → chat_message ·
 *          PHOTO → photo(원천 키, 등록 유형 아님) · IP_CASE → sourceId 앞머리(trademark · patent, 그 밖은 ip_case)
 * visibility(계획 §2-4):
 *   - CHAT_MESSAGE: 그 글의 방이 전사방(COMPANY)이 아니면 [room:<방 id>]. 글이 사라진 조각은 [internal](방을 몰라 좁게)
 *   - PHOTO: 사진이 붙은 글의 방, 같은 규칙. 글이 없으면(업무 첨부 등) 빈 배열
 *   - IP_CASE: [group:ip]
 *   - 업무 · 지식 카드 · 주간보고: 빈 배열(전사 공개)
 * 계획: mydocs/plans/2026-11-27-ontology-phase1.md §6-3
 */
import "dotenv/config"
import { prisma } from "@/lib/db"

const APPLY = process.argv.includes("--apply")
const PROD_OK = process.argv.includes("--prod")
const batchArg = process.argv.indexOf("--batch")
const BATCH = batchArg > 0 ? Math.max(1, Number(process.argv[batchArg + 1]) || 500) : 500

const host = /@([^/:?]+)/.exec(process.env.DATABASE_URL ?? "")?.[1] ?? "(알 수 없음)"
const prod = host.endsWith("neon.tech")

/** 원천마다: 고를 행(typeKey 가 빈 행, id 순 B 개)을 받아 고치는 UPDATE. $1 = 묶음 크기 */
const pick = (source: string) => `SELECT "id" FROM "EmbeddingChunk" WHERE "source" = '${source}' AND "typeKey" IS NULL ORDER BY "id" LIMIT $1`
const keepVis = (computed: string) => `CASE WHEN cardinality(e."visibility") = 0 THEN ${computed} ELSE e."visibility" END`

const STEPS: { source: string; sql: string }[] = [
  ...(["OMNIS_CARD:card", "TASK:task", "WEEKLY_REPORT:weekly_report"] as const).map((x) => {
    const [source, key] = x.split(":")
    return { source, sql: `UPDATE "EmbeddingChunk" e SET "typeKey" = '${key}' WHERE e."id" IN (${pick(source)})` }
  }),
  {
    source: "IP_CASE",
    sql: `UPDATE "EmbeddingChunk" e SET
            "typeKey" = CASE WHEN split_part(e."sourceId", ':', 1) IN ('trademark', 'patent') THEN split_part(e."sourceId", ':', 1) ELSE 'ip_case' END,
            "visibility" = ${keepVis(`ARRAY['group:ip']::text[]`)}
          WHERE e."id" IN (${pick("IP_CASE")})`,
  },
  {
    source: "CHAT_MESSAGE",
    sql: `UPDATE "EmbeddingChunk" e SET "typeKey" = 'chat_message',
            "visibility" = ${keepVis(`COALESCE(
              (SELECT CASE WHEN r."kind" = 'COMPANY' THEN ARRAY[]::text[] ELSE ARRAY['room:' || r."id"]::text[] END
                 FROM "ChatMessage" m JOIN "ChatRoom" r ON r."id" = m."roomId" WHERE m."id" = e."sourceId"),
              ARRAY['internal']::text[])`)}
          WHERE e."id" IN (${pick("CHAT_MESSAGE")})`,
  },
  {
    source: "PHOTO",
    sql: `UPDATE "EmbeddingChunk" e SET "typeKey" = 'photo',
            "visibility" = ${keepVis(`COALESCE(
              (SELECT CASE WHEN r."kind" = 'COMPANY' THEN ARRAY[]::text[] ELSE ARRAY['room:' || r."id"]::text[] END
                 FROM "File" f JOIN "ChatMessage" m ON m."id" = f."messageId" JOIN "ChatRoom" r ON r."id" = m."roomId" WHERE f."id" = e."sourceId"),
              ARRAY[]::text[])`)}
          WHERE e."id" IN (${pick("PHOTO")})`,
  },
]

const ROLLBACK = new Error("건식 — 되돌린다")

/** 한 묶음 — 고친 행 수. 건식은 같은 문장을 돌리고 되돌린다(센 건수와 쓰는 건수가 어긋나지 않게) */
async function runBatch(sql: string, dry: boolean): Promise<number> {
  let n = 0
  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '5s'")
        n = await tx.$executeRawUnsafe(sql, BATCH)
        if (dry) throw ROLLBACK
      },
      { timeout: 60_000, maxWait: 10_000 }
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  return n
}

async function main() {
  console.log(`대상 DB: ${host}${prod ? " (운영)" : ""} · ${APPLY ? "쓰기" : "건식"} · 묶음 ${BATCH}`)
  if (APPLY && prod && !PROD_OK) {
    console.error("운영(Neon)이다. 작업지시자 승인 뒤 --prod 를 함께 줘야 쓴다. 중단.")
    process.exit(1)
  }
  const nulls = async () =>
    prisma.$queryRawUnsafe<{ source: string; n: number }[]>(`SELECT "source"::text AS source, count(*)::int n FROM "EmbeddingChunk" WHERE "typeKey" IS NULL GROUP BY 1 ORDER BY 1`)
  const before = await nulls()
  console.log(`typeKey 빈 행: ${before.map((r) => `${r.source} ${r.n}`).join(" · ") || "0"}`)

  let total = 0
  for (const s of STEPS) {
    const want = before.find((r) => r.source === s.source)?.n ?? 0
    if (!want) continue
    if (!APPLY) {
      // 건식은 첫 묶음만 돌려 본다(문장이 맞는지 · 묶음 크기만큼 고르는지)
      const n = await runBatch(s.sql, true)
      console.log(`  ${s.source}: 빈 행 ${want} · 첫 묶음 ${n}건(되돌림) · 묶음 ${Math.ceil(want / BATCH)}번 예정`)
      continue
    }
    let done = 0, batches = 0
    const t0 = Date.now()
    for (;;) {
      const n = await runBatch(s.sql, false)
      if (!n) break
      done += n
      batches++
      if (batches % 5 === 0) console.log(`    ${s.source}: ${done}/${want}`)
    }
    total += done
    console.log(`  ${s.source}: ${done}건 · 묶음 ${batches}번 · ${((Date.now() - t0) / 1000).toFixed(1)}초`)
  }
  console.log(APPLY ? `썼다 · 합계 ${total}건` : "건식 — 쓰지 않았다")
  const after = await nulls()
  console.log(`typeKey 빈 행(뒤): ${after.map((r) => `${r.source} ${r.n}`).join(" · ") || "0"}`)
  const sum = await prisma.$queryRawUnsafe<{ source: string; n: number; typed: number; scoped: number }[]>(
    `SELECT "source"::text AS source, count(*)::int n, count("typeKey")::int typed, count(*) FILTER (WHERE cardinality("visibility") > 0)::int scoped
       FROM "EmbeddingChunk" GROUP BY 1 ORDER BY 1`
  )
  for (const r of sum) console.log(`  ${r.source}: ${r.n} · typeKey ${r.typed} · 범위 있음 ${r.scoped}`)
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
