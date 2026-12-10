import { after, NextRequest, NextResponse } from "next/server"
import { authWithIntern as auth } from "@/lib/auth"
import { apiError, parseJson } from "@/lib/api"
import { AgentTurnSchema } from "@/lib/schemas/agent"
import { loadAgentRoom, loadAgentRoomOlder, loadQueueState, startAgentTurn } from "@/lib/agent/service"
import { agentDisabled, agentStream } from "@/lib/agent/http"
import { collectAfterPost, collectOn } from "@/lib/objects/collect"

export const runtime = "nodejs"
export const maxDuration = 300

/** 방 화면 상태 — 최근 글 한 페이지 · 확인 카드 · 돌고 있는 실행. ?before=<ISO> 면 그 앞의 글 한 페이지만 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ roomId: string }> }) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const { roomId } = await params
  const before = req.nextUrl.searchParams.get("before")
  if (before) {
    const at = new Date(before)
    if (Number.isNaN(at.getTime())) return apiError(400, "잘못된 시각입니다")
    const older = await loadAgentRoomOlder(roomId, session.user.id, at)
    if (!older) return apiError(404, "대화를 찾을 수 없습니다")
    return NextResponse.json(older, { headers: { "Cache-Control": "no-store" } })
  }
  const state = await loadAgentRoom(roomId, session.user.id)
  if (!state) return apiError(404, "대화를 찾을 수 없습니다")
  return NextResponse.json(state, { headers: { "Cache-Control": "no-store" } })
}

/** 묻기 — { content, fileIds? } 새 글(+ 첨부), { retryOf } 답을 못 받은 내 글. 답은 스트림 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ roomId: string }> }) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const off = agentDisabled()
  if (off) return off
  const body = await parseJson(req)
  if (!body) return apiError(400, "잘못된 JSON 요청")
  const parsed = AgentTurnSchema.safeParse(body)
  if (!parsed.success) return apiError(400, parsed.error.issues[0]?.message ?? "잘못된 요청입니다")

  const { roomId } = await params
  const r = await startAgentTurn({ roomId, userId: session.user.id, ...parsed.data })
  if (!r.ok) return NextResponse.json({ error: r.error, ...(r.budget ? { budget: r.budget } : {}) }, { status: r.status })
  // 답하는 중이라 큐에 넣었다(clientId 를 보낸 화면만)
  if ("queued" in r) return NextResponse.json({ queued: true, roomId: r.roomId, ...(await loadQueueState(r.roomId, session.user.id)) }, { status: 202 })
  // 글마다 처리(옴니스 코어 C2) — 옴니스 1:1 방의 본인 글. 원천에 omnis 가 없으면 collectMessage 가 「원천 밖」 으로 끝낸다
  if (await collectOn()) after(() => collectAfterPost(r.question.id))
  return agentStream(r.stream, r.headers)
}
