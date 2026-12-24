import { NextRequest, NextResponse } from "next/server"

import { authWithIntern as auth } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { hostOf, pushConfigured } from "@/lib/push"
import { classifyDevice } from "@/lib/push-device"
import { SubscriptionSchema } from "@/lib/schemas/push"

/**
 * 웹 푸시 구독 등록·해제.
 *
 * 구독은 사람이 아니라 **기기마다** 하나다 (prisma `PushSubscription` 주석 참조).
 * 같은 endpoint 로 다시 오면 주인만 바꿔 준다 — 한 기기를 두 사람이 번갈아 쓰면
 * 나중에 켠 사람의 것이 된다. 그러지 않으면 unique 충돌로 구독이 아예 안 된다.
 *
 * 등록할 때 기기 종류 · 이름을 정한다(lib/push-device.ts). iPadOS 는 userAgent 가 Mac 과 같아서
 * 브라우저가 보낸 터치 지점 수(device.maxTouchPoints)로 가른다. 화면을 열 때마다 다시 등록해(PushPresence)
 * 판별이 늦게라도 맞춰진다.
 */

/** 화면이 "푸시를 쓸 수 있는 서버인가"를 묻는다. 공개 키가 없으면 구독 버튼을 띄우지 않는다. */
export async function GET() {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: "인증 필요" }, { status: 401 })
  }

  const count = await prisma.pushSubscription.count({ where: { userId: session.user.id } })
  return NextResponse.json({
    configured: pushConfigured(),
    publicKey: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? null,
    deviceCount: count,
  })
}

export async function POST(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: "인증 필요" }, { status: 401 })
  }

  const parsed = SubscriptionSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: "구독 정보가 올바르지 않습니다" }, { status: 400 })
  }
  const { endpoint, keys, device } = parsed.data

  const userAgent = req.headers.get("user-agent")?.slice(0, 300) ?? null
  const kind = classifyDevice(userAgent, device ?? {})
  const existing = await prisma.pushSubscription.findUnique({ where: { endpoint }, select: { userId: true } })
  const data = {
    userId: session.user.id,
    p256dh: keys.p256dh,
    auth: keys.auth,
    userAgent,
    // 기기 값 없이 다시 등록되면(옛 화면) 이미 정한 종류를 덮지 않는다
    ...(device || !existing ? { deviceKind: kind.kind, deviceName: kind.name } : {}),
    lastUsedAt: new Date(),
  }
  await prisma.pushSubscription.upsert({
    where: { endpoint },
    create: { endpoint, ...data },
    // 다른 사람의 기기였다면 그 사람이 정한 순서 · 끄기는 따라오지 않는다
    update: existing && existing.userId !== session.user.id ? { ...data, rank: null, enabled: true } : data,
  })

  return NextResponse.json({ ok: true })
}

export async function DELETE(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: "인증 필요" }, { status: 401 })
  }

  const endpoint = new URL(req.url).searchParams.get("endpoint")
  if (!endpoint) {
    return NextResponse.json({ error: "endpoint 필수" }, { status: 400 })
  }

  // 남의 구독은 지우지 못한다 — endpoint 를 알아내도 자기 것만 해제된다.
  const sub = await prisma.pushSubscription.findFirst({ where: { endpoint, userId: session.user.id } })
  if (sub) {
    await prisma.$transaction([
      prisma.pushSubscriptionRemoval.create({
        data: {
          userId: sub.userId,
          deviceKind: sub.deviceKind,
          deviceName: sub.deviceName,
          endpointHost: hostOf(sub.endpoint),
          reason: "user",
          subscribedAt: sub.createdAt,
        },
      }),
      prisma.pushSubscription.deleteMany({ where: { id: sub.id } }),
    ])
  }
  return NextResponse.json({ ok: true })
}
