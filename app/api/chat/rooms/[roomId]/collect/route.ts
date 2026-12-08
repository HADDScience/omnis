import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { apiError, parseJson } from "@/lib/api"
import { getRoomCollect, setRoomCollect } from "@/lib/room-collect"
import { RoomCollectSchema } from "@/lib/schemas/chat-room"

export const runtime = "nodejs"

type Props = { params: Promise<{ roomId: string }> }

/** 이 방의 수집 설정 — 방 서랍 「설정」 탭. 볼 수 없는 방은 없는 방과 같은 404 */
export async function GET(_req: NextRequest, { params }: Props) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const { roomId } = await params
  const view = await getRoomCollect(roomId, { userId: session.user.id })
  if (!view) return apiError(404, "방을 찾을 수 없습니다")
  if (view === "unsupported") return apiError(400, "이 방은 수집 설정이 없습니다")
  return NextResponse.json(view)
}

/** 수집 켜기 · 끄기 — { collect }. 전사방은 관리자, 단톡방 · 1:1 은 참여자. ActivityLog(room.collect)에 남는다 */
export async function PATCH(req: NextRequest, { params }: Props) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const body = await parseJson(req)
  if (!body) return apiError(400, "잘못된 JSON 요청")
  const parsed = RoomCollectSchema.safeParse(body)
  if (!parsed.success) return apiError(400, parsed.error.issues[0]?.message ?? "잘못된 요청입니다")
  const { roomId } = await params
  const r = await setRoomCollect(roomId, { userId: session.user.id }, parsed.data.collect)
  if (!r.ok) return apiError(r.status, r.error)
  return NextResponse.json(r.view)
}
