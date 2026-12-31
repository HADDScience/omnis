import { authWithIntern as auth } from "@/lib/auth"
import { prismaAll } from "@/lib/db"
import { canReadTaskId } from "@/lib/task-access-server"
import { internFileWhere, internMessageWhere, principalFor } from "@/lib/access/principal"
import { ancestorsOf, breadcrumbFor, childrenOf } from "@/lib/task-tree"
import { scrubReplies } from "@/lib/access/where"
import { attachAwareText } from "@/lib/attachment-text"
import { NOT_EXTERNAL_WHERE } from "@/lib/external-speaker"
import { visibleMessageWhere } from "@/lib/chat-rooms"
import { visibleFileWhere } from "@/lib/file-access"
import { prisma } from "@/lib/db"
import { notFound } from "next/navigation"
import Link from "next/link"
import { Header } from "@/components/layout/header"
import { TaskDetail } from "./task-detail"
import { TaskTreePanel } from "./task-tree-panel"
import { StartWithOmnis } from "@/components/tasks/start-with-omnis"
import { TaskBackLink } from "@/components/tasks/task-back-link"
import { RegisterPanelTask } from "@/components/layout/right-panel-context"
import { CHAT_DELETED_TEXT } from "@/lib/constants"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { ACTIVE_MEMBER_WHERE } from "@/lib/active-members"
import { TaskSeriesPanel } from "@/components/tasks/task-series-panel"
import { seriesOfTask } from "@/lib/task-series-server"
import { threadTaskScope } from "@/lib/task-thread-scope-server"
import { threadTaskWhere } from "@/lib/task-thread-scope"
import { FORWARD_SELECT, forwardedMeetingCard, forwardViews } from "@/lib/chat-forward-view"
import { weeklyCardsFor } from "@/lib/weekly-report-cards"
import { isWeeklyReportTask } from "@/lib/weekly-report-format"
import { WeeklyReportButton } from "@/components/chat/weekly-report-button"

export const dynamic = "force-dynamic"

interface Props {
  params: Promise<{ taskId: string }>
}

