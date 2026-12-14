import Link from "next/link"
import { notFound } from "next/navigation"
import { assigneeLabel } from "@/lib/task-assignees"
import { isUnassignedOpen } from "@/lib/task-unassigned"
import { Header } from "@/components/layout/header"
import { authWithIntern as auth } from "@/lib/auth"
import { principalFor } from "@/lib/access/principal"
import { loadInternTasksOverview } from "./overview/load-intern-overview"
import { InternTaskCreateButton } from "./intern-task-create"
import { TaskCreateButton } from "@/components/chat/task-create-button"
import { loadTasksOverview } from "./overview/load-overview"
import { TasksStatusBand } from "./overview/tasks-status-band"
import { TasksBody, type FilterableTask } from "./tasks-body"

export const dynamic = "force-dynamic"

/**
 * 업무 전체를 한 번 내려 준다. 빠른 필터(?filter=)·담당자(?assignee=)는 브라우저가 건다 —
 * 칩을 누를 때마다 이 함수가 다시 돌면 화면이 멈췄다가 한꺼번에 바뀌었다(tasks-body.tsx).
 */
export default async function TasksPage() {
  const session = await auth()
  const currentUserId = session?.user?.id ?? ""

  // 인턴은 회사 전체 현황(loadTasksOverview)을 읽지 않는다 — 같은 화면을 범위(맡은 업무와 그 하위)로만 만든다
  const principal = await principalFor(currentUserId)
  if (principal.kind === "intern") {
    const mine = await loadInternTasksOverview(principal.scope)
    const tasks = mine.allTasks.map((t) => toFilterable(t, mine.now, mine.stalledIds))
    return (
      <div className="flex h-full flex-col" data-intern-tasks>
        <Header title="업무" />
        {/* 인턴 띠 — 진행률 · 멈춤 · 담당 미배정만. 사람별 칩(담당자 거르기)과 회사 현황 「상세」 는 없다 */}
        <TasksStatusBand
          scoped
          tasksForProgress={mine.allTasks.map((t) => ({ status: t.status, updatedAt: t.updatedAt.toISOString() }))}
          stalledCount={mine.stalledIds.size}
          unassignedCount={tasks.filter((t) => t.card.unassigned).length}
          members={[]}
          stalledGroups={mine.stalledGroups}
          userStats={[]}
          gajumMarkdown=""
          gwajaeMarkdown=""
        />
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <TasksBody
            scoped
            tasks={tasks}
            members={[]}
            currentUserId={currentUserId}
            products={[]}
            projects={[]}
            toolbarEnd={
              <InternTaskCreateButton
                parents={mine.allTasks.map((t) => ({ id: t.id, name: t.name, path: t.parentPath }))}
                currentUserId={currentUserId}
              />
            }
          />
        </div>
      </div>
    )
  }

  // 회사 전체 현황은 직원만. 기간이 끝났거나 멈춘 계정(none)은 여기서 끊는다 —
  // layout 의 redirect 와 page 는 함께 그려져, 여기서 막지 않으면 회사 전체 업무가 응답에 실렸다
  if (principal.kind !== "staff") notFound()

  const overview = await loadTasksOverview()
  const { now, allTasks, stalledIds } = overview
  const tasks: FilterableTask[] = allTasks.map((t) => toFilterable({ ...t, parentPath: null }, now, stalledIds))

  return (
    // 바깥 스크롤러(main-with-chat)는 block 이라 flex-1 이 먹지 않아, 보드가 완료 600여 장 길이로 늘어났다.
    // 드래그하면 그 긴 페이지 전체가 자동 스크롤돼 화면이 튀었다 — 화면 높이에 묶고 컬럼 안에서 스크롤한다
    <div className="flex h-full flex-col">
      {/* AI 사용량은 마이로 옮겼다(2026-10-29 작업지시자) — 업무를 보는 자리에 둘 값이 아니다 */}
      <Header title="업무" />
      <TasksStatusBand
        tasksForProgress={allTasks.map((t) => ({
          status: t.status,
          updatedAt: t.updatedAt.toISOString(),
        }))}
        stalledCount={stalledIds.size}
        unassignedCount={tasks.filter((t) => t.card.unassigned).length}
        members={overview.userStats.map((u) => ({ id: u.id, name: u.name, inProgress: u.inProgress }))}
        stalledGroups={overview.stalledGroups}
        userStats={overview.userStats}
        gajumMarkdown={overview.gajumMarkdown}
        gwajaeMarkdown={overview.gwajaeMarkdown}
      />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <TasksBody
          tasks={tasks}
          members={overview.users.map((u) => ({ id: u.id, name: u.name }))}
          currentUserId={currentUserId}
          products={overview.workspaceProducts}
          projects={overview.workspaceProjects}
          toolbarEnd={
            <>
              <Link
                href="/tasks/projects"
                className="hidden h-8 shrink-0 items-center rounded-md px-2.5 text-[11.5px] font-medium transition-colors hover:bg-muted hover:text-foreground sm:inline-flex"
              >
                프로젝트 정리
              </Link>
              {/* 폰은 + 만 — 「프로젝트 정리」 는 필터 메뉴 안에 있다 */}
              <TaskCreateButton
                className="touch-hit max-sm:size-8 max-sm:px-0"
                labelClassName="sr-only sm:not-sr-only"
              />
            </>
          }
        />
      </div>
    </div>
  )
}

