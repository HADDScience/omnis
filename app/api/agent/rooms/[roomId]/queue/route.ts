import { NextRequest, NextResponse } from "next/server"
import { authWithIntern as auth } from "@/lib/auth"
import { apiError, parseJson } from "@/lib/api"
import { AgentEnqueueSchema } from "@/lib/schemas/agent"
import { isOmnisRoomMember, loadQueueState } from "@/lib/agent/service"
import { drainRoom, enqueue } from "@/lib/agent/queue"
import { agentDisabled } from "@/lib/agent/http"

export const runtime = "nodejs"
export const maxDuration = 60

/** 입력 큐 — 아직 보내지 않은 글과 도는 내 실행. 차례가 된 글이 남아 있으면 여기서도 보낸다 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ roomId: string }> }) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const { roomId } = await params
  if (!(await isOmnisRoomMember(roomId, session.user.id))) return apiError(404, "대화를 찾을 수 없습니다")
  await drainRoom(roomId)
  return NextResponse.json(await loadQueueState(roomId, session.user.id), { headers: { "Cache-Control": "no-store" } })
}

/** 답하는 중에 보낸 글을 넣는다 — { content, fileIds?, clientId } */
export async function POST(req: NextRequest, { params }: { params: Promise<{ roomId: string }> }) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const off = agentDisabled()
  if (off) return off
  const parsed = AgentEnqueueSchema.safeParse(await parseJson(req))
  if (!parsed.success) return apiError(400, parsed.error.issues[0]?.message ?? "잘못된 요청입니다")
  const { roomId } = await params
  if (!(await isOmnisRoomMember(roomId, session.user.id))) return apiError(404, "대화를 찾을 수 없습니다")
  const refused = await enqueue({ roomId, userId: session.user.id, ...parsed.data, fileIds: parsed.data.fileIds ?? [] })
  if (refused) return apiError(refused.status, refused.error)
  return NextResponse.json(await loadQueueState(roomId, session.user.id), { status: 202 })
}
