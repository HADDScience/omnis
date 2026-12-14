import { NextResponse } from "next/server"
import { apiError } from "@/lib/api"
import { mailUser } from "@/lib/mail/guard"
import { mailStatus } from "@/lib/mail/service"

export const runtime = "nodejs"

/** 내 메일 연결 상태 — 연결 전이면 회사 주소를 기본값으로 */
export async function GET() {
  const me = await mailUser()
  if (!me) return apiError(404, "찾을 수 없습니다")
  return NextResponse.json(await mailStatus(me.id, me.email), { headers: { "Cache-Control": "no-store" } })
}
