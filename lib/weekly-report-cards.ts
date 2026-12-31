// 주간보고 글에 붙일 카드 — 글 목록을 만드는 곳(lib/chat-message-shape.ts · lib/chat-task-room.ts · 업무 상세)이 같이 쓴다.
// 부르는 쪽이 이미 볼 수 있는 글만 추렸다. 카드에는 그 글에 낸 내용(posts 의 양식)만 싣는다.
import { prisma } from "@/lib/db"
import { reportIdOfSource, weeklyCardOf, weeklyPostsOf, type WeeklyCard } from "@/lib/weekly-report-format"

/** 글 id → 카드. 지운 글 · 보고서를 지운 글은 없다(글 본문으로 보인다) */
export async function weeklyCardsFor(rows: { id: string; sourceId?: string | null; deletedAt?: Date | null }[]): Promise<Map<string, WeeklyCard>> {
  const reportOf = new Map<string, string>()
  for (const m of rows) {
    const id = m.deletedAt ? null : reportIdOfSource(m.sourceId)
    if (id) reportOf.set(m.id, id)
  }
  const cards = new Map<string, WeeklyCard>()
  if (reportOf.size === 0) return cards
  const reports = await prisma.weeklyReport.findMany({ where: { id: { in: [...new Set(reportOf.values())] } }, select: { id: true, isoWeek: true, content: true } })
  for (const r of reports)
    for (const p of weeklyPostsOf(r.content)) if (reportOf.get(p.messageId) === r.id) cards.set(p.messageId, weeklyCardOf(r, p))
  return cards
}
