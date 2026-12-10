import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { redirectToLogin } from "@/lib/login-redirect"

import { Header } from "@/components/layout/header"
import { AiSurvey } from "@/components/survey/ai-survey"
import { surveyAllowedNow } from "@/lib/ai-survey/access-server"
import { getSurvey } from "@/lib/ai-survey/service"
import { authWithIntern as auth } from "@/lib/auth"

export const metadata: Metadata = { title: "AI 활용 설문" }
export const dynamic = "force-dynamic"

/** AI 활용 설문 — 허용한 계정(lib/ai-survey/access.ts)만, 자기 것 하나. 답하던 곳에서 이어진다 */
export default async function AiSurveyPage() {
  const session = await auth()
  if (!session?.user?.id) return redirectToLogin()
  if (!(await surveyAllowedNow(session.user.id))) notFound()
  const state = await getSurvey(session.user.id)
  return (
    // 채팅처럼 화면 높이에 묶는다 — 대화만 스크롤하고 입력 폼은 아래에 붙는다. 높이는 셸이 nav 를 뺀 칸 안에서 h-full(ux-rules 「떠 있는 nav」)
    <div className="flex h-full min-h-0 flex-col">
      <Header crumbs={["마이", "AI 활용 설문"]} />
      <AiSurvey initial={state} />
    </div>
  )
}
