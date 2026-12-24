import { createHash } from "node:crypto"
import { NextRequest, NextResponse } from "next/server"

import { authWithIntern as auth } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { hostOf } from "@/lib/push"
import { isPresenceActive, orderDevices } from "@/lib/push-routing"
import { DevicePatchSchema } from "@/lib/schemas/push"

/**
 * 설정 › 알림 받는 기기. 자기 기기만 보고 고친다.
 *
 * endpoint 는 화면에 보내지 않는다. 「이 기기」 를 가리는 데는 endpoint 의 SHA-256 앞 16자(key)를 쓴다 —
 * 브라우저가 자기 endpoint 로 같은 값을 계산해 맞춰 본다(components/settings/push-devices.tsx).
 */
const keyOf = (endpoint: string) => createHash("sha256").update(endpoint).digest("hex").slice(0, 16)

export async function GET() {
  const session = await auth()
  if (!session?.user?.id) return NextResponse.json({ error: "인증 필요" }, { status: 401 })
  const userId = session.user.id

  const [subs, presence] = await Promise.all([
    prisma.pushSubscription.findMany({ where: { userId } }),
    prisma.pushPresence.findUnique({ where: { userId } }),
  ])
  const ordered = orderDevices(subs)
  const position = new Map(ordered.map((d, i) => [d.id, i]))
  const activeEndpoint = isPresenceActive(presence, new Date()) ? presence?.endpoint : null
  // 받는 순서대로, 끈 기기는 맨 뒤에
  const devices = [...ordered, ...subs.filter((s) => !s.enabled)].map((s) => ({
    id: s.id,
    key: keyOf(s.endpoint),
    name: s.deviceName ?? "알 수 없는 기기",
    kind: s.deviceKind,
    enabled: s.enabled,
    position: position.get(s.id) ?? null,
    active: activeEndpoint === s.endpoint,
    createdAt: s.createdAt,
    lastReceivedAt: s.lastReceivedAt,
    lastSuccessAt: s.lastSuccessAt,
    lastFailureAt: s.lastFailureAt,
    lastFailureReason: s.lastFailureReason,
    host: hostOf(s.endpoint),
  }))
  return NextResponse.json({ devices })
}

export async function PATCH(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) return NextResponse.json({ error: "인증 필요" }, { status: 401 })
  const userId = session.user.id

  const parsed = DevicePatchSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: "요청이 올바르지 않습니다" }, { status: 400 })

  if ("order" in parsed.data) {
    const order = parsed.data.order
    const mine = await prisma.pushSubscription.findMany({ where: { userId }, select: { id: true } })
    const myIds = new Set(mine.map((m) => m.id))
    // 남의 기기 id 가 섞이거나 같은 기기가 두 번 오면 거절한다
    if (new Set(order).size !== order.length || order.some((id) => !myIds.has(id))) {
      return NextResponse.json({ error: "기기 목록이 맞지 않습니다" }, { status: 400 })
    }
    await prisma.$transaction(
      order.map((id, rank) => prisma.pushSubscription.updateMany({ where: { id, userId }, data: { rank } }))
    )
    return NextResponse.json({ ok: true })
  }

  const { id, enabled } = parsed.data
  const r = await prisma.pushSubscription.updateMany({ where: { id, userId }, data: { enabled } })
  if (r.count === 0) return NextResponse.json({ error: "기기를 찾지 못했습니다" }, { status: 404 })
  return NextResponse.json({ ok: true })
}

export async function DELETE(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) return NextResponse.json({ error: "인증 필요" }, { status: 401 })
  const userId = session.user.id

  const id = new URL(req.url).searchParams.get("id")
  const sub = id ? await prisma.pushSubscription.findFirst({ where: { id, userId } }) : null
  if (!sub) return NextResponse.json({ error: "기기를 찾지 못했습니다" }, { status: 404 })

  await prisma.$transaction([
    prisma.pushSubscriptionRemoval.create({
      data: {
        userId,
        deviceKind: sub.deviceKind,
        deviceName: sub.deviceName,
        endpointHost: hostOf(sub.endpoint),
        reason: "user",
        subscribedAt: sub.createdAt,
      },
    }),
    prisma.pushSubscription.deleteMany({ where: { id: sub.id } }),
  ])
  return NextResponse.json({ ok: true })
}
