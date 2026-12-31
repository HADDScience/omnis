// 주간보고 양식 — 채팅 ＋ 메뉴 「주간보고」 시트가 부른다. 규칙은 lib/weekly-report-submit.ts, 늘 본인 것만 다룬다.
//   GET  ?week=&roomId=&taskId=  그 주에 미리 채울 업무와 이미 쓴 양식
//   POST                         제출 — 연 자리에 글(카드) 한 개와 그 주 보고서
import { NextRequest, NextResponse } from "next/server"
import { authWithIntern as auth } from "@/lib/auth"
import { SubmitWeeklySchema } from "@/lib/schemas/weekly-report"
import { saveWeeklyForm, weeklyPrefill } from "@/lib/weekly-report-submit"

export const maxDuration = 60

export async function GET(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) return NextResponse.json({ error: "인증 필요" }, { status: 401 })
  const q = req.nextUrl.searchParams
  const r = await weeklyPrefill(session.user.id, { week: q.get("week"), roomId: q.get("roomId"), taskId: q.get("taskId") })
  return r.ok ? NextResponse.json(r.prefill) : NextResponse.json({ error: r.error }, { status: r.status })
}

export async function POST(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) return NextResponse.json({ error: "인증 필요" }, { status: 401 })
  const parsed = SubmitWeeklySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "잘못된 주간보고입니다" }, { status: 400 })
  const r = await saveWeeklyForm({ id: session.user.id, name: session.user.name ?? "" }, { ...parsed.data, submit: true })
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json({ id: r.reportId, messageId: r.messageId, edited: r.edited, taskDone: r.taskDone }, { status: r.edited ? 200 : 201 })
}
