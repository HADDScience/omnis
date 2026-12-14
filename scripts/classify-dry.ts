// 옴니스 코어 분류(P8) 건식 — 제안을 만들지 않고 결과만 본다.
//   pnpm tsx scripts/classify-dry.ts [--days 7] [--out <json>] [--log]
//
// 글을 읽는 곳: CLASSIFY_READ_URL 이 있으면 그 DB 를 READ ONLY 트랜잭션 한 번으로 읽는다(운영 읽기용).
//   없으면 DATABASE_URL. 로컬 스냅숏은 채팅 본문을 가린다(scripts/mask-snapshot.sql) — 분류 결과를 보려면 원문이 필요하다.
// 쓰는 곳: DATABASE_URL — Gemini 사용량(AiUsage feature classify)과 --log 의 실행 기록. 운영(neon.tech)이면 멈춘다.
import { writeFileSync } from "node:fs"
import { PrismaClient } from "../generated/prisma/client"
import { prisma } from "../lib/db"
import { flagEnv } from "../lib/flags"
import { classifyConfig } from "../lib/objects/classify/config"
import { classify } from "../lib/objects/classify/pipeline"
import { geminiCaller } from "../lib/objects/classify"
import { loadClassifyInput } from "../lib/objects/classify/source"
import { newRunId, recordClassifyDay, writeRunLog } from "../lib/objects/classify/store"

const arg = (k: string) => {
  const i = process.argv.indexOf(k)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function main() {
  if (/neon\.tech/.test(process.env.DATABASE_URL ?? "")) throw new Error("DATABASE_URL 이 운영(neon.tech)이다 — 건식은 사용량 · 기록을 로컬에만 쓴다")
  const days = Number(arg("--days") ?? 7)
  const now = new Date()
  // 원천 · 모델 스위치는 운영과 같은 곳(Global Config → 환경변수)에서. GLOBAL_CONFIG 가 없으면 환경변수 그대로
  const cfg = { ...classifyConfig(await flagEnv()), mode: "dry" as const }
  const readUrl = process.env.CLASSIFY_READ_URL
  const read = readUrl ? new PrismaClient({ datasourceUrl: readUrl }) : prisma
  const t0 = Date.now()
  const input = await read.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY")
      return loadClassifyInput(tx, { since: new Date(now.getTime() - days * 86_400_000), until: now, now, lookbackDays: days, sources: cfg.sources })
    },
    { timeout: 120_000, maxWait: 30_000 }
  )
  if (readUrl) await read.$disconnect()
  console.log(`읽기 ${((Date.now() - t0) / 1000).toFixed(1)}초 — 글 ${input.msgs.length} · 연혁 ${input.records.length} · 제안 ${input.proposals.length} · 근거로 쓴 글 ${input.used.size} · 비밀 표시 ${input.secrets.length}`)

  const res = await classify(input, cfg, geminiCaller(cfg), { mode: "dry", now })
  const { actions, ...rest } = res
  const summary = {
    ...rest,
    seen: res.seen.length,
    models: { pick: cfg.pickModel, fill: cfg.fillModel, thinking: cfg.thinking },
    readFrom: readUrl ? "CLASSIFY_READ_URL(READ ONLY)" : "DATABASE_URL",
    days,
    actions: actions.map((a) => ({
      title: a.title,
      payload: a.payload,
      reason: a.reason,
      confidence: a.confidence,
      supersede: a.supersede.length,
      evidence: a.evidence.map((e) => ({ field: e.fieldKey, quote: e.quote, visibility: e.visibility })),
    })),
  }
  // 글 단위 표본 — 단계 A 를 지난 글을 고르게 n 개(단계 B 가 짚은 글은 먼저). 각 글이 어떻게 됐는지
  const n = Number(arg("--sample") ?? 10)
  const kept = input.msgs.filter((m) => !(res.dropped && input.seen.has(m.id)))
  const cited = new Map(res.samples.flatMap((s) => s.messageIds.map((id) => [id, s] as const)))
  const aIds = new Set(res.seen)
  const pool = kept.filter((m) => aIds.has(m.id) && m.content.replace(/\s/g, "").length >= cfg.minChars && !m.content.startsWith("__"))
  const picked = [...pool.filter((m) => cited.has(m.id)), ...pool.filter((m) => !cited.has(m.id)).filter((_, i, a) => i % Math.max(1, Math.floor(a.length / n)) === 0)].slice(0, n)
  const messageSamples = picked.map((m) => ({
    at: m.at.toISOString(),
    task: m.task,
    text: m.content.replace(/\s+/g, " ").slice(0, 90),
    outcome: cited.get(m.id)?.outcome ?? "none",
    title: cited.get(m.id)?.title ?? null,
  }))
  ;(summary as Record<string, unknown>).messageSamples = messageSamples
  const out = arg("--out")
  if (out) {
    writeFileSync(out, JSON.stringify(summary, null, 2), { mode: 0o600 })
    console.log(`결과 ${out}`)
  }
  if (process.argv.includes("--log")) {
    const runId = newRunId()
    await writeRunLog(runId, res, null, "dry_script", input.outside)
    console.log(`실행 기록 ${runId}`, await recordClassifyDay(now))
  }
  console.log(JSON.stringify({ messages: res.messages, kept: res.kept, dropped: res.dropped, batches: res.batches, calls: res.calls, tokens: res.tokens, costKrw: res.costKrw, pickCandidates: res.pickCandidates, pickBad: res.pickBad, outcomes: res.outcomes, fields: res.fields, ms: res.ms, stopped: res.stopped }, null, 1))
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
