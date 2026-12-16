// 「오늘 할 일」 덱 건식 — 지난 평일 아침(08:30 KST)마다 한 사람의 덱을 만들어 파일로만 남긴다. DB 에 쓰지 않는다.
// 켜기 전 점검(omnis-reports/ask-dm-261216.md 「정확도 재는 법」): 이 파일의 항목을 받는 사람에게 「맞다 · 아니다 · 빠진 것」 으로 받는다.
//
//   npx tsx scripts/today-dry.mts --user=<id> --days=10 --out=<파일> [--model]
//
// --model 이면 모델 단계를 기록 없이 직접 부른다(사용량 표에 쓰지 않는다 — 운영 DB 를 읽을 때도 쓰기가 없다). 비용은 끝에 찍는다.
// 업무 상태(끝남 · 담당)는 지금 값이다 — 그날의 상태로 되돌리지 않는다.
import { writeFileSync } from "node:fs"
import { prisma } from "@/lib/db"
import { buildBriefDeck, type BriefCaller } from "@/lib/today/brief"

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const userId = arg("user")
const out = arg("out")
const days = Number(arg("days") ?? 10)
if (!userId || !out) throw new Error("--user=<id> --out=<파일> 필요")

let inTok = 0
let outTok = 0
const direct: BriefCaller = async (prompt) => {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${process.env.GEMINI_MODEL ?? "gemini-3.6-flash"}:generateContent?key=${process.env.GEMINI_API_KEY}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.1, maxOutputTokens: 2048, responseMimeType: "application/json", thinkingConfig: { thinkingLevel: "MINIMAL" } },
    }),
  })
  const d = (await res.json()) as { usageMetadata?: { promptTokenCount?: number; totalTokenCount?: number }; candidates?: { content?: { parts?: { text?: string }[] } }[] }
  inTok += d.usageMetadata?.promptTokenCount ?? 0
  outTok += (d.usageMetadata?.totalTokenCount ?? 0) - (d.usageMetadata?.promptTokenCount ?? 0)
  return d.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "[]"
}

const mornings: Date[] = []
for (let i = 1; mornings.length < days && i < days * 2 + 7; i++) {
  const d = new Date(Date.now() - i * 86_400_000)
  const ymd = new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10)
  const at = new Date(`${ymd}T08:30:00+09:00`)
  const dow = new Date(`${ymd}T12:00:00+09:00`).getUTCDay()
  if (dow !== 0 && dow !== 6) mornings.push(at)
}
const result = []
for (const now of mornings) {
  const deck = await buildBriefDeck(userId, now, { call: process.argv.includes("--model") ? direct : null })
  result.push({ morning: now.toISOString(), deck })
  console.log(now.toISOString().slice(0, 10), "업무", deck.length, "항목", deck.reduce((n, t) => n + t.items.length, 0))
}
writeFileSync(out, JSON.stringify(result, null, 1), { mode: 0o600 })
console.log("모델 토큰", inTok, outTok, "≈", Math.round(((inTok * 0.75 + outTok * 3.75) / 1e6) * 1380 * 10) / 10, "원")
await prisma.$disconnect()