type TaskRow = Awaited<ReturnType<typeof loadTasksOverview>>["allTasks"][number] & { parentPath: string | null }
type MinimalRow = Omit<TaskRow, "project" | "productId"> & {
  productId: string | null
  project: { id: string; name: string; product: { id: string; name: string; color: string | null } | null } | null
}

/** 업무 한 줄 → 목록 · 보드 · 관계도가 쓰는 모양. 직원 · 인턴 화면이 같은 함수를 쓴다 */
function toFilterable(t: MinimalRow, now: Date, stalledIds: ReadonlySet<string>): FilterableTask {
  const dayStart = new Date(now)
  dayStart.setHours(0, 0, 0, 0)
  const dayEnd = new Date(now)
  dayEnd.setHours(23, 59, 59, 999)
  return {
    card: {
      id: t.id,
      slug: t.slug,
      name: t.name,
      status: t.status,
      priority: t.priority,
      ownerName: t.assignees.length > 0 ? assigneeLabel(t.assignees) : null,
      ownerSearch: t.assignees.map((a) => a.user.name).join(" "),
      owners: t.assignees.map((a) => a.user),
      unassigned: isUnassignedOpen({ status: t.status, assigneeCount: t.assignees.length }),
      projectName: t.project?.name ?? null,
      productName: t.project?.product?.name ?? null,
      productColor: t.project?.product?.color ?? null,
      parentPath: t.parentPath,
      deadline: t.deadline?.toISOString() ?? null,
    },
    workspace: {
      id: t.id,
      name: t.name,
      slug: t.slug,
      status: t.status,
      priority: t.priority,
      categoryId: null,
      categoryName: null,
      productId: t.productId ?? t.project?.product?.id ?? null,
      projectId: t.project?.id ?? null,
      projectName: t.project?.name ?? null,
      ownerIds: t.assignees.map((a) => a.user.id),
      ownerName: assigneeLabel(t.assignees),
      deadline: t.deadline ? t.deadline.toISOString() : null,
      isOverdue: !!(t.deadline && t.deadline < now && t.status !== "DONE"),
      checklistDone: t.checklists.filter((c) => c.done).length,
      checklistTotal: t.checklists.length,
    },
    assigneeIds: t.assignees.map((a) => a.user.id),
    instructorId: t.instructorId,
    dueToday: !!t.deadline && t.deadline >= dayStart && t.deadline <= dayEnd,
    stalled: stalledIds.has(t.id),
  }
}
