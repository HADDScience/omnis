import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"

import { apiError, parseJson } from "@/lib/api"
import { requireAdminApi } from "@/lib/admin-access-server"
import { flagsWritable, loadFlags, setFlag, setPeople } from "@/lib/flags"

export const runtime = "nodejs"

const Body = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("flag"), key: z.string().min(1), value: z.string().min(1).nullable() }),
  z.object({ kind: z.literal("people"), key: z.string().min(1), value: z.object({ ids: z.array(z.string().min(1)).max(200), all: z.boolean() }).nullable() }),
])

/** 기능 스위치 · 사람 대상의 지금 값과 출처. 관리자만 */
export async function GET() {
  const a = await requireAdminApi()
  if ("fail" in a) return a.fail
  return NextResponse.json(await loadFlags())
}

/** 하나 바꾸기(Global Config REST) — value null 이면 저장값을 지워 환경변수 · 기본값으로. 활동 기록에 남는다 */
export async function PUT(req: NextRequest) {
  const a = await requireAdminApi()
  if ("fail" in a) return a.fail
  if (!flagsWritable()) return apiError(409, "쓰기용 Vercel 토큰(VERCEL_FLAGS_TOKEN)이 없어 읽기만 됩니다")
  const parsed = Body.safeParse(await parseJson(req))
  if (!parsed.success) return apiError(400, parsed.error.issues[0]?.message ?? "잘못된 요청입니다")
  const b = parsed.data
  const r = b.kind === "flag" ? await setFlag(b.key, b.value, a.userId) : await setPeople(b.key, b.value, a.userId)
  if (!r.ok) return apiError(400, r.error)
  return NextResponse.json({ ...r, ...(await loadFlags()) })
}
