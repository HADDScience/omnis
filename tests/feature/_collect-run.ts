// e2e 도우미 — 글마다 처리(C2)를 가짜 모델로 돌린다(Gemini 를 부르지 않는다). 결과는 JSON 한 줄.
// 분류 코드는 next/server 를 부르는 모듈을 거쳐 Playwright 안에서 바로 불러올 수 없어, 시험이 tsx 로 따로 띄운다.
//   npx tsx tests/feature/_collect-run.ts collect --id <글> --times 5 --tag <표시>
//   npx tsx tests/feature/_collect-run.ts nightly --since <ISO>
import { prisma } from "../../lib/db"
import { collectMessage } from "../../lib/objects/collect"
import type { Caller } from "../../lib/objects/classify/pipeline"
import { loadClassifyInput } from "../../lib/objects/classify/source"

const arg = (k: string) => {
  const i = process.argv.indexOf(k)
  return i >= 0 ? process.argv[i + 1] : undefined
}

/** 가짜 모델 — 표시가 든 줄을 모두 묶어 연혁 후보 하나. 표시가 없으면 후보 없음 */
const fake =
  (tag: string): Caller =>
  async (stage, prompt) => {
    const base = { finishReason: "STOP", inputTokens: 0, outputTokens: 0, costKrw: 0 }
    const lines = prompt.split("## 대화\n")[1].split("\n## 칸")[0].split("\n")
    const nos = lines.flatMap((l, i) => (l.includes(tag) ? [i + 1] : []))
    if (stage === "pick") {
      const candidates = nos.length ? [{ reason: "참석", typeKey: "record", op: "create", messageIds: nos, title: `시험 포럼 참석 ${tag}`, confidence: 0.8 }] : []
      return { ...base, text: JSON.stringify({ candidates, prompt: prompt.includes("## 이번 글") }) }
    }
    const n = nos[0]
    return {
      ...base,
      text: JSON.stringify({ grade: "general", confidential: false, reason: "참석", fields: { title: { value: `시험 포럼 참석 ${tag}`, n, quote: tag }, kind: { value: "FORUM", n, quote: tag } } }),
    }
  }

async function main() {
  if (/neon\.tech/.test(process.env.DATABASE_URL ?? "")) throw new Error("운영 DB 에는 돌리지 않는다")
  const env = { ...process.env, OMNIS_COLLECT: "dry", OMNIS_CLASSIFY_SOURCES: "company" }
  if (process.argv[2] === "collect") {
    const id = arg("--id")!
    const times = Number(arg("--times") ?? 1)
    const outs = await Promise.all(Array.from({ length: times }, () => collectMessage(id, { caller: fake(arg("--tag")!), env })))
    console.log(JSON.stringify({ outs: outs.map((o) => ({ runId: o.runId, skipped: o.skipped, outcomes: o.outcomes ?? null, context: o.context ?? null, seen: o.seen ?? null })) }))
  } else {
    const now = new Date()
    const input = await loadClassifyInput(prisma, { since: new Date(arg("--since")!), until: new Date(now.getTime() + 1000), now, lookbackDays: 14, sources: ["company"] })
    console.log(JSON.stringify({ msgIds: input.msgs.map((m) => m.id), seen: [...input.seen] }))
  }
  await prisma.$disconnect()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
