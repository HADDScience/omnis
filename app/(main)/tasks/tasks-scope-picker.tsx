"use client"

import { useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowDown01Icon, ArrowRight01Icon, Tick02Icon } from "@hugeicons/core-free-icons"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { tasksHref, type TasksScope } from "@/lib/tasks-view"
import { cn } from "@/lib/utils"
import { FilterLink, useTasksFilter } from "./filter-link"

interface Person {
  id: string
  name: string
}

/** 범위 이름 — 모르는 구성원은 회사로 본다(tasks-view.ts matchesTasksView 와 같다) */
export function scopeLabel(scope: TasksScope, members: Person[]): string {
  if (scope.kind === "mine") return "내 업무"
  if (scope.kind === "member") {
    const m = members.find((p) => p.id === scope.id)
    if (m) return m.name
  }
  return "회사"
}

/**
 * 제목 자리의 「내 업무 ▾」 — 내 업무 · 회사 · 더보기(구성원별).
 * 고르면 주소만 바꾼다(filter-link.tsx) — 걸린 필터는 그대로 둔다.
 * 「더보기」 는 메뉴를 닫지 않고 그 자리에 구성원을 펼친다 — 폰 폭에서 옆으로 여는 하위 메뉴는 화면 밖으로 나갔다.
 */
export function TasksScopePicker({ members, currentUserId }: { members: Person[]; currentUserId: string }) {
  const { scope, filter } = useTasksFilter()
  const [more, setMore] = useState(false)
  const others = members.filter((m) => m.id !== currentUserId)
  const label = scopeLabel(scope, others)
  const isMember = (id: string) => scope.kind === "member" && scope.id === id
  const item = (active: boolean) => cn("gap-2", active && "font-semibold")
  const tick = (active: boolean) => (
    <HugeiconsIcon icon={Tick02Icon} size={13} aria-hidden className={cn("ml-auto", !active && "invisible")} />
  )

  return (
    <DropdownMenu onOpenChange={(o) => !o && setMore(false)}>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            data-tasks-scope
            className="touch-hit -ml-1.5 inline-flex h-8 min-w-0 items-center gap-1 rounded-full px-1.5 text-sm font-semibold transition-colors hover:bg-muted data-[popup-open]:bg-muted"
          />
        }
      >
        <span className="truncate">{label}</span>
        <HugeiconsIcon icon={ArrowDown01Icon} size={12} aria-hidden className="shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[min(70vh,420px)] w-[200px] overflow-y-auto">
        <DropdownMenuItem render={<FilterLink href={tasksHref({ kind: "mine" }, filter)} />} className={item(scope.kind === "mine")}>
          내 업무
          {tick(scope.kind === "mine")}
        </DropdownMenuItem>
        <DropdownMenuItem
          render={<FilterLink href={tasksHref({ kind: "company" }, filter)} />}
          className={item(label === "회사")}
        >
          회사
          {tick(label === "회사")}
        </DropdownMenuItem>
        {others.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              closeOnClick={false}
              aria-expanded={more}
              onClick={() => setMore((v) => !v)}
              className="gap-2 text-muted-foreground"
            >
              더보기
              <HugeiconsIcon
                icon={more ? ArrowDown01Icon : ArrowRight01Icon}
                size={12}
                aria-hidden
                className="ml-auto"
              />
            </DropdownMenuItem>
            {(more || scope.kind === "member") &&
              others.map((m) => (
                <DropdownMenuItem
                  key={m.id}
                  render={<FilterLink href={tasksHref({ kind: "member", id: m.id }, filter)} />}
                  className={cn(item(isMember(m.id)), "pl-3")}
                >
                  <span
                    aria-hidden
                    className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-semibold text-muted-foreground"
                  >
                    {m.name.charAt(0)}
                  </span>
                  <span className="truncate">{m.name}</span>
                  {tick(isMember(m.id))}
                </DropdownMenuItem>
              ))}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
