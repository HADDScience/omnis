import type { ReactNode } from "react"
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
import { HeaderProgress } from "./header-progress"
import { TasksScopePicker } from "./tasks-scope-picker"
import { ownersOf } from "@/lib/tasks-view"
import { visibleParentIds } from "@/lib/task-groups"
import { childrenMoveFrom } from "@/lib/task-children-move"
import { prisma } from "@/lib/db"
import { TasksBody, type FilterableTask } from "./tasks-body"

export const dynamic = "force-dynamic"

/**
 * 업무 전체를 한 번 내려 준다. 범위(내 업무 · ?scope=company · ?assignee=)와 필터(?filter=)는 브라우저가 건다 —
 * 칩을 누를 때마다 이 함수가 다시 돌면 화면이 멈췄다가 한꺼번에 바뀌었다(tasks-body.tsx).
 */
export default async function TasksPage() {
  const session = await auth()
  const currentUserId = session?.user?.id ?? ""

  // 인턴은 회사 전체 현황(loadTasksOverview)을 읽지 않는다 — 같은 화면을 범위(맡은 업무와 그 하위)로만 만든다
  const principal = await principalFor(currentUserId)
  if (principal.kind === "intern") {
    const [mine, childrenMove] = await Promise.all([loadInternTasksOverview(principal.scope), loadChildrenMove(currentUserId)])
    const parentIds = visibleParentIds(mine.allTasks)
    const tasks = mine.allTasks.map((t) => toFilterable(t, mine.now, mine.stalledIds, parentIds.get(t.id) ?? null))
    // 「더보기」 의 구성원 — 받은 업무에 담당으로 걸린 사람만(범위 밖 사람을 따로 받지 않는다)
    const people = ownersOf(tasks.map((t) => t.card))
    return (
      <TasksFrame
        intern
        members={people}
        currentUserId={currentUserId}
        progress={<HeaderProgress tasks={mine.allTasks.map((t) => ({ status: t.status, updatedAt: t.updatedAt.toISOString() }))} />}
      >
        <TasksBody
          scoped
          tasks={tasks}
          members={people}
          currentUserId={currentUserId}
          childrenMove={childrenMove}
          products={[]}
          projects={[]}
          toolbarEnd={
            <InternTaskCreateButton
              parents={mine.allTasks.map((t) => ({ id: t.id, name: t.name, path: t.parentPath }))}
              currentUserId={currentUserId}
            />
          }
        />
      </TasksFrame>
    )
  }

  // 회사 전체 현황은 직원만. 기간이 끝났거나 멈춘 계정(none)은 여기서 끊는다 —
  // layout 의 redirect 와 page 는 함께 그려져, 여기서 막지 않으면 회사 전체 업무가 응답에 실렸다
  if (principal.kind !== "staff") notFound()

  const [overview, childrenMove] = await Promise.all([loadTasksOverview(currentUserId), loadChildrenMove(currentUserId)])
  const { now, allTasks, stalledIds } = overview
  const parentIds = visibleParentIds(allTasks)
  const tasks: FilterableTask[] = allTasks.map((t) => toFilterable({ ...t, parentPath: null }, now, stalledIds, parentIds.get(t.id) ?? null))
  const members = overview.users.map((u) => ({ id: u.id, name: u.name }))

  return (
    <TasksFrame
      members={members}
      currentUserId={currentUserId}
      progress={
        // AI 사용량은 마이로 옮겼다(2026-10-29 작업지시자) — 업무를 보는 자리에 둘 값이 아니다
        <HeaderProgress
          tasks={allTasks.map((t) => ({ status: t.status, updatedAt: t.updatedAt.toISOString() }))}
          overview={{
            stalledGroups: overview.stalledGroups,
            userStats: overview.userStats,
            gajumMarkdown: overview.gajumMarkdown,
            gwajaeMarkdown: overview.gwajaeMarkdown,
          }}
        />
      }
    >
      <TasksBody
        tasks={tasks}
        members={members}
        currentUserId={currentUserId}
        childrenMove={childrenMove}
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
    </TasksFrame>
  )
}

/** 보드에서 상위 업무를 옮길 때 하위 업무를 어떻게 할지 — 사람별 선택(lib/task-children-move.ts) */
async function loadChildrenMove(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { workspaceLayout: true } })
  return childrenMoveFrom(user?.workspaceLayout)
}

/**
 * 업무 화면의 틀 — 제목줄(「내 업무 ▾」 · 알림 옆 진척도)은 위에 붙고, 나머지는 화면 전체와 함께 스크롤한다.
 * 상태 머리(보드 열 · 목록 구획)는 --tasks-top(제목줄 높이)에 붙는다. 폰에서는 내용이 하단 nav 뒤로 지나간다
 * (main-with-chat 이 data-tasks-flow 를 보고 끝 여백을 걷고, 여기서 nav · 스낵바 높이만큼 끝을 비운다).
 */
function TasksFrame({
  intern = false,
  members,
  currentUserId,
  progress,
  children,
}: {
  intern?: boolean
  members: { id: string; name: string }[]
  currentUserId: string
  progress: ReactNode
  children: ReactNode
}) {
  return (
    <div
      data-tasks-flow
      data-intern-tasks={intern ? "" : undefined}
      className="flex min-h-full flex-col pb-[calc(var(--nav-offset-bottom)+5rem)] [--tasks-top:3rem] md:pb-20 [@media(pointer:coarse)]:[--tasks-top:52px]"
    >
      <div className="sticky top-0 z-20">
        <Header lead={<TasksScopePicker members={members} currentUserId={currentUserId} />} besideNav={progress} />
      </div>
      {children}
    </div>
  )
}

type TaskRow = Awaited<ReturnType<typeof loadTasksOverview>>["allTasks"][number] & { parentPath: string | null }
type MinimalRow = Omit<TaskRow, "project" | "productId"> & {
  productId: string | null
  project: { id: string; name: string; product: { id: string; name: string; color: string | null } | null } | null
}

/** 업무 한 줄 → 목록 · 보드 · 관계도가 쓰는 모양. 직원 · 인턴 화면이 같은 함수를 쓴다. parentId 는 받은 업무 안의 상위만(visibleParentIds) */
function toFilterable(t: MinimalRow, now: Date, stalledIds: ReadonlySet<string>, parentId: string | null): FilterableTask {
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
      parentId,
      parentPath: t.parentPath,
      deadline: t.deadline?.toISOString() ?? null,
      completedAt: t.completedAt?.toISOString() ?? null,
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
