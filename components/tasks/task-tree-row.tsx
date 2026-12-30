"use client"

import type { ReactNode } from "react"
import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowRight01Icon } from "@hugeicons/core-free-icons"
import { cn } from "@/lib/utils"

/** 묶음의 펼치기 단추 — 하위 건수와, 접혀 있을 때 그 안의 지연 건수. 보드에서 누름이 끌기로 새지 않게 data-no-drag */
export function TreeToggle({
  id,
  name,
  below,
  overdue,
  open,
  onToggle,
  className,
}: {
  id: string
  name: string
  below: number
  overdue: number
  open: boolean
  onToggle: () => void
  className?: string
}) {
  const late = !open && overdue > 0
  return (
    <button
      type="button"
      data-no-drag
      data-tree-toggle={id}
      aria-expanded={open}
      aria-label={`${name} 하위 업무 ${below}건${late ? `, 지연 ${overdue}건` : ""}`}
      onClick={onToggle}
      className={cn(
        "touch-hit inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-muted/60 pr-2 pl-1 text-[10.5px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
        className,
      )}
    >
      <HugeiconsIcon icon={ArrowRight01Icon} size={12} aria-hidden className={cn("transition-transform motion-reduce:transition-none", open && "rotate-90")} />
      <span>하위 업무 {below}</span>
      {late && <span className="text-destructive">지연 {overdue}</span>}
    </button>
  )
}

/**
 * 묶음 안의 한 줄 — 단계만큼 들여 쓰고 왼쪽에 잇는 선을 긋는다. 맨 위 줄은 감싸지 않은 것과 같다.
 * 들여쓰기는 세 단계까지만 넓힌다 — 더 깊어도 폰에서 이름 자리가 남게.
 */
export function TreeIndent({ depth, step, children }: { depth: number; step: "list" | "board"; children: ReactNode }) {
  if (depth === 0) return children
  return (
    <div
      data-tree-depth={depth}
      style={{ paddingLeft: `calc(var(--tree-step) * ${Math.min(depth, 3)})` }}
      className={cn(
        "relative min-w-0 before:absolute before:-top-1.5 before:bottom-0 before:w-px before:bg-border before:content-['']",
        "before:left-[calc(var(--tree-step)*var(--tree-line))]",
        step === "list" ? "[--tree-step:14px] md:[--tree-step:22px]" : "[--tree-step:10px]",
        depth === 1 ? "[--tree-line:0.5]" : depth === 2 ? "[--tree-line:1.5]" : "[--tree-line:2.5]",
      )}
    >
      {children}
    </div>
  )
}

/** 여기 없는 상위의 이름뿐인 머리 — 끌리지 않고 건수에 세지 않는다. onToggle 이 없으면 늘 펼쳐 있다 */
export function TreeHead({
  id,
  name,
  below,
  overdue,
  open,
  onToggle,
}: {
  id: string
  name: string
  below: number
  overdue: number
  open: boolean
  onToggle?: () => void
}) {
  return (
    <div data-tree-head={id} className="flex min-w-0 items-center gap-2 px-1 pt-1 text-[11px] text-muted-foreground">
      <Link href={`/tasks/${id}`} title={name} className="touch-hit min-w-0 flex-1 truncate hover:text-foreground">
        {name}
      </Link>
      {onToggle && <TreeToggle id={id} name={name} below={below} overdue={overdue} open={open} onToggle={onToggle} />}
    </div>
  )
}
