/**
 * 질문 경로 도구 고르기의 단계별 시간 — 참고값(이 컴퓨터 → Neon · Gemini. 운영 함수(icn1)와 지역이 다르다).
 *
 *   DATABASE_URL=<운영 풀러 주소> GEMINI_API_KEY=… pnpm tsx scripts/measure-ask-select.mts [회수]
 *
 * DB 는 READ ONLY 트랜잭션으로 읽기만 한다(사용량 집계 · 도구 벡터). 사용량 기록(쓰기)은 재지 않는다.
 * Gemini 는 질문 임베딩 한 번씩만 부른다(사용량 기록 없이 — 토큰 몇 개).
 */
import "dotenv/config"
import { prisma } from "@/lib/db"
import { currentGeminiUsageWindow } from "@/lib/gemini-usage"
import { rankTools } from "@/lib/ask-tools"

const N = Number(process.argv[2] ?? 5)
const KEY = process.env.GEMINI_API_KEY!
const URL = "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents"
const QS = ["올해 받은 수상 정리해줘", "VIVOFRAME 상표 출원 어디까지 갔어?", "이번 주 일정 알려줘", "견적 보낸 기관 목록"]

const t = async <T,>(f: () => Promise<T>): Promise<[T, number]> => {
  const s = performance.now()
  const r = await f()
  return [r, Math.round(performance.now() - s)]
}

async function embed(q: string) {
  const res = await fetch(`${URL}?key=${KEY}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requests: [{ model: "models/gemini-embedding-001", content: { parts: [{ text: q }] }, taskType: "RETRIEVAL_QUERY", outputDimensionality: 768 }] }),
  })
  if (!res.ok) throw new Error(`embed ${res.status}`)
  return ((await res.json()).embeddings[0].values as number[])
}

const ro = <T,>(f: (tx: typeof prisma) => Promise<T>) =>
  prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY")
    return f(tx as unknown as typeof prisma)
  }, { timeout: 60_000, maxWait: 60_000 })

const rows: Record<string, number>[] = []
for (let i = 0; i < N; i++) {
  const q = QS[i % QS.length]
  const [, usage] = await t(() => ro((tx) => tx.geminiUsage.aggregate({ where: { createdAt: { gte: currentGeminiUsageWindow() } }, _sum: { totalTokens: true }, _count: true })))
  const [qv, embedMs] = await t(() => embed(q))
  const [text, loadText] = await t(() => ro((tx) => tx.$queryRaw<{ sourceId: string; v: string }[]>`SELECT "sourceId", "embedding"::text AS v FROM "EmbeddingChunk" WHERE "source" = 'OBJECT'::"EmbeddingSource" AND "typeKey" = 'tool' AND "embedding" IS NOT NULL`))
  const [vecs, parse] = await t(async () => new Map(text.map((r) => [r.sourceId.slice(5), JSON.parse(r.v) as number[]])))
  const [, loadArr] = await t(() => ro((tx) => tx.$queryRaw<{ sourceId: string; v: number[] }[]>`SELECT "sourceId", "embedding"::real[] AS v FROM "EmbeddingChunk" WHERE "source" = 'OBJECT'::"EmbeddingSource" AND "typeKey" = 'tool' AND "embedding" IS NOT NULL`))
  const [, hashOnly] = await t(() => ro((tx) => tx.$queryRaw`SELECT "sourceId", "contentHash" FROM "EmbeddingChunk" WHERE "source" = 'OBJECT'::"EmbeddingSource" AND "typeKey" = 'tool'`))
  const [, rank] = await t(async () => rankTools(qv, vecs, [...vecs.keys()]))
  rows.push({ 회차: i + 1, 도구: text.length, 사용량확인: usage, 질문임베딩: embedMs, 벡터읽기_text: loadText, JSON파싱: parse, 벡터읽기_real배열: loadArr, 해시만읽기: hashOnly, 순위: rank })
}
console.table(rows)
await prisma.$disconnect()
