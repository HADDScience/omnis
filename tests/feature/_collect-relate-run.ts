// e2e 도우미 — 글마다 처리 + 관계 가리기(C3)를 가짜 모델로 on 모드로 돌린다(Gemini 를 부르지 않는다). 결과는 JSON 한 줄.
// 분류 코드는 next/server 를 부르는 모듈을 거쳐 Playwright 안에서 바로 불러올 수 없어, 시험이 tsx 로 따로 띄운다.
//   npx tsx tests/feature/_collect-relate-run.ts --id <글> --tag <표시>
import { prisma } from "../../lib/db"
import { collectMessage } from "../../lib/objects/collect"
import type { Caller } from "../../lib/objects/classify/pipeline"

const arg = (k: string) => {
  const i = process.argv.indexOf(k)
  return i >= 0 ? process.argv[i + 1] : undefined
}

/**
 * 가짜 모델 — 표시가 든 글을 묶어 「시험 성과보고회 발표 <표시>」 연혁 후보 하나.
 * 날짜는 글에 12/12 가 있으면 12/12, 아니면 12/10. 관계는 후보 1번에 표시가 있으면 고침(FIX), 없으면 새것
 */
const fake =
  (tag: string): Caller =>
  async (stage, prompt) => {
    const base = { finishReason: "STOP", inputTokens: 0, outputTokens: 0, costKrw: 0 }
    const title = `시험 성과보고회 발표 ${tag}`
    if (stage === "relate") {
      const first = prompt.split("\n").find((l) => l.startsWith("1. "))
      return { ...base, text: JSON.stringify(first?.includes(tag) ? { rel: "FIX", item: 1 } : { rel: "NEW", item: 0 }) }
    }
    const lines = prompt.split("## 대화\n")[1].split("\n## 칸")[0].split("\n")
    const nos = lines.flatMap((l, i) => (l.includes(tag) ? [i + 1] : []))
    if (stage === "pick") {
      return { ...base, text: JSON.stringify({ candidates: nos.length ? [{ reason: "발표", typeKey: "record", op: "create", messageIds: nos, title, confidence: 0.8 }] : [] }) }
    }
    const moved = lines.findIndex((l) => l.includes(tag) && l.includes("12/12")) + 1
    const n = moved || nos[0]
    const day = moved ? "12/12" : "12/10"
    return {
      ...base,
      text: JSON.stringify({
        grade: "general",
        confidential: false,
        reason: "발표",
        fields: { title: { value: title, n, quote: title }, kind: { value: "FORUM", n, quote: "" }, starts_on: { value: `2026-${day.replace("/", "-")}`, n, quote: day } },
      }),
    }
  }

async function main() {
  if (/neon\.tech/.test(process.env.DATABASE_URL ?? "")) throw new Error("운영 DB 에는 돌리지 않는다")
  const env = { ...process.env, OMNIS_COLLECT: "on", OMNIS_CLASSIFY_SOURCES: "company", OMNIS_COLLECT_RELATE: "gemini" }
  const o = await collectMessage(arg("--id")!, { caller: fake(arg("--tag")!), env, skipBudget: true })
  console.log(JSON.stringify(o))
  await prisma.$disconnect()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
