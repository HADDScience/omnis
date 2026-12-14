"use client"

import { useEffect, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowDown01Icon, UserQuestion01Icon } from "@hugeicons/core-free-icons"
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { TaskRowsView } from "@/components/tasks/task-rows-view"
import type { TaskCardData } from "@/components/tasks/task-card"
import { useMediaQuery } from "@/hooks/use-media-query"
import { NAV_DESKTOP_QUERY } from "@/components/layout/floating-nav"
import { UNASSIGNED_LABEL } from "@/lib/task-unassigned"
import { cn } from "@/lib/utils"

const COLLAPSED_KEY = "omnis:tasks-unassigned-collapsed"

interface Props {
  /** 담당 미배정 업무 — 마감 지남 · 임박부터 */
  tasks: TaskCardData[]
  /** 없으면(인턴) 목록만 보이고 담당 지정 칩이 없다 */
  members?: { id: string; name: string }[]
  onAssign?: (task: { id: string; owners?: { id: string; name: string }[] }, people: { id: string; name: string }[]) => void
}

/**
 * 담당 미배정 — 화면 아래 스낵바. 접으면 오른쪽 아래 떠 있는 단추(개수 배지)가 되고, 누르면 다시 펼친다.
 * 스낵바를 누르면 미배정 업무 전부를 시트로 열고, 거기서 바로 담당을 지정한다(목록의 「담당 지정」 칩 · 업무 수정 API 그대로).
 *
 * 자리: 폰은 하단 nav 위(--nav-offset-bottom + 12px). PC 의 오른쪽 아래에는 대화 패널 단추(panel-dock, 48px)가 있어 그 위에 띄운다.
 */
export function UnassignedSnackbar({ tasks, members, onAssign }: Props) {
  const [collapsed, setCollapsed] = useState(false)
  const [open, setOpen] = useState(false)
  const isMdUp = useMediaQuery(NAV_DESKTOP_QUERY)
  // 접어 둔 것은 다음 방문에도 접어 둔다 — 첫 렌더는 서버와 같게 펼친 채로 그리고 마운트 뒤에 읽는다
  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem(COLLAPSED_KEY) === "1")
    } catch {
      // 저장소를 못 읽으면 펼친 채로 둔다
    }
  }, [])
  function collapse(next: boolean) {
    setCollapsed(next)
    try {
      localStorage.setItem(COLLAPSED_KEY, next ? "1" : "0")
    } catch {
      // 저장 실패는 이번 방문에만 영향이 있다
    }
  }

  const count = tasks.length
  if (count === 0 && !open) return null

  return (
    <>
      {collapsed ? (
        <button
          type="button"
          data-unassigned-fab
          onClick={() => collapse(false)}
          aria-label={`${UNASSIGNED_LABEL} ${count}건 펼치기`}
          className={cn(
            "glass fixed! right-4 z-[var(--z-dock)] flex size-12 items-center justify-center rounded-full text-destructive transition-transform duration-150 active:scale-[0.94] motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
            "bottom-[calc(var(--nav-offset-bottom)+12px)] md:bottom-[calc(var(--nav-offset-bottom)+12px+3rem+10px)]"
          )}
        >
          <HugeiconsIcon icon={UserQuestion01Icon} size={20} aria-hidden />
          <span className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1 text-[10.5px] font-semibold text-white tabular-nums">
            {count}
          </span>
        </button>
      ) : (
        <div
          data-unassigned-snackbar
          className={cn(
            "glass fixed! left-1/2 z-[var(--z-dock)] flex h-12 max-w-[calc(100%-2rem)] -translate-x-1/2 items-center rounded-full p-1 text-foreground",
            "bottom-[calc(var(--nav-offset-bottom)+12px)]"
          )}
        >
          <button
            type="button"
            data-open
            onClick={() => setOpen(true)}
            className="flex h-full min-w-0 items-center gap-2 rounded-full pr-3 pl-3 text-[13px] font-medium transition-colors hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <HugeiconsIcon icon={UserQuestion01Icon} size={16} aria-hidden className="shrink-0 text-destructive" />
            <span className="truncate">{UNASSIGNED_LABEL}</span>
            <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-[12px] font-semibold text-destructive tabular-nums">{count}</span>
          </button>
          <button
            type="button"
            data-collapse
            onClick={() => collapse(true)}
            aria-label={`${UNASSIGNED_LABEL} 접기`}
            className="flex size-10 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <HugeiconsIcon icon={ArrowDown01Icon} size={16} aria-hidden />
          </button>
        </div>
      )}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side={isMdUp ? "right" : "bottom"}
          data-unassigned-sheet
          className="gap-0 data-[side=bottom]:max-h-[85dvh] data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
        >
          <SheetHeader className="pb-0">
            <SheetTitle className="flex items-center gap-2">
              {UNASSIGNED_LABEL}
              <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-[12px] font-semibold text-destructive tabular-nums">{count}</span>
            </SheetTitle>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <TaskRowsView tasks={tasks} members={members} onAssign={onAssign} keepOrder />
          </div>
        </SheetContent>
      </Sheet>
    </>
  )
}
