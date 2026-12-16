import { NextResponse } from "next/server"

import { later } from "@/lib/today/deck"
import { bad, jsonBody, todayUser } from "@/lib/today/http"

export const runtime = "nodejs"

/** 나중에 — 오늘 덱에서 뺀다(오늘 할 일 · 대화 확인 카드 둘 다) */
export async function POST(req: Request) {
  const me = await todayUser()
  if (me instanceof NextResponse) return me
  const body = await jsonBody(req)
  if (!body || typeof body.cardId !== "string") return bad("cardId 필수")
  const r = await later(me.id, body.cardId)
  if (!r.ok) return bad(r.error, r.code)
  return NextResponse.json({ ok: true })
}
