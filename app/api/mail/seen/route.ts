import { after, NextRequest, NextResponse } from "next/server"
import { apiError } from "@/lib/api"
import { mailUser } from "@/lib/mail/guard"
import { setMailSeen } from "@/lib/mail/service"

export const runtime = "nodejs"
export const maxDuration = 60

/**
 * 읽음 표시 — 스레드를 열면 { threadId, seen: true }, 「안 읽음으로 표시」 는 { messageIds, seen: false }.
 * 옴니스 캐시를 바로 바꿔 답하고, 웍스(STORE \Seen)에는 응답 뒤에 남긴다 — 실패해도 화면은 기다리지 않는다
 */
export async function POST(req: NextRequest) {
  const me = await mailUser()
  if (!me) return apiError(404, "찾을 수 없습니다")
  const body = (await req.json().catch(() => null)) as { threadId?: unknown; messageIds?: unknown; seen?: unknown } | null
  if (!body || typeof body.seen !== "boolean") return apiError(400, "잘못된 요청입니다")
  const target =
    typeof body.threadId === "string" && body.threadId
      ? { threadId: body.threadId }
      : Array.isArray(body.messageIds) && body.messageIds.length && body.messageIds.every((x) => typeof x === "string")
        ? { messageIds: body.messageIds as string[] }
        : null
  if (!target) return apiError(400, "잘못된 요청입니다")
  const r = await setMailSeen(me.id, target, body.seen, (fn) => after(fn))
  if (!r) return apiError(404, "찾을 수 없습니다")
  return NextResponse.json(r, { headers: { "Cache-Control": "no-store" } })
}
