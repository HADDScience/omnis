"use client"

import { useEffect, useState, type ReactNode } from "react"
import dynamic from "next/dynamic"
import { Skeleton } from "@/components/ui/skeleton"
import { ViewToggle, type TasksView } from "./view-toggle"
import { TasksBoard, type KanbanTask } from "./tasks-board"
import type { WorkspaceViewProps } from "./overview/workspace-view"
import type { GroupParents } from "@/lib/task-groups"
import type { ChildrenMove } from "@/lib/task-children-move"

// 관계도는 React Flow 를 통째로 싣는다 — 목록·보드만 보는 사람이 그 무게를 내려받지 않게 고를 때 불러온다
const WorkspaceView = dynamic(
  () => import("./overview/workspace-view").then((m) => m.WorkspaceView),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full flex-col gap-3 p-4" aria-busy aria-label="관계도 불러오는 중">
        <Skeleton className="h-6 w-64" />
        <Skeleton className="min-h-0 flex-1 rounded-lg" />
      </div>
    ),
  }
)

interface TasksViewsProps {
  boardTasks: KanbanTask[]
  /** 보드 묶음의 상위(lib/task-groups.ts) — 없으면 묶지 않는다 */
  parents?: GroupParents
  /** 받은 업무 전체의 위계 · 상위 업무를 옮길 때 하위 업무를 어떻게 할지 */
  lineage?: GroupParents
  childrenMove?: ChildrenMove
  onChildrenMove?: (next: ChildrenMove) => Promise<boolean>
  /** 보드 카드의 「담당 지정」 후보와 고른 뒤 할 일 */
  members?: { id: string; name: string }[]
  /** 담당 바꾸기 — 고른 사람 전체(여러 명) */
  onAssign?: (task: { id: string; owners?: { id: string; name: string }[] }, people: { id: string; name: string }[]) => void
  listSlot: ReactNode
  workspace: WorkspaceViewProps
  /** 툴바 왼쪽 — 건수와 걸린 필터. 보드에서만 두는 설정이 있어 지금 보기를 받는다 */
  toolbarStart: (view: TasksView) => ReactNode
  /** 툴바 오른쪽 끝 — 보기 토글 뒤에 놓이는 동작들 */
  toolbarEnd: ReactNode
}

const STORAGE_KEY = "omnis:tasks-view"
const VIEWS: readonly TasksView[] = ["list", "board", "graph"]

export function TasksViews({ boardTasks, parents, lineage, childrenMove, onChildrenMove, members, onAssign, listSlot, workspace, toolbarStart, toolbarEnd }: TasksViewsProps) {
  // 저장된 보기는 마운트 뒤에 읽는다 — 첫 렌더에서 읽으면 서버(보드)와 어긋나 hydration 이 깨진다
  const [view, setView] = useState<TasksView>("board")
  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (VIEWS.includes(saved as TasksView)) setView(saved as TasksView)
    } catch {
      // 저장소를 못 읽으면 보드로 둔다
    }
  }, [])

  function handleChange(next: TasksView) {
    setView(next)
    try {
      localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // 저장 실패는 이번 방문에만 영향이 있다
    }
  }

  return (
    // 화면 전체가 한 번에 스크롤한다(바깥 스크롤러 data-main-scroll) — 목록 · 보드는 제 높이만큼 늘고, 상태 머리만 위에 붙는다
    <div className="flex flex-col">
      {/* 보기 토글이 툴바 줄 안에 들어가도록 툴바째로 여기서 그린다 — 줄 하나를 아낀다 */}
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3 pb-1">
        {toolbarStart(view)}
        <div className="ml-auto flex items-center gap-1.5">
          <ViewToggle view={view} onChange={handleChange} />
          {toolbarEnd}
        </div>
      </div>
      {view === "list" ? (
        listSlot
      ) : view === "board" ? (
        <TasksBoard
          initialTasks={boardTasks}
          parents={parents}
          lineage={lineage}
          childrenMove={childrenMove}
          onChildrenMove={onChildrenMove}
          members={members}
          onAssign={onAssign}
        />
      ) : (
        // 관계도는 캔버스라 제 높이가 있어야 한다 — 제목줄 · 툴바 · 하단 nav 를 뺀 화면 높이
        <div className="h-[calc(var(--app-vh)-var(--demo-banner-height,0px)-var(--tasks-top,3rem)-3.5rem-var(--nav-offset-bottom))] min-h-[420px]">
          <WorkspaceView {...workspace} />
        </div>
      )}
    </div>
  )
}
