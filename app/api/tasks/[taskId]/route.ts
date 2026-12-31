import { after, NextRequest, NextResponse } from "next/server"
import { canReadTaskId } from "@/lib/task-access-server"
import { prisma, prismaAll } from "@/lib/db"
import { auth as staffAuth, authWithIntern as auth } from "@/lib/auth"
import { internMessageWhere, principalFor } from "@/lib/access/principal"
import { ancestorsOf, breadcrumbFor, childrenOf, internMoveError, setParent } from "@/lib/task-tree"
import { visibleMessageWhere } from "@/lib/chat-rooms"
import { deleteEmbeddingsSafe } from "@/lib/embeddings"
import { apiError, parseJson, writeActivity } from "@/lib/api"
import { TASK_STATUSES, updateTask, type UpdateTaskInput } from "@/lib/task-update"
import { ChildrenMoveSchema } from "@/lib/task-children-move"
import { askChildren, moveWithChildren } from "@/lib/task-children-move-server"

interface Props {
  params: Promise<{ taskId: string }>
}

export async function GET(_req: NextRequest, { params }: Props) {
  const session = await auth()
  if (!session?.user?.id) {
    return apiError(401, "인증 필요")
  }
  const principal = await principalFor(session.user.id)
  if (principal.kind === "none") return apiError(401, "인증 필요")
  const intern = principal.kind === "intern" ? principal.scope : null

  const { taskId } = await params
  // 인턴 범위 밖은 없는 업무와 같은 답
  if (intern && !intern.taskIds.has(taskId)) return apiError(404, "업무를 찾을 수 없습니다")
  // 「참여자만」 업무는 참여자가 아니면 없는 업무와 같은 답(lib/task-visibility.ts)
  if (!(await canReadTaskId(taskId, session.user.id))) return apiError(404, "업무를 찾을 수 없습니다")
  const task = await prismaAll.task.findUnique({
    where: { id: taskId },
    include: {
      assignees: { select: { user: { select: { id: true, name: true } } } },
      instructor: { select: { id: true, name: true } },
      checklists: { orderBy: { createdAt: "asc" } },
      messages: {
        // 카드는 전원이 보지만 글은 그 방을 볼 수 있는 사람에게만
        where: intern ? internMessageWhere(session.user.id, intern) : visibleMessageWhere(session.user.id),
        orderBy: { createdAt: "asc" },
        include: { author: { select: { id: true, name: true } } },
      },
      project: {
        select: {
          id: true,
          name: true,
          product: { select: { id: true, name: true, color: true } },
        },
      },
    },
  })

  if (!task) return apiError(404, "업무를 찾을 수 없습니다")

  // 위 · 아래 업무. 인턴은 범위 안인 상위만(빵부스러기도 범위 안 조상부터), 프로젝트 이름은 내보내지 않는다
  const [ancestors, children] = await Promise.all([ancestorsOf(taskId), childrenOf(taskId)])
  const path = breadcrumbFor(ancestors, intern)
  const parent = task.parentTaskId ? (path.find((a) => a.id === task.parentTaskId) ?? null) : null
  return NextResponse.json({
    ...task,
    ...(intern ? { project: null, projectId: null, parentTaskId: parent?.id ?? null } : {}),
    parent,
    ancestors: path,
    children: intern ? children.filter((c) => intern.taskIds.has(c.id)) : children,
  })
}

export async function PATCH(req: NextRequest, { params }: Props) {
  const session = await auth()
  if (!session?.user?.id) {
    return apiError(401, "인증 필요")
  }

  const { taskId } = await params
  const body = await parseJson<UpdateTaskInput & { parentTaskId?: string | null; children?: unknown }>(req)
  if (!body) return apiError(400, "잘못된 JSON 요청")

  const userId = session.user.id
  if (!userId) return apiError(401, "인증 필요")
  const principal = await principalFor(userId)
  if (principal.kind === "none") return apiError(401, "인증 필요")
  const intern = principal.kind === "intern" ? principal.scope : null
  if (intern && !intern.taskIds.has(taskId)) return apiError(404, "업무를 찾을 수 없습니다")
  if (!(await canReadTaskId(taskId, userId))) return apiError(404, "업무를 찾을 수 없습니다")

  const { parentTaskId, children, ...rest } = body

  // 보드에서 상위 업무를 옮길 때 — 하위 업무를 어떻게 할지(lib/task-children-move.ts). 상태만 바꾸는 요청에만 붙는다
  if (children !== undefined) {
    const choice = ChildrenMoveSchema.safeParse(children)
    const status = rest.status
    if (!choice.success || !status || !TASK_STATUSES.includes(status) || parentTaskId !== undefined || Object.keys(rest).length !== 1) {
      return apiError(400, "children 은 status 와만 함께 보냅니다 (ask · with · only)")
    }
    if (choice.data !== "only") {
      const mover = { userId, intern }
      const ask = await askChildren(taskId, status, mover)
      if (ask.ids.length > 0) {
        // 아직 아무것도 바꾸지 않았다 — 화면이 묻고 with · only 로 다시 보낸다
        if (choice.data === "ask") return NextResponse.json({ ask })
        const { movedIds, background } = await moveWithChildren(taskId, status, mover)
        after(background)
        return NextResponse.json({ id: taskId, status, movedIds })
      }
    }
  }

  // 인턴은 프로젝트 · 제품을 고르지 않는다 — 회사 전체 목록이다
  if (intern && (rest.projectId !== undefined || rest.productId !== undefined)) {
    return apiError(400, "프로젝트는 고를 수 없습니다")
  }

  // 상위 업무 옮기기 — 고리 판정은 lib/task-tree 의 트랜잭션 안에서
  if (parentTaskId !== undefined) {
    if (parentTaskId !== null && typeof parentTaskId !== "string") return apiError(400, "parentTaskId 는 업무 id 이거나 null 입니다")
    const nextParent = parentTaskId || null
    if (intern) {
      const own = await prisma.task.count({
        where: { id: taskId, OR: [{ instructorId: userId }, { assignees: { some: { userId } } }] },
      })
      const err = internMoveError({ scope: intern, taskId, parentId: nextParent, ownsTask: own > 0 })
      if (err) return apiError(400, err)
    }
    const moved = await setParent(taskId, nextParent)
    if (!moved.ok) return apiError(moved.status, moved.error)
  }

  // 알맹이는 lib/task-update 에 있다 — MCP(update_task)도 같은 함수를 부른다.
  if (Object.keys(rest).length === 0) {
    const task = await prismaAll.task.findUnique({ where: { id: taskId } })
    return NextResponse.json(task)
  }
  const result = await updateTask(taskId, userId, rest)
  if ("error" in result) return apiError(400, result.error)
  return NextResponse.json(result.task)
}

export async function DELETE(_req: NextRequest, { params }: Props) {
  // 보관은 직원만 — 인턴에게는 열지 않는다
  const session = await staffAuth()
  if (!session?.user?.id) {
    return apiError(401, "인증 필요")
  }

  const { taskId } = await params
  if (!(await canReadTaskId(taskId, session.user.id))) return apiError(404, "업무를 찾을 수 없습니다")

  const task = await prisma.task.update({
    where: { id: taskId },
    data: { archived: true },
  })
  await deleteEmbeddingsSafe("TASK", taskId)
  await writeActivity({
    userId: session.user.id,
    action: "task.archived",
    entity: "TASK",
    entityId: taskId,
    title: `업무 보관: ${task.name}`,
  })

  return NextResponse.json({ ok: true })
}
