// e2e 도우미 — 실제 분류 코드를 가짜 모델로 한 번 돌리고 결과를 JSON 한 줄로 찍는다(Gemini 를 부르지 않는다).
// 분류 코드는 next/server 를 부르는 모듈을 거쳐 Playwright 안에서 바로 불러올 수 없어, 시험이 tsx 로 따로 띄운다.
//   npx tsx tests/feature/_classify-run.ts --tag <글에 든 표시> --title <후보 제목> --since <ISO> --sources company,omnis [--apply]
import { prisma } from "../../lib/db"
import { classifyConfig, classifySources } from "../../lib/objects/classify/config"
import { classify, type Caller } from "../../lib/objects/classify/pipeline"
import { loadClassifyInput } from "../../lib/objects/classify/source"
import { applyActions, newRunId } from "../../lib/objects/classify/store"

const arg = (k: string) => {
  const i = process.argv.indexOf(k)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function main() {
  if (/neon\.tech/.test(process.env.DATABASE_URL ?? "")) throw new Error("운영 DB 에는 돌리지 않는다")
  const tag = arg("--tag")!
  const title = arg("--title")!
  const since = new Date(arg("--since")!)
  const sources = classifySources(arg("--sources"))
  const apply = process.argv.includes("--apply")

  // 가짜 모델 — 이 시험의 글이 묶음에 있을 때만 연혁 후보 하나를 낸다
  const fake: Caller = async (stage, prompt) => {
    const base = { finishReason: "STOP", inputTokens: 0, outputTokens: 0, costKrw: 0 }
    const lines = prompt.split("## 대화\n")[1].split("\n## 칸")[0].split("\n")
    const n = lines.findIndex((l) => l.includes(tag)) + 1
    if (stage === "pick") {
      const candidates = n > 0 ? [{ reason: "수상", typeKey: "record", op: "create", messageIds: [n], title, confidence: 0.9 }] : []
      return { ...base, text: JSON.stringify({ candidates }) }
    }
    return {
      ...base,
      text: JSON.stringify({
        grade: "general",
        confidential: false,
        reason: "수상",
        fields: { title: { value: title, n, quote: `혁신상 ${tag}` }, kind: { value: "AWARD", n, quote: "혁신상" }, starts_on: { value: "2031-03-04", n, quote: "2031-03-04" } },
      }),
    }
  }

  const now = new Date()
  const input = await loadClassifyInput(prisma, { since, until: new Date(now.getTime() + 1000), now, lookbackDays: 14, sources })
  const cfg = { ...classifyConfig({}), mode: (apply ? "on" : "dry") as "on" | "dry", sources }
  const res = await classify(input, cfg, fake, { mode: cfg.mode, now })
  const applied = apply ? await applyActions(res, newRunId()) : null
  console.log(JSON.stringify({ msgIds: input.msgs.map((m) => m.id), actions: res.actions.length, applied }))
  await prisma.$disconnect()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
