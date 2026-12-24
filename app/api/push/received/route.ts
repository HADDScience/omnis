import { NextRequest, NextResponse } from "next/server"

import { authWithIntern as auth } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { ReceivedSchema } from "@/lib/schemas/push"

/**
 * 기기가 푸시를 받았다는 신호 — service worker 가 push 를 받으면 보낸다(public/sw.js).
 * 같은 때 push_recv_s(받기까지 걸린 초) 측정 이벤트도 따로 간다. 여기는 「어느 기기가 마지막으로 받았나」 를 남긴다.
 * 자기 구독만 고친다 — sid 를 알아도 남의 기록은 바뀌지 않는다.
 */
export async function POST(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) return NextResponse.json({ error: "인증 필요" }, { status: 401 })

  const parsed = ReceivedSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: "요청이 올바르지 않습니다" }, { status: 400 })

  await prisma.pushSubscription.updateMany({
    where: { id: parsed.data.sid, userId: session.user.id },
    data: { lastReceivedAt: new Date() },
  })
  return new NextResponse(null, { status: 204 })
}
