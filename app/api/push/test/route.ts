import { NextRequest, NextResponse } from "next/server"

import { authWithIntern as auth } from "@/lib/auth"
import { deliverPush, sendPushToUser } from "@/lib/push"
import { PushTestSchema } from "@/lib/schemas/push"

/**
 * 자기 자신에게 시험 푸시를 보낸다.
 *
 * 이것이 없으면 "알림이 오는가"를 확인하려고 남이 업무를 지시해 줄 때까지 기다려야 한다.
 * 특히 iOS 는 홈 화면에 추가해야만 오기 때문에, 제대로 됐는지 그 자리에서 확인할 길이 필요하다.
 * 남에게는 보내지 못한다 — 자기 userId 로만 나간다.
 *
 * deviceId 를 주면(설정 › 알림 받는 기기의 「시험」) 순서 규칙을 건너뛰고 그 기기로만 보낸다.
 * 없으면 실제 알림과 같은 규칙(쓰는 기기, 없으면 우선순위 첫 기기)으로 간다.
 */
export async function POST(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: "인증 필요" }, { status: 401 })
  }

  const parsed = PushTestSchema.safeParse(await req.json().catch(() => ({})))
  if (!parsed.success) return NextResponse.json({ error: "요청이 올바르지 않습니다" }, { status: 400 })
  const payload = {
    title: "Omnis 알림 시험",
    body: "이 알림이 보이면 이 기기는 준비된 것입니다.",
    tag: "omnis:test",
  }
  const result = parsed.data.deviceId
    ? await deliverPush([session.user.id], payload, null, { deviceId: parsed.data.deviceId })
    : await sendPushToUser(session.user.id, payload)

  // 로컬 검증(PUSH_DRY_RUN=1)은 푸시 서비스에 보내지 않는다 — 기록만 남았다고 알린다
  if (result.skipped === "dry_run") {
    return NextResponse.json({ ...result, note: "dry run — 기록만 남기고 보내지 않았습니다" })
  }
  if (result.skipped === "not_production") {
    return NextResponse.json({ ...result, note: "운영 배포가 아니라 보내지 않았습니다(lib/push-env.ts) — 기록만 남겼습니다" })
  }
  if (result.skipped === "unconfigured") {
    return NextResponse.json({ error: "서버에 푸시 키가 설정되지 않았습니다" }, { status: 503 })
  }
  if (result.sent === 0) {
    return NextResponse.json(
      { error: "보낼 구독이 없습니다. 알림을 다시 켜 보세요" },
      { status: 409 }
    )
  }
  return NextResponse.json(result)
}
