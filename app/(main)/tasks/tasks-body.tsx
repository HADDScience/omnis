"use client"

import { useDeferredValue, useEffect, useMemo, type ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Cancel01Icon } from "@hugeicons/core-free-icons"
import { TaskRowsView } from "@/components/tasks/task-rows-view"
import type { TaskCardData } from "@/components/tasks/task-card"
import { TasksViews } from "./tasks-views"
import type { KanbanTask } from "./tasks-board"
import type { WorkspaceViewProps } from "./overview/workspace-view"
import { TasksFilterMenu } from "./tasks-filter-menu"
import { FilterLink, useTasksFilter } from "./filter-link"
import { FILTER_LABEL } from "./filters"
import { byDeadlineFirst } from "@/lib/task-unassigned"
import { instructedOnly, matchesTasksView, tasksHref } from "@/lib/tasks-view"
import { UnassignedSnackbar } from "./unassigned-snackbar"
import { withAssignOverrides } from "@/lib/quick-assign"
import { useListQuickAssign } from "@/components/tasks/list-quick-assign"
import type { GroupParents } from "@/lib/task-groups"
import { useChildrenMove } from "@/components/tasks/use-children-move"
import type { ChildrenMove } from "@/lib/task-children-move"

/** 업무 한 건 + 필터가 보는 값. 「오늘 마감」 은 서버 시계로 미리 잰다 */
export interface FilterableTask {
  card: TaskCardData
  workspace: WorkspaceViewProps["tasks"][number]
  assigneeIds: string[]
  instructorId: string | null
  dueToday: boolean
  stalled: boolean
}

interface TasksBodyProps {
  tasks: FilterableTask[]
  members: { id: string; name: string }[]
  currentUserId: string
  products: WorkspaceViewProps["products"]
  projects: WorkspaceViewProps["projects"]
  toolbarEnd: ReactNode
  /** 저장된 선택 — 보드에서 상위 업무를 옮길 때 하위 업무를 어떻게 할지 */
  childrenMove: ChildrenMove
  /** 인턴 화면 — 범위 안 업무만 받는다. 담당 바꾸기 · 프로젝트 정리 링크를 두지 않는다. members 는 받은 업무의 담당자뿐이다 */
  scoped?: boolean
}

/**
 * 업무 목록 · 보드 · 관계도 — 범위(내 업무 · 회사 · 구성원)와 필터를 브라우저에서 건다(lib/tasks-view.ts).
 * 서버는 업무 전체를 한 번 내려 주고, 칩을 누를 때마다 다시 묻지 않는다(filter-link.tsx).
 */
