import { NextRequest, NextResponse } from "next/server"

import { authWithIntern as auth } from "@/lib/auth"
import { apiError, parseJson } from "@/lib/api"
import { proactiveOn } from "@/lib/proactive/config"
import { answerPrompt } from "@/lib/proactive/store"
import { AnswerBodySchema } from "@/lib/schemas/omnis-prompt"

export const runtime = "nodejs"

/** 옴니스가 먼저 물은 카드의 버튼 — 도구 answer_prompt 와 같은 길(lib/proactive/store.ts answerPrompt) */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  if (!(await proactiveOn())) return apiError(404, "꺼져 있습니다")
  const body = await parseJson(req)
  const parsed = AnswerBodySchema.safeParse(body)
  if (!parsed.success) return apiError(400, "잘못된 답입니다")
  const { id } = await params
  const r = await answerPrompt({ id: session.user.id, name: session.user.name ?? "" }, id, parsed.data.answer, "button")
  if (!r.ok) return apiError(r.code, r.error)
  return NextResponse.json(r)
}
