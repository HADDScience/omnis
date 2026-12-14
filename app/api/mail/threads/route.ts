import { NextRequest, NextResponse } from "next/server"
import { apiError } from "@/lib/api"
import { mailUser } from "@/lib/mail/guard"
import { listThreads } from "@/lib/mail/service"

export const runtime = "nodejs"

export async function GET(req: NextRequest) {
  const me = await mailUser()
  if (!me) return apiError(404, "찾을 수 없습니다")
  const q = req.nextUrl.searchParams.get("q") ?? undefined
  return NextResponse.json({ threads: await listThreads(me.id, q) }, { headers: { "Cache-Control": "no-store" } })
}
