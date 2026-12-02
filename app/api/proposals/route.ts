import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { apiError, parseJson } from "@/lib/api"
import { viewerForUser } from "@/lib/objects/viewer"
import { VERDICTS, decideProposal, listProposals, proposalStats, type ProposalFilterStatus, type Verdict } from "@/lib/objects/proposals"
import { editsFromArgs } from "@/lib/tools/plan-proposals"

export const runtime = "nodejs"

/**
 * 옴니스 코어 AI 제안 통합 목록(P7) — 연혁 후보 · 지식 카드 갱신을 한 곳에서.
 *
 * GET    ?type=record|card&status=pending|decided|all → { proposals, pending(유형별 대기 수), stats(유형별 정확도) }
 * PATCH  { id, action: "accept" | "reject" | "revert", edits? }  edits 는 연혁만(title · occurred_on · kind · grade · confidential · organizer)
 *
 * 볼 수 없는 근거로 만든 제안은 목록 · 판단 모두에서 없는 것으로 본다(lib/objects/proposals.ts).
 * 도구 list_proposals · decide_proposal 과 같은 함수를 부른다.
 */
export async function GET(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const sp = req.nextUrl.searchParams
  const type = sp.get("type")
  if (type && type !== "record" && type !== "card") return apiError(400, "type 은 record · card 중 하나")
  const s = sp.get("status")
  const status: ProposalFilterStatus = s === "decided" || s === "all" ? s : "pending"
  const viewer = await viewerForUser(session.user.id)
  const [list, stats] = await Promise.all([listProposals(viewer, { type, status, limit: 100 }), proposalStats(type)])
  return NextResponse.json({ ...list, stats })
}

export async function PATCH(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const userId = session.user.id
  const body = await parseJson<{ id?: string; action?: string; edits?: Record<string, unknown> }>(req)
  if (!body?.id || !body.action) return apiError(400, "id, action 필수")
  if (!(VERDICTS as readonly string[]).includes(body.action)) return apiError(400, `지원하지 않는 action: ${body.action}`)
  const edits = body.edits ? editsFromArgs(body.edits) : undefined
  const r = await decideProposal(await viewerForUser(userId), body.id, body.action as Verdict, { userId, edits })
  if (!r.ok) return apiError(409, r.error)
  return NextResponse.json({ ok: true, text: r.text, objectId: r.objectId ?? null })
}
