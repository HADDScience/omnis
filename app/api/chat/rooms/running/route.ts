import { NextResponse } from "next/server"
import { authWithIntern as auth } from "@/lib/auth"
import { runningRoomIds } from "@/lib/agent/running-rooms"

export const runtime = "nodejs"

/** 내가 든 옴니스 방 가운데 지금 실행 중인 방 id — 채팅 목록이 몇 초마다 묻는다. 목록 전체(GET /api/chat/rooms)를 다시 읽지 않으려고 따로 둔다 */
export async function GET() {
  const session = await auth()
  if (!session?.user?.id) return NextResponse.json({ error: "인증 필요" }, { status: 401 })
  return NextResponse.json({ rooms: await runningRoomIds(session.user.id) }, { headers: { "Cache-Control": "no-store" } })
}
