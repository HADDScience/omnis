import { NextRequest, NextResponse } from "next/server"
import { authWithIntern as auth } from "@/lib/auth"
import { apiError } from "@/lib/api"
import { isOmnisRoomMember, loadQueueState } from "@/lib/agent/service"
import { releaseQueue } from "@/lib/agent/queue"
import { agentDisabled } from "@/lib/agent/http"

export const runtime = "nodejs"
export const maxDuration = 60

/** 멈춰 둔 내 글을 보낸다(멈춤 · 오류 · 상한 뒤) */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ roomId: string }> }) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const off = agentDisabled()
  if (off) return off
  const { roomId } = await params
  if (!(await isOmnisRoomMember(roomId, session.user.id))) return apiError(404, "대화를 찾을 수 없습니다")
  const refused = await releaseQueue(roomId, session.user.id)
  if (refused) return NextResponse.json({ error: refused.error, ...(refused.budget ? { budget: refused.budget } : {}) }, { status: refused.status })
  return NextResponse.json(await loadQueueState(roomId, session.user.id))
}
