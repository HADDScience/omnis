import { NextRequest, NextResponse } from "next/server"
import { apiError } from "@/lib/api"
import { mailUser } from "@/lib/mail/guard"
import { getThread } from "@/lib/mail/service"

export const runtime = "nodejs"

export async function GET(_req: NextRequest, { params }: { params: Promise<{ threadId: string }> }) {
  const me = await mailUser()
  if (!me) return apiError(404, "찾을 수 없습니다")
  const thread = await getThread(me.id, (await params).threadId)
  if (!thread) return apiError(404, "찾을 수 없습니다")
  return NextResponse.json(thread, { headers: { "Cache-Control": "no-store" } })
}
