import { after, NextRequest, NextResponse } from "next/server"
import { authWithIntern as auth } from "@/lib/auth"
import { apiError, parseJson } from "@/lib/api"
import { StartAgentRoomSchema } from "@/lib/schemas/agent"
import { loadQueueState, startAgentRoom } from "@/lib/agent/service"
import { agentDisabled, agentStream } from "@/lib/agent/http"
import { collectAfterPost, collectOn } from "@/lib/objects/collect"

export const runtime = "nodejs"
export const maxDuration = 300

/** 새 대화 — 방을 만들고 첫 글(+ 첨부 fileIds)로 에이전트를 연다. 답은 스트림(UI message stream)으로, 방 id 는 x-room-id 헤더 */
export async function POST(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const off = agentDisabled()
  if (off) return off
  const body = await parseJson(req)
  if (!body) return apiError(400, "잘못된 JSON 요청")
  const parsed = StartAgentRoomSchema.safeParse(body)
  if (!parsed.success) return apiError(400, parsed.error.issues[0]?.message ?? "잘못된 요청입니다")

  const r = await startAgentRoom(session.user.id, parsed.data.content, parsed.data.fileIds, { clientId: parsed.data.clientId })
  if (!r.ok) return NextResponse.json({ error: r.error, ...(r.budget ? { budget: r.budget } : {}) }, { status: r.status })
  // 답하는 중이라 큐에 넣었다(clientId 를 보낸 화면만)
  if ("queued" in r) return NextResponse.json({ queued: true, roomId: r.roomId, ...(await loadQueueState(r.roomId, session.user.id)) }, { status: 202 })
  // 글마다 처리(옴니스 코어 C2) — 옴니스 1:1 방의 본인 글. 원천에 omnis 가 없으면 collectMessage 가 「원천 밖」 으로 끝낸다
  if (await collectOn()) after(() => collectAfterPost(r.question.id))
  return agentStream(r.stream, r.headers)
}
