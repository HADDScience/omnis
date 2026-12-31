import { randomBytes } from "crypto"
import { ensureTaskRoom } from "@/lib/task-room"
import { SeriesPlanSchema } from "@/lib/schemas/task-series"
import { deadlineAt } from "@/lib/task-series"
import { firstRound, saveSeries, seriesProblem } from "@/lib/task-series-server"
import { loadTaskOrigin, postTaskInstruction } from "@/lib/task-origin"
import { NextRequest, NextResponse } from "next/server"
import { prisma, prismaAll } from "@/lib/db"
import { taskVisibleWhere } from "@/lib/task-visibility"
import { createNotification } from "@/lib/notifications"
import { authWithIntern as auth } from "@/lib/auth"
import { principalFor, internMessageWhere } from "@/lib/access/principal"
import { internTaskRow } from "@/lib/access/intern-task"
import { internCreateParentError } from "@/lib/task-tree"
import { syncEmbeddingsSafe } from "@/lib/embeddings"
import { apiError, parseJson, writeActivity } from "@/lib/api"
import { normalizeName } from "@/lib/name-match"
import { normalizeProjectName } from "@/lib/project-name"
import { findOrCreateProduct, findOrCreateProject } from "@/lib/project-resolve"
import { recordTaskEvents } from "@/lib/task-events"
import { assignmentTargets } from "@/lib/notify-rules"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { PUBLIC_FILE_WHERE } from "@/lib/file-access"
import { PUBLIC_MESSAGE_WHERE, visibleMessageWhere } from "@/lib/chat-rooms"
import type { Prisma, Priority } from "@/generated/prisma/client"
import { ACTIVE_MEMBER_WHERE } from "@/lib/active-members"

export async function GET(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) {
    return apiError(401, "인증 필요")
  }
  const principal = await principalFor(session.user.id)
  if (principal.kind === "none") return apiError(401, "인증 필요")
  const intern = principal.kind === "intern" ? principal.scope : null

  const { searchParams } = new URL(req.url)
  const ownerId = searchParams.get("ownerId")
  const status = searchParams.get("status")
  const projectId = searchParams.get("projectId")

  const where: Record<string, unknown> = { archived: false }
  // 담당자 필터: 그 사람이 담당자 중 하나인 업무
  if (ownerId) where.assignees = { some: { userId: ownerId } }
  if (status) where.status = status
  if (projectId) where.projectId = projectId
  // 인턴은 자기 업무와 그 하위만
  if (intern) where.id = { in: [...intern.taskIds] }

  // #12: TaskCategory 폐기. category include/filter 제거.
  // 「참여자만」 업무는 그 업무 참여자에게만(lib/task-visibility.ts)
  const tasks = await prismaAll.task.findMany({
    where: { AND: [where, taskVisibleWhere(session.user.id)] },
    orderBy: { createdAt: "desc" },
    include: {
      assignees: { select: { user: { select: { id: true, name: true } } } },
      instructor: { select: { id: true, name: true } },
      checklists: { orderBy: { createdAt: "asc" } },
      project: {
        select: {
          id: true,
          name: true,
          product: { select: { id: true, name: true, color: true } },
        },
      },
      // 글 수도 볼 수 있는 방의 글만 센다 — 참여자 전용 방에서 카드에 이어진 줄 수가 드러나지 않게
      _count: {
        select: {
          messages: { where: intern ? internMessageWhere(session.user.id, intern) : visibleMessageWhere(session.user.id) },
          files: true,
        },
      },
    },
  })

  // 인턴에게는 프로젝트와 범위 밖 상위를 이름도 id 도 내보내지 않는다 — 다른 업무 · 위 업무가 드러나는 실마리다
  return NextResponse.json(intern ? tasks.map((t) => internTaskRow(t, intern)) : tasks)
}

function generateSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^\w\s가-힣]/g, "")
    .replace(/\s+/g, "-")
    .slice(0, 50)
}

function resolveDeadlineLabel(label: string | null | undefined): Date | null {
  if (!label) return null
  const now = new Date()
  now.setHours(23, 59, 59, 999)
  if (label === "오늘") return now
  if (label === "내일") {
    const d = new Date(now)
    d.setDate(d.getDate() + 1)
    return d
  }
  const dDay = label.match(/^D-(\d+)$/)
  if (dDay) {
    const d = new Date(now)
    d.setDate(d.getDate() + Number(dDay[1]))
    return d
  }
  const iso = label.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (iso) {
    return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), 23, 59, 59, 999)
  }
  return null
}

