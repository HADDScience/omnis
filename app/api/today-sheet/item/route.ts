import { NextResponse } from "next/server"

import { markItem } from "@/lib/today/deck"
import { bad, jsonBody, todayUser } from "@/lib/today/http"

export const runtime = "nodejs"

/** 항목 처리 — resolved(답 받았어요 · 했어요) · dismiss(해당 없음). 글 없이 닫는다 */
export async function POST(req: Request) {
  const me = await todayUser()
  if (me instanceof NextResponse) return me
  const body = await jsonBody(req)
  if (
    !body ||
    typeof body.itemId !== "string" ||
    (body.action !== "resolved" && body.action !== "dismiss")
  )
    return bad("itemId, action(resolved | dismiss) 필수")
  const r = await markItem(me.id, body.itemId, body.action)
  if (!r.ok) return bad(r.error, r.code)
  return NextResponse.json({ ok: true })
}
