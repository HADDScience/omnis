// e2e 도우미 — 글마다 처리(C2)를 가짜 모델로 돌린다(Gemini 를 부르지 않는다). 결과는 JSON 한 줄.
// 분류 코드는 next/server 를 부르는 모듈을 거쳐 Playwright 안에서 바로 불러올 수 없어, 시험이 tsx 로 따로 띄운다.
//   npx tsx tests/feature/_collect-run.ts collect --id <글> --times 5 --tag <표시>
//   npx tsx tests/feature/_collect-run.ts nightly --since <ISO>
//   npx tsx tests/feature/_collect-run.ts limits --author <사람 id>      — 글분류 시스템 월 상한 · 이번 달 글마다 누적 · 그 사람의 하루 상한
//   npx tsx tests/feature/_collect-run.ts mail --id <메일> --tag <표시> --owner <대상 id> [--times 3] [--sources company,mail] [--mode dry|on]
//   npx tsx tests/feature/_collect-run.ts mail-after --user <id> --started <ISO> --folders INBOX,SENT   — 가져오기 뒤 고르는 메일(처리는 흉내)
//   npx tsx tests/feature/_collect-run.ts real --id <글>                 — 모델 대신 Gemini 응답만 흉내 내고(fetch), callGemini → AiUsage 기록은 실제로
import { prisma } from "../../lib/db"
import { classifySpend, loadBudget } from "../../lib/ai-budget"
import { userDailyLimit } from "../../lib/ai-budget-rules"
import { collectMessage } from "../../lib/objects/collect"
import { collectMail, collectMailAfterSync } from "../../lib/objects/collect/mail"
import { collectBacklog, collectRoom } from "../../lib/objects/collect/backlog"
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
  } else if (process.argv[2] === "mail") {
    const times = Number(arg("--times") ?? 1)
    const menv = { ...env, OMNIS_COLLECT: arg("--mode") ?? "dry", OMNIS_CLASSIFY_SOURCES: arg("--sources") ?? "company,mail", OMNIS_COLLECT_RELATE: "off" }
    const mailPeople = { ids: (arg("--owner") ?? "").split(",").filter(Boolean), all: false }
    const outs = await Promise.all(Array.from({ length: times }, () => collectMail(arg("--id")!, { caller: fake(arg("--tag")!), env: menv, mailPeople, skipBudget: true })))
    console.log(JSON.stringify({ outs: outs.map((o) => ({ runId: o.runId, skipped: o.skipped, outcomes: o.outcomes ?? null })) }))
  } else if (process.argv[2] === "backlog") {
    // 밀린 글 처리 — 크론과 같은 길(collectBacklog)에 가짜 모델만. --times 는 같은 때 여러 번(잠금 시험), --ids 는 이 글들만
    const benv = { ...env, OMNIS_COLLECT: arg("--mode") ?? "dry", OMNIS_COLLECT_RELATE: "off" }
    const times = Number(arg("--times") ?? 1)
    const onlyIds = arg("--ids")!.split(",")
    const outs = await Promise.all(
      Array.from({ length: times }, () =>
        collectBacklog({ deadline: Date.now() + 120_000, env: benv, onlyIds, run: (id, deadline) => collectMessage(id, { caller: fake(arg("--tag")!), env: benv, skipBudget: true, deadline }) })
      )
    )
    console.log(JSON.stringify({ outs }))
  } else if (process.argv[2] === "room") {
    // 방 차례 — 글 쓰기 뒤 처리와 같은 길(collectRoom). --times 만큼 같은 때 부른다(몰려 들어온 글). 글마다 --delay 밀리초 기다려 겹치게 한다
    const benv = { ...env, OMNIS_COLLECT: arg("--mode") ?? "dry", OMNIS_COLLECT_RELATE: "off" }
    const times = Number(arg("--times") ?? 1)
    const delay = Number(arg("--delay") ?? 0)
    const onlyIds = arg("--ids")!.split(",")
    const outs = await Promise.all(
      Array.from({ length: times }, () =>
        collectRoom(arg("--room")!, {
          deadline: Date.now() + 120_000,
          env: benv,
          onlyIds,
          run: async (id, deadline) => {
            await new Promise((r) => setTimeout(r, delay))
            return collectMessage(id, { caller: fake(arg("--tag")!), env: benv, skipBudget: true, deadline })
          },
        })
      )
    )
    console.log(JSON.stringify({ outs }))
  } else if (process.argv[2] === "mail-after") {
    const picked: string[] = []
    await collectMailAfterSync(arg("--user")!, { startedAt: new Date(arg("--started")!), folders: arg("--folders")!.split(",") }, async (id) => {
      picked.push(id)
      return { runId: null, skipped: "시험" }
    })
    console.log(JSON.stringify({ picked }))
  } else if (process.argv[2] === "limits") {
    const [b, spent] = await Promise.all([loadBudget(), classifySpend()])
    console.log(JSON.stringify({ collect: b.collectMonthlyKrw, collectUsed: spent.collectKrw, authorDaily: userDailyLimit(b, arg("--author")!) }))
  } else if (process.argv[2] === "real") {
    // Gemini 만 흉내 낸다 — 후보 없음 응답 + 사용량. 그 밖의 요청은 그대로 보낸다
    process.env.GEMINI_API_KEY ||= "e2e-fake"
    const real = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).includes("generativelanguage.googleapis.com")) return real(input, init)
      const body = { candidates: [{ content: { parts: [{ text: JSON.stringify({ candidates: [] }) }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 30, totalTokenCount: 1230 } }
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })
    }) as typeof fetch
    const id = arg("--id")!
    const start = new Date()
    const out = await collectMessage(id, { env })
    const rows = await prisma.aiUsage.findMany({ where: { createdAt: { gte: start }, feature: { startsWith: "classify" } }, select: { id: true, feature: true, userId: true, costKrw: true } })
    console.log(JSON.stringify({ out: { runId: out.runId, skipped: out.skipped }, usage: rows.map((r) => ({ ...r, costKrw: Number(r.costKrw) })) }))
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
