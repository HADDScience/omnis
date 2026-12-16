/**
 * 정답 세트(gold) 조각을 분류 확인 카드로 넣는다 — 다음 아침 묶음이 먼저 넣은 것부터 보낸다(하루 3~5건 안에서).
 *
 *   pnpm exec tsx scripts/ask-seed.mts --gold <sample-120.json>            건식(기본) — 누구에게 몇 건 갈지만 센다. DB 에 쓰지 않는다
 *   pnpm exec tsx scripts/ask-seed.mts --gold <sample-120.json> --write    넣는다(DATABASE_URL 의 DB 에)
 *
 * - 정답 세트 파일은 저장소에 넣지 않는다(운영 글 id 가 들어 있다). 모양: { items: [{ key, msg, from, start, end, fileId?, cand[] }] }
 * - 이미 사람 정답이 있거나 카드로 물은 조각은 건너뛴다. 물을 사람 규칙 · 대표님 제외 · 방 권한은 route 조각과 같다(lib/proactive/ask.ts).
 * - 받는 사람은 스위치 ask.users(Global Config). 스위치가 꺼져 있거나 받는 사람이 없으면 아무것도 하지 않는다.
 * - 운영 DB 에 --write 하는 것은 정우창 확인 뒤에만 한다.
 */
import fs from "node:fs"
import { askUsers, enqueueClassify, planPieces, type PieceInput } from "../lib/proactive/ask"
import { prisma } from "../lib/db"

const arg = (k: string) => {
  const i = process.argv.indexOf(k)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const goldPath = arg("--gold")
const write = process.argv.includes("--write")
if (!goldPath) {
  console.error("--gold <파일> 이 필요합니다")
  process.exit(2)
}

interface GoldItem {
  key: string
  msg: string
  from: "body" | "media"
  start: number | null
  end: number | null
  fileId?: string
  cand: string[]
}

const items = (JSON.parse(fs.readFileSync(goldPath, "utf8")) as { items: GoldItem[] }).items
const users = await askUsers()
if (users.length === 0) {
  console.log(JSON.stringify({ items: items.length, users: 0, note: "OMNIS_ASK 꺼짐 또는 ask.users 없음" }))
  await prisma.$disconnect()
  process.exit(0)
}
const inputs: PieceInput[] = items.map((g) => ({
  messageId: g.msg,
  from: g.from,
  start: g.start,
  end: g.end,
  fileId: g.fileId ?? null,
  ranked: g.cand,
  chosen: null,
  source: "gold",
}))
const plans = await planPieces(inputs, users)
const byUser: Record<string, number> = {}
for (const p of plans) byUser[p.userId] = (byUser[p.userId] ?? 0) + 1
let queued = 0
if (write) {
  const now = new Date()
  for (const p of plans) if (await enqueueClassify(p, now)) queued++
}
console.log(JSON.stringify({ items: items.length, planned: plans.length, skipped: items.length - plans.length, byUser, write, queued }))
await prisma.$disconnect()
