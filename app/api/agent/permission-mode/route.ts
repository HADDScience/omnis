import { NextRequest, NextResponse } from "next/server"
import { authWithIntern as auth } from "@/lib/auth"
import { apiError, parseJson } from "@/lib/api"
import { prisma } from "@/lib/db"
import { AgentPermissionModeSchema, parseAgentPermissionMode } from "@/lib/agent/permission-mode"

export const runtime = "nodejs"

/**
 * 내 옴니스 AI 권한 모드 — 매번 묻기(ASK) · 자동 승인(AUTO) · 읽기만(READ_ONLY). 마이 › 일반이 읽고 바꾼다.
 * 저장만 한다. 실행이 따르는 것은 서버가 구간마다 DB 에서 다시 읽는 값이다(lib/agent/store.ts).
 */
export async function GET() {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { agentPermissionMode: true } })
  if (!user) return apiError(404, "사용자를 찾지 못했습니다")
  return NextResponse.json({ mode: parseAgentPermissionMode(user.agentPermissionMode) })
}

export async function PATCH(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const body = await parseJson(req)
  if (!body) return apiError(400, "잘못된 JSON 요청")
  const parsed = AgentPermissionModeSchema.safeParse(body)
  if (!parsed.success) return apiError(400, "모르는 모드입니다")
  const user = await prisma.user.update({
    where: { id: session.user.id },
    data: { agentPermissionMode: parsed.data.mode },
    select: { agentPermissionMode: true },
  })
  return NextResponse.json({ mode: parseAgentPermissionMode(user.agentPermissionMode) })
}