export default async function TaskDetailPage({ params }: Props) {
  const session = await auth()
  if (!session?.user?.id) notFound()
  const { taskId } = await params
  const userId = session.user.id
  const principal = await principalFor(userId)
  if (principal.kind === "none") notFound()
  const intern = principal.kind === "intern" ? principal.scope : null
  // 인턴 범위 밖은 없는 업무와 같다
  if (intern && !intern.taskIds.has(taskId)) notFound()
  // 「참여자만」 업무는 참여자가 아니면 없는 업무와 같다(lib/task-visibility.ts)
  if (!(await canReadTaskId(taskId, userId))) notFound()
  const messageWhere = intern ? internMessageWhere(userId, intern) : visibleMessageWhere(userId)
  const fileWhere = intern ? internFileWhere(userId, intern) : visibleFileWhere(userId)
  // 오른쪽 패널 「이 업무」 스레드에는 읽을 수 있는 하위 업무(손자까지) 글도 섞는다(lib/task-thread-scope.ts). 카드 본문의 글은 이 업무 것만
  const scope = await threadTaskScope(taskId, userId)

  const [task, rawMessages, files, projects, users, ancestors, children, series] = await Promise.all([
    prismaAll.task.findUnique({
      where: { id: taskId },
      include: {
        assignees: { select: { user: { select: { id: true, name: true } } } },
        instructor: { select: { id: true, name: true } },
        checklists: { orderBy: [{ done: "asc" }, { createdAt: "asc" }] },
        project: {
          select: {
            id: true,
            name: true,
            product: { select: { id: true, name: true, color: true } },
          },
        },
      },
    }),
    prisma.chatMessage.findMany({
      // 참여자 전용 방의 글이 카드에 연결돼도 그 방 사람에게만
      where: { ...threadTaskWhere(scope.ids), ...NOT_EXTERNAL_WHERE, ...messageWhere },
      orderBy: { createdAt: "asc" },
      include: {
        author: { select: { id: true, name: true } },
        // 참여자 전용 방의 글이 카드에 연결돼도 첨부는 그 방 사람에게만(lib/file-access.ts)
        files: { where: fileWhere, select: { id: true, name: true, path: true, size: true, mimeType: true } },
        forward: FORWARD_SELECT,
        replyTo: { select: { id: true, content: true, deletedAt: true, _count: { select: { files: true } }, author: { select: { name: true } } } },
      },
    }),
    prisma.file.findMany({
      where: { taskId, ...fileWhere },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, path: true, size: true, mimeType: true, createdAt: true },
    }),
    // 인턴에게는 프로젝트 목록을 내리지 않는다 — 회사 전체 목록이다
    intern ? Promise.resolve([]) : prisma.project.findMany({
      where: { archived: false },
      select: {
        id: true,
        name: true,
        product: { select: { id: true, name: true, color: true } },
      },
    }),
    // 담당자·지시자를 고칠 때 고를 사람들. 🤖 시스템 계정과 퇴사자는 뺀다 — 이 업무에 이미 걸린 퇴사자는 화면이 붙여 준다
    prisma.user.findMany({
      where: { id: { not: SYSTEM_USER_ID }, ...ACTIVE_MEMBER_WHERE },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    ancestorsOf(taskId),
    childrenOf(taskId),
    seriesOfTask(taskId, userId, intern?.taskIds),
  ])
  // 인턴 — 범위 밖 글을 인용한 답장은 인용을 뺀다(lib/access/where.ts)
  // 단톡방 · 1:1 에서 지시한 업무는 그 방과 업무방에 카드가 하나씩 있다(lib/task-origin.ts) — 업무마다 하나만 보인다
  const carded = new Set<string>()
  const threadMessages = (await scrubReplies(rawMessages, userId)).filter((m) => {
    if (m.kind !== "TASK_CREATED" || !m.taskId) return true
    if (carded.has(m.taskId)) return false
    carded.add(m.taskId)
    return true
  })
  // 「새 업무」 카드는 표식(__TASK_CREATED__)뿐이라 피드백이 아니다
  const feedbackMessages = threadMessages.filter((m) => m.taskId === taskId && m.kind !== "TASK_CREATED")

  if (!task) notFound()

  // 빵부스러기 — 직원은 프로젝트 › 상위 업무들 › 이 업무, 인턴은 범위 안 상위부터(프로젝트 이름 없이)
  const path = breadcrumbFor(ancestors, intern)
  const visibleParentId = task.parentTaskId && path.some((a) => a.id === task.parentTaskId) ? task.parentTaskId : null
  const subtasks = intern ? children.filter((c) => intern.taskIds.has(c.id)) : children
  const projectLabel = intern ? null : task.project?.name ?? null

  const serialized = {
    ...task,
    project: intern ? null : task.project,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
    deadline: task.deadline?.toISOString() ?? null,
    workStart: task.workStart?.toISOString() ?? null,
    workEnd: task.workEnd?.toISOString() ?? null,
    completedAt: task.completedAt?.toISOString() ?? null,
    // 조인 테이블 모양을 화면이 쓰기 좋은 {id, name}[] 으로 편다
    assignees: task.assignees.map((a) => a.user),
    checklists: task.checklists.map((c) => ({
      ...c,
      createdAt: c.createdAt.toISOString(),
    })),
    feedbackMessages: feedbackMessages.map((m) => ({
      id: m.id,
      sourceId: m.sourceId,
      files: m.files.map((f) => f.id),
      content: m.content,
      author: m.author,
      isTaskInstruction: m.isTaskInstruction,
      createdAt: m.createdAt.toISOString(),
    })),
    files: files.map((f) => ({
      ...f,
      createdAt: f.createdAt.toISOString(),
    })),
  }

  // 지운 글은 자리만 남긴다 — 본문과 첨부는 넘기지 않는다(채팅 목록 API 와 같은 규칙)
  const [weekly, forwards] = await Promise.all([weeklyCardsFor(threadMessages), forwardViews(threadMessages, userId)])
  const sidebarMessages = threadMessages.map((m) => ({
    id: m.id,
    sourceId: m.sourceId,
    content: m.deletedAt ? CHAT_DELETED_TEXT : m.content,
    createdAt: m.createdAt.toISOString(),
    author: { id: m.author.id, name: m.author.name },
    isTaskInstruction: m.isTaskInstruction,
    kind: m.kind,
    // 하위 업무 글 — 어느 업무 글인지. 답장은 그 업무에 저장한다
    thread: (m.taskId && scope.children.get(m.taskId)) || null,
    files: m.deletedAt ? [] : m.files,
    weekly: weekly.get(m.id) ?? null,
    forward: forwards.get(m.id) ?? null,
    meeting: forwardedMeetingCard(m),
    editedAt: m.editedAt?.toISOString() ?? null,
    changedAt: m.changedAt?.toISOString() ?? null,
    deletedAt: m.deletedAt?.toISOString() ?? null,
    replyTo: m.replyTo
      ? {
          id: m.replyTo.id,
          authorName: m.replyTo.author.name,
          content: m.replyTo.deletedAt ? CHAT_DELETED_TEXT : attachAwareText(m.replyTo.content, m.replyTo._count.files).slice(0, 80),
        }
      : null,
  }))

  return (
    <>
      <Header
        lead={
          <>
            <TaskBackLink taskId={task.id} />
            <span className="truncate text-sm font-semibold">{task.name}</span>
          </>
        }
      />
      {/* 스레드는 오른쪽 패널이 맡는다. 여기서 자리를 차지하지 않는다 —
          예전에는 320px 을 고정으로 먹어 좁은 화면에서 본문이 34px 로 눌렸다.
          md 미만에는 패널이 없어 그 업무방으로 가는 링크를 둔다 */}
      <RegisterPanelTask id={task.id} name={task.name} messages={sidebarMessages} />
      <div className="flex flex-1 overflow-hidden">
        <div className="min-w-0 flex-1 overflow-auto">
          <Link
            href={`/chat/task/${task.id}`}
            data-task-room-link
            className="touch-target mx-4 mt-3 flex items-center justify-center rounded-xl border bg-card px-4 py-2.5 text-[14px] font-medium md:hidden"
          >
            이 업무 대화 보기
          </Link>
          {isWeeklyReportTask(task.name) && (
            <div className="mx-auto w-full max-w-3xl px-4 pt-3">
              <WeeklyReportButton roomId={task.id} taskId={task.id} />
            </div>
          )}
          {/* 옴니스 새 대화로 이 업무를 이어 간다 — 확인 한 번 뒤 첫 글이 저절로 보내진다(components/tasks/start-with-omnis.tsx) */}
          <div className="mx-auto w-full max-w-3xl px-4 pt-3">
            <StartWithOmnis
              task={{
                id: task.id,
                slug: task.slug,
                name: task.name,
                background: task.background,
                expectedResult: task.expectedResult,
                openChecklist: task.checklists.filter((c) => !c.done).map((c) => c.name),
              }}
            />
          </div>
          {(projectLabel || path.length > 0) && (
            <nav aria-label="업무 위치" className="mx-auto w-full max-w-3xl px-4 pt-3" data-task-breadcrumb>
              <ol className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                {projectLabel && <li className="truncate">{projectLabel}</li>}
                {path.map((a, i) => (
                  <li key={a.id} className="flex min-w-0 items-center gap-1">
                    {(projectLabel || i > 0) && <span aria-hidden>›</span>}
                    <Link href={`/tasks/${a.id}`} className="truncate hover:text-foreground hover:underline">
                      {a.name}
                    </Link>
                  </li>
                ))}
                <li className="flex min-w-0 items-center gap-1 text-foreground">
                  <span aria-hidden>›</span>
                  <span className="truncate">{task.name}</span>
                </li>
              </ol>
            </nav>
          )}
          <TaskDetail task={serialized} projects={projects} users={users} hideProject={!!intern} />
          {series && (
            <div className="mx-auto w-full max-w-3xl px-4 pb-3">
              <TaskSeriesPanel taskId={task.id} series={series} users={users} />
            </div>
          )}
          <div className="mx-auto w-full max-w-3xl px-4 pb-4">
            <TaskTreePanel taskId={task.id} currentUserId={userId} parentId={visibleParentId} subtasks={subtasks} />
          </div>
        </div>
      </div>
    </>
  )
}
