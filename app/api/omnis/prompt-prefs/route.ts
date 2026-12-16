import { NextRequest, NextResponse } from "next/server"

import { authWithIntern as auth } from "@/lib/auth"
import { apiError, parseJson } from "@/lib/api"
import { myPromptKinds } from "@/lib/proactive/ask"
import { promptPrefs, setPromptPref } from "@/lib/proactive/store"
import { PromptPrefsPatchSchema } from "@/lib/schemas/omnis-prompt"

export const runtime = "nodejs"

/** 마이 → 알림 설정 「옴니스가 먼저 묻는 것」 — 종류별 켜기 · 끄기. 받는 사람이 아니면 404 */
export async function GET() {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const kinds = await myPromptKinds(session.user.id)
  if (kinds.length === 0) return apiError(404, "꺼져 있습니다")
  return NextResponse.json({ kinds: await promptPrefs(session.user.id, kinds) })
}

export async function PATCH(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const kinds = await myPromptKinds(session.user.id)
  if (kinds.length === 0) return apiError(404, "꺼져 있습니다")
  const parsed = PromptPrefsPatchSchema.safeParse(await parseJson(req))
  if (!parsed.success || !kinds.includes(parsed.data.kind)) return apiError(400, "잘못된 요청입니다")
  await setPromptPref(session.user.id, parsed.data.kind, parsed.data.on)
  return NextResponse.json({ kinds: await promptPrefs(session.user.id, kinds) })
}
