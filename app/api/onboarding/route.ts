import { NextRequest, NextResponse } from "next/server"
import { authWithIntern as auth } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { onboardingActionSchema } from "@/lib/schemas/onboarding"
import { publicUrl } from "@/lib/base-path"
import { currentOnboardingVersion } from "@/lib/onboarding-version-store"
import { ONBOARDING_SEEN_ENTITY } from "@/lib/admin-users"

const selection = {
  onboardingVideoSeenAt: true,
  onboardingCompletedAt: true,
  onboardingVersion: true,
} as const

async function activeUser() {
  const session = await auth()
  if (!session?.user?.id) return null
  return prisma.user.findFirst({
    where: { id: session.user.id, isActive: true },
    select: { id: true, ...selection },
  })
}

export async function GET(request: NextRequest) {
  const user = await activeUser()
  if (!user)
    return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 })
  return NextResponse.json(
    {
      onboardingVideoSeenAt: user.onboardingVideoSeenAt,
      onboardingCompletedAt: user.onboardingCompletedAt,
      onboardingVersion: user.onboardingVersion,
      mcpUrl: publicUrl("/api/ip-mcp", request.url),
    },
    { headers: { "Cache-Control": "no-store" } }
  )
}

export async function POST(request: NextRequest) {
  // State belongs to the signed-in user; cross-origin requests and extra user IDs are rejected.
  const origin = request.headers.get("origin")
  if (
    origin &&
    origin !== new URL(publicUrl("/api/onboarding", request.url)).origin &&
    origin !== new URL(request.url).origin
  ) {
    return NextResponse.json(
      { error: "허용되지 않은 요청입니다." },
      { status: 403 }
    )
  }
  const user = await activeUser()
  if (!user)
    return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 })
  const parsed = onboardingActionSchema.safeParse(
    await request.json().catch(() => null)
  )
  if (!parsed.success)
    return NextResponse.json(
      { error: "안내 단계가 올바르지 않습니다." },
      { status: 400 }
    )
  const now = new Date()
  // 지금 판 — 관리자가 「다시 띄우기」 로 올렸으면 그 판(lib/onboarding-version-store.ts)
  const version = await currentOnboardingVersion()
  await prisma.$transaction(async (tx) => {
    await tx.user.updateMany({
      where: { id: user.id, isActive: true, onboardingVideoSeenAt: null },
      data: { onboardingVideoSeenAt: now },
    })
    if (parsed.data.phase === "complete") {
      await tx.user.updateMany({
        where: { id: user.id, isActive: true, onboardingCompletedAt: null },
        data: { onboardingCompletedAt: now },
      })
      // 마치거나 건너뛴 판을 적는다 — 처음 마친 시각(위)은 그대로 두고, 더 높은 판을 본 기록은 낮추지 않는다
      await tx.user.updateMany({
        where: {
          id: user.id,
          isActive: true,
          OR: [{ onboardingVersion: null }, { onboardingVersion: { lt: version } }],
        },
        data: { onboardingVersion: version },
      })
      // 마지막으로 본 시각 — 관리자 사용자 탭이 읽는다(lib/admin-users.ts 의 ONBOARDING_SEEN_ENTITY, 공개 활동 기록에는 안 나간다)
      await tx.activityLog.create({
        data: { userId: user.id, entity: ONBOARDING_SEEN_ENTITY, entityId: user.id, action: "completed", title: `사용 안내 ${version}판` },
      })
    }
  })
  return NextResponse.json({ ok: true })
}
