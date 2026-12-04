import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { apiError } from "@/lib/api"
import { loadMarks } from "@/lib/objects/collect/marks"

export const runtime = "nodejs"

/**
 * 옴니스 코어 C3 — 채팅 글 옆 점 · 카드 · 바뀐 줄. GET ?roomId=<방>&ids=<글 id,…>(최대 200)
 * → { on, marks: { [글 id]: { status, target?, kind?, title?, fields?, change? } } }
 * OMNIS_COLLECT_MARKS 가 on 이 아니면 { on: false } — 화면은 그 방에서 더 묻지 않는다.
 * 그 방을 볼 수 없거나 그 제안 · 연혁을 볼 수 없으면 그 글은 없는 것으로 본다(lib/objects/collect/marks.ts).
 */
export async function GET(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const sp = req.nextUrl.searchParams
  const roomId = sp.get("roomId")
  if (!roomId) return apiError(400, "roomId 가 필요합니다")
  const ids = (sp.get("ids") ?? "").split(",").map((s) => s.trim()).filter((s) => s && !s.startsWith("temp-"))
  return NextResponse.json(await loadMarks(session.user.id, roomId, ids))
}
