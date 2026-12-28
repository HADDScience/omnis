import { NextResponse } from "next/server"

import { apiError } from "@/lib/api"
import { authWithIntern as auth } from "@/lib/auth"
import { surveyAllowedNow, surveyEntryOnNow } from "@/lib/ai-survey/access-server"
import { surveyEntryFor } from "@/lib/ai-survey/service"

export const runtime = "nodejs"

/** 맨 위 안내 띠를 띄울지 — 설문이 열린 계정이고 한 번도 제출하지 않았을 때만 */
export async function GET() {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  if (!(await surveyAllowedNow(session.user.id))) return apiError(404, "없는 주소입니다")
  // 화면 입구 스위치(AI_SURVEY_ENTRY)가 꺼져 있으면 띠를 띄우지 않는다 — 설문 자체는 주소로 그대로 열린다(2026-12-28)
  if (!(await surveyEntryOnNow())) return NextResponse.json({ show: false }, { headers: { "Cache-Control": "no-store" } })
  const { banner } = await surveyEntryFor(session.user.id)
  return NextResponse.json({ show: banner }, { headers: { "Cache-Control": "no-store" } })
}
