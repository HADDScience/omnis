import { formatCompletedAt } from "@/lib/task-completion"
import { cn } from "@/lib/utils"

/** 「완료 12/15 14:20」 — 완료한 업무에만. 시각이 없으면(기록이 남지 않은 옛 업무) 그리지 않는다 */
export function CompletedAt({ status, at, className }: { status: string; at: string | Date | null | undefined; className?: string }) {
  if (status !== "DONE" || !at) return null
  const d = typeof at === "string" ? new Date(at) : at
  return (
    <time
      dateTime={d.toISOString()}
      data-completed-at
      className={cn("glass-pill inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground", className)}
    >
      완료 {formatCompletedAt(d)}
    </time>
  )
}