interface CreateTaskBody {
  /** 공개 범위 — 없으면 PUBLIC */
  visibility?: string
  name?: string
  background?: string
  productId?: string
  priority?: Priority
  sourceMessages?: Prisma.InputJsonValue
  messageIds?: string[]
  /** 담당자 ID 배열. 한 업무를 여러 명이 함께 맡을 수 있다. */
  ownerIds?: string[]
  checklists?: { name: string }[]
  projectId?: string
  /** 담당자 이름 배열 (슬래시 명령·AI 초안). 서버가 ID로 해석한다. */
  ownerNames?: string[]
  projectName?: string
  deadlineLabel?: string
  checklist?: string[]
  rawCommand?: string
  postToChat?: boolean
  /** 지시한 방 — 지시 글과 카드가 이 방에 올라간다. 없으면 업무방(lib/task-origin.ts) */
  roomId?: string
  instruction?: string
  /**
   * 신규 제품·프로젝트 초안. 예전에는 클라이언트가 /api/products → /api/projects → /api/tasks
   * 세 번을 따로 호출해, 마지막이 실패하면 앞의 둘이 고아로 남았다(인수인계 §5-B-2).
   * 여기로 함께 보내면 셋이 한 트랜잭션에서 만들어지고, 실패하면 함께 사라진다.
   */
  newProduct?: { name?: string; color?: string }
  newProject?: { name?: string; purpose?: string; goal?: string }
  /** 상위 업무. 주면 하위 업무가 되고, 프로젝트를 따로 주지 않으면 상위의 프로젝트를 따른다 */
  parentTaskId?: string | null
  /** 반복 — 회차 목록(SeriesPlanSchema). 담당 · 마감은 첫 회차의 것을 쓴다(lib/task-series.ts) */
  series?: unknown
}

/** 원문 묶음에서 공개 방 글만 남긴다. 어느 글인지 모르는 줄은 함께 온 messageIds 가 모두 공개일 때만 둔다 */
async function publicSourceMessages(source: Prisma.InputJsonValue | undefined, messageIds: string[] | undefined): Promise<Prisma.InputJsonValue | undefined> {
  if (!Array.isArray(source) || source.length === 0) return undefined
  const rows = source as { id?: unknown }[]
  const idOf = (x: { id?: unknown } | null) => (x && typeof x.id === "string" ? x.id : null)
  const given = Array.isArray(messageIds) ? messageIds : []
  const ids = [...new Set([...given, ...rows.map(idOf).filter((v): v is string => !!v)])]
  const open = new Set((await prisma.chatMessage.findMany({ where: { id: { in: ids }, ...PUBLIC_MESSAGE_WHERE }, select: { id: true } })).map((m) => m.id))
  const allOpen = given.length > 0 && given.every((id) => open.has(id))
  const kept = rows.filter((x) => { const id = idOf(x); return id ? open.has(id) : allOpen })
  return kept.length ? (kept as Prisma.InputJsonValue) : undefined
}

