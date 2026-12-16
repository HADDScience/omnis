import { NextResponse } from "next/server"

import { answerReview, type Pick } from "@/lib/today/deck"
import { bad, jsonBody, todayUser } from "@/lib/today/http"

export const runtime = "nodejs"

function parsePick(v: unknown): Pick | null {
  if (v === "none" || v === "unsure") return v
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>
    if (typeof o.taskId === "string" && o.taskId) return { taskId: o.taskId }
    if (typeof o.newTask === "string") return { newTask: o.newTask }
  }
  return null
}

/** 대화 확인 고르기 — 사람 정답(RouteLabel)에만. 업무 연결은 바꾸지 않는다 */
export async function POST(req: Request) {
  const me = await todayUser()
  if (me instanceof NextResponse) return me
  const body = await jsonBody(req)
  const pick = parsePick(body?.pick)
  if (!body || typeof body.cardId !== "string" || !pick)
    return bad("cardId, pick 필수")
  const keys = body.pieceKeys
  if (
    keys !== undefined &&
    !(Array.isArray(keys) && keys.every((k) => typeof k === "string"))
  )
    return bad("pieceKeys 는 문자열 배열")
  const r = await answerReview(
    me.id,
    body.cardId,
    pick,
    keys as string[] | undefined
  )
  if (!r.ok) return bad(r.error, r.code)
  return NextResponse.json({ ok: true, remaining: r.remaining })
}
