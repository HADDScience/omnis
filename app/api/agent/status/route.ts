import { NextRequest, NextResponse } from "next/server"
import { authWithIntern as auth } from "@/lib/auth"
import { apiError } from "@/lib/api"
import { loadAgentStatus } from "@/lib/agent/status-line-server"

export const runtime = "nodejs"

/**
 * 옴니스 채팅 입력창 아래 상태 줄 — 다음 실행의 모델 · 컨텍스트 추정 · 내 오늘 사용 · 회사 이번 달 사용.
 * ?roomId= 가 없으면(새 대화) 컨텍스트는 null. 내가 참여자인 옴니스 방만 — 아니면 404
 */
export async function GET(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const roomId = req.nextUrl.searchParams.get("roomId")
  if (roomId !== null && (roomId.length === 0 || roomId.length > 64)) return apiError(400, "잘못된 방입니다")
  const status = await loadAgentStatus(session.user.id, roomId)
  if (!status) return apiError(404, "대화를 찾을 수 없습니다")
  return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } })
}
