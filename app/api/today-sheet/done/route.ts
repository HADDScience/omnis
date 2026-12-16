import { NextResponse } from "next/server"

import { markDone } from "@/lib/today/deck"
import { bad, jsonBody, todayUser } from "@/lib/today/http"

export const runtime = "nodejs"

/** 덱 끝에 닿음 — 그날 완료. 여러 번 불러도 같다 */
export async function POST(req: Request) {
  const me = await todayUser()
  if (me instanceof NextResponse) return me
  const body = await jsonBody(req)
  if (!body || (body.deck !== "brief" && body.deck !== "review"))
    return bad("deck(brief | review) 필수")
  return NextResponse.json({ done: await markDone(me.id, body.deck) })
}
