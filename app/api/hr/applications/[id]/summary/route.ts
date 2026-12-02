import { NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { budgetGate } from "@/lib/ai-budget"
import { demoStorageBlocked } from "@/lib/demo"
import { isHrReviewer } from "@/lib/hr/reviewers"
import { generateApplicationSummary } from "@/lib/hr/summary-server"

export const runtime = "nodejs"
export const maxDuration = 120

interface Props {
  params: Promise<{ id: string }>
}

/**
 * 지원자 AI 요약을 (다시) 만든다 — 채용 담당만. 지원 동기 · 첨부 이력서 · 포트폴리오를 읽어 JobApplicationSummary 에 저장한다(lib/hr/summary-server.ts).
 * 접수가 끝나면 한 번 저절로 만들어지고, 이 라우트는 지원서 화면의 버튼이 부른다. AI 비용은 누른 사람 몫으로 남는다(예산 한도 적용).
 */
export async function POST(_req: Request, { params }: Props) {
  const session = await auth()
  const userId = session?.user?.id
  if (!userId) return NextResponse.json({ error: "인증 필요" }, { status: 401 })
  if (!(await isHrReviewer(userId))) return NextResponse.json({ error: "채용 담당만 만들 수 있습니다" }, { status: 403 })
  const blocked = demoStorageBlocked()
  if (blocked) return blocked
  const gate = await budgetGate(userId)
  if (gate) return NextResponse.json({ error: gate.error, budget: gate.budget }, { status: gate.status })
  const { id } = await params
  const r = await generateApplicationSummary(id, userId)
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json({ ok: true, id: r.summaryId }, { headers: { "cache-control": "no-store" } })
}
