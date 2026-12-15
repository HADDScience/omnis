// 미디어 처리(B) dry 실측 — 읽기만 한다. 최근 N일 글의 첨부를 planMedia 에 넣어 「캐시 · 설명 · 뽑기 · 건너뜀」 건수를 센다.
// 모델 · 파일을 열지 않고 DB 에 쓰지 않는다. 실행: npx tsx scripts/collect-media-plan.ts [일수=30]
// 운영을 볼 때는 DATABASE_URL 을 운영 값으로 넘긴다(쓰기 없음). 본문은 출력하지 않는다 — 건수만.
import "dotenv/config"

const days = Number(process.argv[2] ?? 30)
const { prisma } = await import("../lib/db")
const { planMedia } = await import("../lib/objects/collect/media-rules")

const since = new Date(Date.now() - days * 86_400_000)
const msgs = await prisma.chatMessage.findMany({
  where: { createdAt: { gte: since }, deletedAt: null, kind: "NORMAL", files: { some: {} } },
  select: {
    id: true,
    room: { select: { kind: true } },
    files: { orderBy: { createdAt: "asc" }, select: { id: true, name: true, size: true, mimeType: true, description: true, describedAt: true, extractedText: true, extractedAt: true } },
  },
})
const count: Record<string, number> = {}
const add = (k: string) => (count[k] = (count[k] ?? 0) + 1)
let files = 0
for (const m of msgs) {
  for (const s of planMedia(m.files, "dry")) {
    files++
    add(`${m.room.kind} · ${s.kind ?? "기타"} · ${s.do}${s.do === "skip" ? `(${s.why})` : ""}`)
  }
}
console.log(JSON.stringify({ days, messages: msgs.length, files, byStep: Object.fromEntries(Object.entries(count).sort((a, b) => b[1] - a[1])) }, null, 2))
await prisma.$disconnect()
