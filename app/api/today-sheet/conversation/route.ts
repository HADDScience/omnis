import { NextResponse } from "next/server"

import { conversationPage } from "@/lib/today/deck"
import { bad, todayUser } from "@/lib/today/http"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** 대화 보기 — 한 방의 글을 around · before · after 커서로. 그 방 참여자만(아니면 404) */
export async function GET(req: Request) {
  const me = await todayUser()
  if (me instanceof NextResponse) return me
  const sp = new URL(req.url).searchParams
  const roomId = sp.get("roomId")
  const around = sp.get("around")
  const before = sp.get("before")
  const after = sp.get("after")
  if (!roomId || [around, before, after].filter(Boolean).length !== 1)
    return bad("roomId 와 around · before · after 중 하나가 필요합니다")
  const limit = sp.get("limit") ? Number(sp.get("limit")) : undefined
  if (limit !== undefined && !Number.isFinite(limit))
    return bad("limit 은 숫자")
  const page = await conversationPage(me.id, {
    roomId,
    around,
    before,
    after,
    limit,
  })
  if (!page) return bad("대화를 찾지 못했습니다", 404)
  return NextResponse.json(page)
}