export function TasksBody({ tasks, members, currentUserId, products, projects, toolbarEnd, childrenMove, scoped = false }: TasksBodyProps) {
  const moveChildren = useChildrenMove(childrenMove)
  // 칩의 켜짐 표시는 바로 바꾸고, 업무 682장을 다시 그리는 일은 뒤로 미룬다 — 필터를 풀 때 0.3초쯤 걸렸다
  const current = useTasksFilter()
  const filter = useDeferredValue(current.filter)
  const scope = useDeferredValue(current.scope)

  // 보드는 받은 배열이 바뀌면 끌어 옮긴 상태를 버리고 새로 받는다 — 필터가 바뀔 때만 새 배열을 만든다
  const filtered = useMemo(() => {
    const known = new Set(members.map((m) => m.id))
    return tasks.filter((t) =>
      matchesTasksView(
        { assigneeIds: t.assigneeIds, instructorId: t.instructorId, dueToday: t.dueToday, stalled: t.stalled, unassigned: t.card.unassigned === true },
        scope,
        filter,
        currentUserId,
        (id) => known.has(id)
      )
    )
  }, [tasks, filter, scope, members, currentUserId])
  // 담당 미배정은 마감 지남 · 임박부터 — 묻힌 것 중 급한 것을 먼저 지정하게 한다
  const unassignedView = filter === "unassigned"
  // 목록 · 보드 · 미배정 시트의 「담당 지정」 — 고른 사람을 먼저 그리고, 서버 값이 따라오면 걷는다(components/tasks/list-quick-assign.tsx)
  const quick = useListQuickAssign()
  const { prune } = quick
  useEffect(() => prune(tasks.map((t) => t.card)), [tasks, prune])
  const cards = useMemo(() => {
    const list = withAssignOverrides(
      filtered.map((t) => (instructedOnly(t, currentUserId) ? { ...t.card, instructedByMe: true } : t.card)),
      quick.overrides
    ).map((c) => (c.instructedByMe && c.owners?.some((o) => o.id === currentUserId) ? { ...c, instructedByMe: false } : c))
    return unassignedView ? [...list].sort(byDeadlineFirst) : list
  }, [filtered, unassignedView, quick.overrides, currentUserId])
  // 묶음의 상위 — 필터에 걸리지 않은 상위도 이름을 단다. 받은 업무 안에서만 찾으므로 볼 수 없는 상위는 없다.
  // 미배정 보기는 급한 순서가 먼저라 묶지 않는다
  const lineage = useMemo<GroupParents>(
    () => new Map(tasks.map(({ card }) => [card.id, { id: card.id, name: card.name, parentId: card.parentId ?? null }])),
    [tasks]
  )
  const parents = unassignedView ? undefined : lineage
  // 스낵바의 미배정 — 범위 · 필터와 상관없이 받은 업무 전체에서
  const unassigned = useMemo(
    () => withAssignOverrides(tasks.map((t) => t.card).filter((c) => c.unassigned), quick.overrides).filter((c) => c.unassigned).sort(byDeadlineFirst),
    [tasks, quick.overrides]
  )
  const boardTasks = useMemo<KanbanTask[]>(
    () =>
      cards.map((t) => ({
        id: t.id,
        slug: t.slug,
        name: t.name,
        status: t.status as KanbanTask["status"],
        ownerName: t.ownerName,
        owners: t.owners,
        unassigned: t.unassigned,
        projectName: t.projectName,
        productName: t.productName,
        productColor: t.productColor,
        parentId: t.parentId ?? null,
        parentPath: t.parentPath ?? null,
        deadline: t.deadline,
        completedAt: t.completedAt ?? null,
        instructedByMe: t.instructedByMe,
      })),
    [cards]
  )
  // 관계도도 목록과 같은 필터를 따른다 — 「멈춤」 을 걸고 관계도로 바꾸면 멈춘 것만 보인다
  const workspaceTasks = useMemo(() => filtered.map((t) => t.workspace), [filtered])

  const filterLabel = filter ? FILTER_LABEL[filter] : null

  return (
    <>
      <TasksViews
        boardTasks={boardTasks}
        parents={parents}
        lineage={lineage}
        childrenMove={moveChildren.choice}
        onChildrenMove={moveChildren.choose}
        members={scoped ? undefined : members}
        onAssign={scoped ? undefined : quick.assign}
        listSlot={
          <TaskRowsView
            tasks={cards}
            parents={parents}
            members={scoped ? undefined : members}
            onAssign={scoped ? undefined : quick.assign}
            keepOrder={unassignedView}
            groupByStatus={!unassignedView}
          />
        }
        workspace={{ products, projects, tasks: workspaceTasks }}
        toolbarStart={(view) => (
          <>
            <span data-task-count className="text-[12px] font-semibold tabular-nums">
              {filtered.length}건
            </span>
            {filterLabel && (
              <FilterLink
                href={tasksHref(current.scope, null)}
                className="inline-flex items-center gap-1 rounded-full border bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/15"
                aria-label={`${filterLabel} 필터 해제`}
              >
                {filterLabel}
                <HugeiconsIcon icon={Cancel01Icon} size={10} aria-hidden />
              </FilterLink>
            )}
            <TasksFilterMenu
              active={filter}
              scope={current.scope}
              scoped={scoped}
              childrenMove={view === "board" ? moveChildren : undefined}
            />
          </>
        )}
        toolbarEnd={toolbarEnd}
      />
      <UnassignedSnackbar
        tasks={unassigned}
        members={scoped ? undefined : members}
        onAssign={scoped ? undefined : quick.assign}
      />
    </>
  )
}
