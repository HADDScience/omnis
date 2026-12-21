import { NextResponse } from "next/server"
import { authWithIntern as auth, updateSession } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { apiError } from "@/lib/api"
import { epochProof } from "@/lib/session-epoch"

/**
 * 다른 기기 모두 로그아웃 — 세션 세대를 1 올린다(lib/session-epoch.ts). 다른 기기의 세션은 다음 요청에서 끊긴다.
 * 누른 기기는 서버가 서명한 증표로 새 세대에 갈아타 그대로 남는다. 대상은 언제나 세션의 계정이다.
 */
export async function POST() {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const userId = session.user.id
  const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || ""
  if (!secret) return apiError(503, "지금은 쓸 수 없습니다")
  const { sessionEpoch } = await prisma.user.update({
    where: { id: userId },
    data: { sessionEpoch: { increment: 1 } },
    select: { sessionEpoch: true },
  })
  await updateSession({ epochProof: epochProof(userId, sessionEpoch, secret) } as never)
  await prisma.activityLog.create({
    data: { userId, entity: "auth.session", entityId: userId, action: "revoke_others", title: "다른 기기 모두 로그아웃" },
  })
  return NextResponse.json({ ok: true })
}
