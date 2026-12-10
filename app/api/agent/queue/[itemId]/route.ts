import { NextRequest, NextResponse } from "next/server"
import { authWithIntern as auth } from "@/lib/auth"
import { apiError, parseJson } from "@/lib/api"
import { AgentQueueEditSchema } from "@/lib/schemas/agent"
import { editQueueItem, removeQueueItem } from "@/lib/agent/queue"

export const runtime = "nodejs"

/** 고치기 — 내 글, 아직 보내지 않은 것만. 이미 나갔거나 남의 글이면 409 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ itemId: string }> }) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const parsed = AgentQueueEditSchema.safeParse(await parseJson(req))
  if (!parsed.success) return apiError(400, parsed.error.issues[0]?.message ?? "잘못된 요청입니다")
  const { itemId } = await params
  if (!(await editQueueItem(itemId, session.user.id, parsed.data.content))) return apiError(409, "이미 보낸 글이에요")
  return NextResponse.json({ ok: true })
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ itemId: string }> }) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const { itemId } = await params
  if (!(await removeQueueItem(itemId, session.user.id))) return apiError(409, "이미 보낸 글이에요")
  return NextResponse.json({ ok: true })
}
