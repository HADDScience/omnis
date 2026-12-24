import { NextRequest, NextResponse } from "next/server"

import { authWithIntern as auth } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { PresenceSchema } from "@/lib/schemas/push"

/**
 * 「이 기기에서 쓰는 중」 신호. 창이 보이고 포커스된 채 화면을 만질 때 1분에 한 번까지 온다(components/push-presence.tsx).
 * 사람마다 한 줄을 지금 시각으로 덮는다 — 마지막으로 신호를 보낸 기기가 쓰는 기기다.
 *
 * active=false 는 그 기기의 창이 가려지거나 화면이 잠겼다는 신호다. 그 기기가 지금 쓰는 기기로 적혀 있을 때만
 * 줄을 지운다 — 다른 기기에서 막 쓰기 시작한 신호를 늦게 온 「가려짐」 이 지우지 않게.
 * 푸시가 이것을 어떻게 쓰는지: lib/push-routing.ts routeDevices
 */
export async function POST(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: "인증 필요" }, { status: 401 })
  }
  const userId = session.user.id

  // sendBeacon 은 text/plain 으로 올 수 있어 본문을 직접 읽는다
  const parsed = PresenceSchema.safeParse(await req.text().then((t) => JSON.parse(t)).catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: "신호가 올바르지 않습니다" }, { status: 400 })
  }
  const endpoint = parsed.data.endpoint ?? null

  if (!parsed.data.active) {
    await prisma.pushPresence.deleteMany({ where: { userId, endpoint } })
    return NextResponse.json({ ok: true })
  }

  const now = new Date()
  const data = { activeAt: now, endpoint }
  await Promise.all([
    prisma.pushPresence.upsert({ where: { userId }, create: { userId, ...data }, update: data }),
    // 「가장 최근에 사용한 휴대폰」 — 기본 순서가 이 값을 본다
    endpoint
      ? prisma.pushSubscription.updateMany({ where: { endpoint, userId }, data: { lastUsedAt: now } })
      : Promise.resolve(),
  ])
  return NextResponse.json({ ok: true })
}
