import { NextResponse } from "next/server"
import { apiError } from "@/lib/api"
import { mailUser } from "@/lib/mail/guard"
import { mailLatestInbox } from "@/lib/mail/service"

export const runtime = "nodejs"
// 가져오기 뒤 글마다 처리(메일 원천, 응답 뒤 최대 50초)가 함수 수명 안에서 끝나게
export const maxDuration = 60

/** nav 의 메일 안 읽은 점 — 받은편지함의 안 읽은 수와 가장 최근 날짜만 돌려준다(본문 · 보낸 사람 없음) */
export async function GET() {
  const me = await mailUser()
  if (!me) return apiError(404, "찾을 수 없습니다")
  return NextResponse.json(await mailLatestInbox(me.id), { headers: { "Cache-Control": "no-store" } })
}
