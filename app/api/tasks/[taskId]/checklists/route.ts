import { NextRequest, NextResponse } from "next/server"
import { authWithIntern as auth } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { principalFor } from "@/lib/access/principal"
import { canReadTaskId } from "@/lib/task-access-server"
import { apiError, parseJson } from "@/lib/api"
import { addChecklistItem, deleteChecklistItem, updateChecklistItem } from "@/lib/checklists"

interface Props {
  params: Promise<{ taskId: string }>
}

/**
 * 인턴 범위 — 업무가 범위 밖이면 없는 것과 같은 답(404). 항목 id 로 고칠 때는 그 항목이 이 업무 · 범위 안 업무의 것이어야 한다.
 * 직원은 그대로 통과(null).
 */
async function internBlock(userId: string, taskId: string, checklistId?: string): Promise<Response | null> {
  const principal = await principalFor(userId)
  if (principal.kind === "none") return apiError(401, "인증 필요")
  // 「참여자만」 업무는 참여자가 아니면 없는 업무와 같은 답(lib/task-visibility.ts)
  if (!(await canReadTaskId(taskId, userId))) return apiError(404, "업무를 찾을 수 없습니다")
  if (principal.kind !== "intern") return null
  const scope = principal.scope
  if (!scope.taskIds.has(taskId)) return apiError(404, "업무를 찾을 수 없습니다")
  if (checklistId) {
    const item = await prisma.checklist.findUnique({ where: { id: checklistId }, select: { taskId: true } })
    if (!item || !scope.taskIds.has(item.taskId)) return apiError(404, "항목을 찾을 수 없습니다")
  }
  return null
}

export async function POST(req: NextRequest, { params }: Props) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")

  const { taskId } = await params
  const blocked = await internBlock(session.user.id, taskId)
  if (blocked) return blocked
  const body = await parseJson<{ name?: string }>(req)
  if (!body) return apiError(400, "잘못된 JSON 요청")
  const { name } = body

  if (!name?.trim()) {
    return apiError(400, "name 필수")
  }

  // 알맹이는 lib/checklists 에 있다 — MCP(update_checklist)도 같은 함수를 부른다.
  const checklist = await addChecklistItem(taskId, name, session.user.id)
  return NextResponse.json(checklist, { status: 201 })
}

export async function PATCH(req: NextRequest, { params }: Props) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const { taskId } = await params

  const body = await parseJson<{ id?: string; done?: boolean; memo?: string; name?: string }>(req)
  if (!body) return apiError(400, "잘못된 JSON 요청")
  const { id, done, memo, name } = body

  if (!id) return apiError(400, "id 필수")
  const blocked = await internBlock(session.user.id, taskId, id)
  if (blocked) return blocked

  const checklist = await updateChecklistItem(id, { done, memo, name }, session.user.id)
  return NextResponse.json(checklist)
}

export async function DELETE(req: NextRequest, { params }: Props) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const { taskId } = await params

  const { searchParams } = new URL(req.url)
  const id = searchParams.get("id")
  if (!id) return apiError(400, "id 필수")
  const blocked = await internBlock(session.user.id, taskId, id)
  if (blocked) return blocked

  await deleteChecklistItem(id, session.user.id)
  return NextResponse.json({ ok: true })
}
