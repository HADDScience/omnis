"use client"

import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowLeft01Icon } from "@hugeicons/core-free-icons"
import { buttonVariants } from "@/components/ui/button"
import { markTaskBack, useTaskBackHref } from "@/hooks/use-task-back"
import { cn } from "@/lib/utils"

/**
 * PC 업무 상세 제목 앞의 ← — 폰은 하단 막대의 ← 원(floating-nav.tsx)이 같은 곳으로 간다.
 * 들어온 곳이 있으면 그곳, 바로 열었으면 그 업무의 방(lib/task-back.ts)
 */
export function TaskBackLink({ taskId }: { taskId: string }) {
  const href = useTaskBackHref(taskId)
  return (
    <Link
      href={href}
      data-task-back-header
      aria-label="뒤로"
      title="뒤로"
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
        markTaskBack(href)
      }}
      className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "-ml-1.5 hidden shrink-0 rounded-full md:inline-flex")}
    >
      <HugeiconsIcon icon={ArrowLeft01Icon} size={18} aria-hidden />
    </Link>
  )
}
