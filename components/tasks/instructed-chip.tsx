import { cn } from "@/lib/utils"

/** 내가 지시했지만 담당은 아닌 업무 — 「내 업무」 안에서 맡은 업무와 가른다(lib/tasks-view.ts instructedOnly) */
export function InstructedChip({ className }: { className?: string }) {
  return (
    <span
      data-task-instructed
      aria-label="내가 지시한 업무"
      className={cn(
        "inline-flex h-4 shrink-0 items-center rounded-full border border-primary/25 bg-primary/10 px-1.5 text-[9.5px] font-semibold leading-none text-primary backdrop-blur-md supports-[backdrop-filter]:bg-primary/[0.08] dark:border-primary/35",
        className,
      )}
    >
      지시
    </span>
  )
}
