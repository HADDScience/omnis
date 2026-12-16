import { NextResponse } from "next/server"

import { authWithIntern as auth } from "@/lib/auth"
import { apiError } from "@/lib/api"
import { classifyContext, promptsOn } from "@/lib/proactive/ask"

export const runtime = "nodejs"

/** 분류 확인 카드의 「앞뒤 대화」 — 내 카드이고 그 방을 지금 읽을 수 있을 때만(lib/proactive/ask.ts classifyContext) */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  if (!(await promptsOn())) return apiError(404, "꺼져 있습니다")
  const { id } = await params
  const ctx = await classifyContext(session.user.id, id)
  if (!ctx) return apiError(404, "대화를 찾지 못했습니다")
  return NextResponse.json(ctx)
}
