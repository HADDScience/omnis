import { NextResponse } from "next/server"
import { apiError } from "@/lib/api"
import { auth } from "@/lib/auth"
import { listSeries } from "@/lib/task-series-server"

/** 내가 지시했거나 담당인 반복 업무 */
export async function GET() {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  return NextResponse.json(await listSeries(session.user.id))
}