export async function POST(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) {
    return apiError(401, "인증 필요")
  }

  const principal = await principalFor(session.user.id)
  if (principal.kind === "none") return apiError(401, "인증 필요")
  const intern = principal.kind === "intern" ? principal.scope : null

  const body = await parseJson<CreateTaskBody>(req)
  if (!body) return apiError(400, "잘못된 JSON 요청")
  if (intern) {
    // 인턴은 프로젝트 · 제품을 고르지 않는다(회사 전체 목록이다). 상위가 있으면 상위의 프로젝트를 따른다
    if (body.projectId || body.projectName?.trim() || body.productId || body.newProject?.name?.trim() || body.newProduct?.name?.trim()) {
      return apiError(400, "프로젝트는 고를 수 없습니다")
    }
    // 채팅 글을 업무에 잇거나 전사방에 올리지 않는다 — 범위 밖 글이 업무 스레드로 들어온다
    body.messageIds = undefined
    body.postToChat = false
  }
  // 반복 — 첫 회차만 지금 만들고 나머지는 차례가 오면 만든다. 인턴은 상위 업무 아래로만 만들 수 있어 열지 않는다
  const seriesIn = body.series ? SeriesPlanSchema.safeParse(body.series) : null
  if (seriesIn && intern) return apiError(403, "반복 업무는 만들 수 없습니다")
  if (seriesIn && !seriesIn.success) return apiError(400, seriesIn.error.issues[0]?.message ?? "반복 값이 잘못되었습니다")
  const series = seriesIn?.data ?? null
  if (series) {
    const bad = await seriesProblem(series)
    if (bad) return apiError(400, bad)
    body.ownerIds = firstRound(series).assigneeIds
    body.ownerNames = undefined
  }
  // 지시한 방 — 부른 사람이 읽을 수 있는 방만. 업무를 만들기 전에 본다
  const origin = body.postToChat && body.roomId ? await loadTaskOrigin(String(body.roomId), session.user.id) : null
  if (body.postToChat && body.roomId && !origin) return apiError(404, "방을 찾을 수 없습니다")
  const parentTaskId = typeof body.parentTaskId === "string" && body.parentTaskId ? body.parentTaskId : null
  let parentProjectId: string | null = null
  // 인턴은 범위 안 업무의 하위로만 만든다 — 상위 없이 만들면 범위 밖 뿌리가 생긴다(lib/task-tree.ts)
  if (intern) {
    const err = internCreateParentError(intern, parentTaskId)
    if (err) return apiError(400, err)
  }
  if (parentTaskId) {
    const parent = await prisma.task.findUnique({ where: { id: parentTaskId }, select: { projectId: true } })
    if (!parent) return apiError(400, "상위 업무를 찾을 수 없습니다")
    parentProjectId = parent.projectId
  }
  // categoryId는 #12로 폐기 (UI/AI 미사용). DB 컬럼은 Phase 4 drop 예정.
  const {
    name,
    background,
    productId,
    priority,
    messageIds,
  } = body
  // 카드에 실리는 원문(sourceMessages)도 공개 글만 — 단톡방 · 1:1 의 말이 방 밖 사람이 보는 카드로 새지 않게
  const sourceMessages = await publicSourceMessages(body.sourceMessages, messageIds)
  let { checklists, projectId } = body
  const { ownerIds, ownerNames, projectName, deadlineLabel, checklist, rawCommand, postToChat, instruction, newProduct, newProject } = body
  // 공개 범위 — 「참여자만」(MEMBERS)은 카드 · 업무방 대화 · 첨부를 지시자 · 담당자만 본다(lib/task-visibility.ts). 만들 때만 정한다
  if (body.visibility !== undefined && body.visibility !== "PUBLIC" && body.visibility !== "MEMBERS") {
    return NextResponse.json({ error: "visibility 는 PUBLIC · MEMBERS 중 하나입니다" }, { status: 400 })
  }
  const visibility: "PUBLIC" | "MEMBERS" = body.visibility === "MEMBERS" ? "MEMBERS" : "PUBLIC"

  // TaskCmdModal에서 이름 기반으로 전달된 경우 ID 해석
  // 존칭("우창님")·약칭("우창")도 흡수 — 완전 일치 우선, 없으면 정규화한 이름의 부분 일치
  // 담당자는 여러 명일 수 있다 — "인턴들 각자 ~해주세요" 같은 지시가 흔하다.
  // 같은 id 가 두 번 오면 TaskAssignee 복합 키가 충돌해 업무 생성이 500 으로 끝난다 — 처음부터 한 번씩만
  const assigneeIds: string[] = Array.isArray(ownerIds)
    ? [...new Set(ownerIds.filter((v: unknown): v is string => typeof v === "string" && v.length > 0))]
    : []

  // 이름으로 전달된 담당자를 ID로 해석 (슬래시 명령·AI 초안).
  // 존칭("우창님")·약칭("우창")도 흡수 — 완전 일치 우선, 없으면 정규화한 이름의 부분 일치
  for (const raw of Array.isArray(ownerNames) ? ownerNames : []) {
    const exactName = String(raw ?? "").trim()
    if (!exactName) continue
    const norm = normalizeName(exactName)
    const user = await prisma.user.findFirst({
      // 재직자 중에서만 — 없으면 건너뛴다. 예전에는 퇴사자 이름이 그대로 담당으로 들어갔다
      where: { ...ACTIVE_MEMBER_WHERE, ...(norm ? { OR: [{ name: exactName }, { name: { contains: norm } }] } : { name: exactName }) },
      select: { id: true },
    })
    if (user && !assigneeIds.includes(user.id)) assigneeIds.push(user.id)
  }
  // 이름으로만 프로젝트가 전달된 경우(현재 UI는 projectId를 보내므로 예비 경로).
  // 예전에는 부분 일치(contains)로 찾았는데, "AI 과제"가 "AI 과제, 과제비 처리"에도 걸리는 등
  // 어느 것이 매칭될지 비결정적이었다. 정규화 후 완전 일치만 인정한다.
  // 못 찾으면 조용히 null로 두지 않고 400으로 알린다 — 사용자는 프로젝트를 지정했다고 믿기 때문.
  if (!projectId && projectName?.trim()) {
    const normalized = normalizeProjectName(projectName)
    const candidates = await prisma.project.findMany({
      where: { archived: false },
      select: { id: true, name: true },
    })
    const matched = candidates.find((c) => normalizeProjectName(c.name) === normalized)
    if (!matched) {
      return apiError(400, `'${projectName.trim()}' 프로젝트를 찾을 수 없습니다. 프로젝트를 먼저 생성해 주세요.`)
    }
    projectId = matched.id
  }

  if (!name?.trim() || assigneeIds.length === 0) {
    return apiError(400, "name, 담당자 최소 1명 필수")
  }
  const activeCount = await prisma.user.count({ where: { id: { in: assigneeIds }, ...ACTIVE_MEMBER_WHERE } })
  if (activeCount !== assigneeIds.length) return apiError(400, "담당자 중에 재직 중이 아닌 사람이 있습니다")

  // TaskCmdModal이 보낸 `checklist: string[]` → `checklists: {name}[]` 정규화
  if (!checklists && Array.isArray(checklist)) {
    checklists = checklist.map((n: string) => ({ name: n }))
  }

  const deadline = series ? deadlineAt(firstRound(series).dueDate) : resolveDeadlineLabel(deadlineLabel)

  // 고유 slug 생성.
  // 조회 후 삽입(check-then-insert)은 동시 요청에서 둘 다 "없음"을 보고 같은 slug를 넣어
  // Task.slug @unique 위반으로 500이 난다. 유니크 위반을 잡아 접미사를 붙여 재시도한다.
  const baseSlug = generateSlug(name)
  const instructorId = session.user.id

  const wantsNewProduct = !!newProduct?.name?.trim()
  const wantsNewProject = !!newProject?.name?.trim()

  /**
   * 제품 → 프로젝트 → 업무를 한 트랜잭션에서 만든다.
   * 업무 생성이 실패하면 앞서 만든 제품·프로젝트도 함께 롤백된다.
   *
   * slug 유니크 위반(P2002)은 트랜잭션 전체를 중단시키므로, 재시도는
   * 트랜잭션 안이 아니라 **바깥에서** 새 slug로 다시 연다.
   * 롤백된 제품·프로젝트는 다시 만들어도 중복되지 않는다 —
   * findOrCreate* 가 이름으로 멱등하기 때문이다.
   */
  const runCreate = (slug: string) =>
    prisma.$transaction(async (tx) => {
      let finalProductId = productId || null
      let finalProjectId = projectId || (wantsNewProject ? null : parentProjectId)
      let createdProduct: { name: string; reused: boolean } | null = null
      let createdProject: { name: string; reused: boolean } | null = null

      if (wantsNewProduct) {
        const r = await findOrCreateProduct(tx, newProduct!.name!, newProduct!.color ?? null)
        finalProductId = r.product.id
        createdProduct = { name: r.product.name, reused: r.reused }
      }

      if (wantsNewProject) {
        const r = await findOrCreateProject(tx, {
          name: newProject!.name!,
          productId: finalProductId,
          purpose: newProject!.purpose ?? null,
          goal: newProject!.goal ?? null,
        })
        finalProjectId = r.project.id
        createdProject = { name: r.project.name, reused: r.reused }
        // 기존 프로젝트를 재사용했다면 그 프로젝트의 제품을 따른다.
        if (r.reused && r.project.product) finalProductId = r.project.product.id
      }

      const created = await tx.task.create({
        data: {
          name: name.trim(),
          slug,
          assignees: { create: assigneeIds.map((userId) => ({ userId })) },
          instructorId,
          visibility,
          projectId: finalProjectId,
          productId: finalProductId,
          parentTaskId,
          priority: priority || "NORMAL",
          background: background || instruction || null,
          sourceMessages,
          deadline: deadline || null,
          status: "TODO",
          checklists: checklists?.length
            ? {
                create: checklists.map((cl: { name: string }) => ({ name: cl.name })),
              }
            : undefined,
        },
        include: {
          assignees: { select: { user: { select: { id: true, name: true } } } },
          instructor: { select: { id: true, name: true } },
          checklists: true,
        },
      })
      await recordTaskEvents(created.id, instructorId, "web", [
        { field: "created", before: null, after: { status: created.status, assignees: assigneeIds, deadline: created.deadline } },
      ], tx)
      if (series) {
        await saveSeries(tx, {
          plan: series,
          taskId: created.id,
          name: created.name,
          instructorId,
          roomId: origin?.id ?? null,
          visibility,
          projectId: created.projectId,
          productId: created.productId,
          parentTaskId,
          priority: created.priority,
          background: created.background,
          checklist: (checklists ?? []).map((c) => c.name),
        })
      }

      return { task: created, createdProduct, createdProject }
    })

  let task
  let createdProduct: { name: string; reused: boolean } | null = null
  let createdProject: { name: string; reused: boolean } | null = null
  for (let attempt = 0; ; attempt++) {
    const slug = attempt === 0 ? baseSlug : `${baseSlug}-${randomBytes(3).toString("hex")}`
    try {
      const r = await runCreate(slug)
      task = r.task
      createdProduct = r.createdProduct
      createdProject = r.createdProject
      break
    } catch (err) {
      // Prisma는 type-only import이므로 instanceof 대신 코드로 판별한다 (P2002 = 유니크 위반)
      const e = err as { code?: string; meta?: { target?: string[] } }
      const isSlugConflict = e.code === "P2002" && (e.meta?.target?.includes("slug") ?? true)
      if (!isSlugConflict || attempt >= 5) throw err
    }
  }

  // 업무 지시에 사용된 메시지들 마킹 + 첨부 파일 연결
  if (messageIds?.length) {
    await prisma.chatMessage.updateMany({
      // 참여자만 보는 방의 글은 업무에 잇지 않는다 — 업무 카드는 전원이 본다
      where: { id: { in: messageIds }, ...PUBLIC_MESSAGE_WHERE },
      data: { isTaskInstruction: true, taskId: task.id, changedAt: new Date() },
    })

    // 선택된 메시지에 첨부된 파일을 업무에도 연결
    // 참여자만 보는 방의 파일은 업무 첨부로 옮기지 않는다(lib/file-access.ts)
    await prisma.file.updateMany({
      where: { messageId: { in: messageIds }, ...PUBLIC_FILE_WHERE },
      data: { taskId: task.id },
    })
  }

  // 담당자 전원에게 알림 — 수락(확인)하기 전까지 사라지지 않는다.
  // 지시가 도착한 사실만 통보하고 끝내면 "확인 안 한 업무"가 조용히 쌓인다(인수인계 §4-2).
  // 받는 사람 규칙(자기 지정 · 중복 · 시스템 계정 제외)은 모든 지정 경로가 같은 함수를 쓴다(lib/notify-rules.ts)
  const instructorName = session.user.name
  for (const userId of assignmentTargets({ previous: [], next: assigneeIds, actorId: instructorId, systemUserId: SYSTEM_USER_ID })) {
    await createNotification(
      userId,
      "task_assigned",
      `새 업무: ${task.name}`,
      `${instructorName}님이 업무를 지시했습니다.`,
      task.id,
      "accept_task"
    )
  }

  // 업무방(TASK, id = 업무 id)과 참여자(지시 · 담당)를 만든다 — 업무 글은 이 방에 저장한다(lib/task-room.ts, 2026-12-28)
  await ensureTaskRoom(task.id)

  // TaskCmdModal의 postToChat=true → 지시 글과 카드를 올린다. 지시한 방이 있으면 그 방, 없으면 업무방(lib/task-origin.ts)
  const postedIn =
    postToChat && rawCommand
      ? await postTaskInstruction({
          task: { id: task.id, slug: task.slug, visibility },
          author: { id: instructorId, name: instructorName ?? "" },
          assigneeIds,
          text: rawCommand,
          origin,
        })
      : null

  await syncEmbeddingsSafe("TASK", task.id, session.user.id)
  await writeActivity({
    userId: session.user.id,
    action: "task.created",
    entity: "TASK",
    entityId: task.id,
    title: `업무 생성: ${task.name}`,
  })

  // 클라이언트가 "신규 프로젝트 생성" 대신 "기존 프로젝트에 연결"이라고
  // 정확히 알릴 수 있도록 무엇을 새로 만들고 무엇을 재사용했는지 함께 돌려준다.
  return NextResponse.json(
    { ...(intern ? internTaskRow(task, intern) : task), _created: { product: createdProduct, project: createdProject }, _postedIn: postedIn },
    { status: 201 }
  )
}
