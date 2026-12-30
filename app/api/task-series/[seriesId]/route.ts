import { NextRequest, NextResponse } from "next/server"
import { apiError, parseJson } from "@/lib/api"
import { auth } from "@/lib/auth"
import { SeriesPatchSchema } from "@/lib/schemas/task-series"
import { updateSeries } from "@/lib/task-series-server"

/** 남은 회차 고치기 · 반복 멈추기 — 지시자만(lib/task-series-server.ts updateSeries 가 막는다) */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ seriesId: string }> }) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const { seriesId } = await params
  const parsed = SeriesPatchSchema.safeParse(await parseJson(req))
  if (!parsed.success) return apiError(400, parsed.error.issues[0]?.message ?? "잘못된 요청")
  const r = await updateSeries(seriesId, session.user.id, parsed.data)
  return r.ok ? NextResponse.json(r.view) : apiError(r.status, r.error)
}
