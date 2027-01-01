"use client"

import Link from "next/link"
import { FilterLink } from "./filter-link"
import { tasksHref, type TasksScope } from "@/lib/tasks-view"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowDown01Icon, FilterIcon } from "@hugeicons/core-free-icons"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { toast } from "sonner"
import { CHILDREN_MOVE_LABEL, CHILDREN_MOVES, type ChildrenMove } from "@/lib/task-children-move"

/**
 * 사이드바 「빠른 필터」 가 있던 자리. 사이드바를 걷으면서(2026-10-28) 업무 툴바로 왔다.
 * 「내가 담당」 은 범위(내 업무)로, 「담당 미배정」 은 화면 아래 스낵바로 옮겼다(2026-12-14). 「멈춤」 은 현황 띠에서 여기로 왔다
 */
const QUICK_FILTERS = [
  { key: "stalled", label: "멈춤", title: "확인 안 함 · 3일째 진행 중 · 완료 확인 대기" },
  { key: "due-today", label: "오늘 마감" },
  { key: "i-assigned", label: "내가 지시한 업무" },
] as const

interface TasksFilterMenuProps {
  active: string | null
  scope: TasksScope
  scoped?: boolean
  /** 보드에서만 — 상위 업무를 옮길 때 하위 업무를 어떻게 할지 */
  childrenMove?: { choice: ChildrenMove; choose: (next: ChildrenMove) => Promise<boolean> }
}

export function TasksFilterMenu({ active, scope, scoped = false, childrenMove }: TasksFilterMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            className="touch-hit inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground data-[popup-open]:bg-muted"
          >
            <HugeiconsIcon icon={FilterIcon} size={11} aria-hidden />
            필터
            <HugeiconsIcon icon={ArrowDown01Icon} size={10} aria-hidden />
          </button>
        }
      />
      <DropdownMenuContent align="start" className="w-[200px]">
        <DropdownMenuItem render={<FilterLink href={tasksHref(scope, null)} />} className={active ? "" : "font-semibold"}>
          전체
        </DropdownMenuItem>
        {QUICK_FILTERS.map((f) => (
          <DropdownMenuItem
            key={f.key}
            render={<FilterLink href={tasksHref(scope, f.key)} title={"title" in f ? f.title : undefined} />}
            className={active === f.key ? "font-semibold" : ""}
          >
            {f.label}
          </DropdownMenuItem>
        ))}
        {childrenMove && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>상위 업무를 옮길 때 하위 업무</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={childrenMove.choice}
                onValueChange={async (v) => {
                  if (!(await childrenMove.choose(v as ChildrenMove))) toast.error("선택을 저장하지 못했습니다")
                }}
              >
                {CHILDREN_MOVES.map((m) => (
                  <DropdownMenuRadioItem key={m} value={m} data-children-move={m}>
                    {CHILDREN_MOVE_LABEL[m]}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          </>
        )}
        {/* 폰 툴바에는 「프로젝트 정리」 를 둘 자리가 없어 여기로 옮긴다 */}
        {/* 인턴은 프로젝트를 보지 않는다 */}
        {!scoped && (
          <>
            <DropdownMenuSeparator className="sm:hidden" />
            <DropdownMenuItem render={<Link href="/tasks/projects" />} className="sm:hidden">
              프로젝트 정리
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
