"use client"

import { useMemo, useState } from "react"
import { startOfMonth, startOfWeek } from "date-fns"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowDown01Icon } from "@hugeicons/core-free-icons"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { TasksOverviewSheet, type TasksOverviewSheetProps } from "./overview/tasks-overview-sheet"

type PeriodKey = "week" | "month" | "all"

const PERIOD_LABELS: Record<PeriodKey, string> = {
  week: "이번 주",
  month: "이번 달",
  all: "전체",
}

interface ProgressTask {
  status: string
  updatedAt: string
}

/** 기간 안에 움직인 업무 중 완료 비율 — 기간은 갱신 시각으로 자른다 */
export function progressOf(tasks: ProgressTask[], period: PeriodKey, now = new Date()) {
  const cutoff = period === "week" ? startOfWeek(now, { weekStartsOn: 1 }) : period === "month" ? startOfMonth(now) : null
  const inPeriod = cutoff ? tasks.filter((t) => new Date(t.updatedAt) >= cutoff) : tasks
  const done = inPeriod.filter((t) => t.status === "DONE").length
  return { total: inPeriod.length, done, rate: inPeriod.length > 0 ? Math.round((done / inPeriod.length) * 100) : 0 }
}

/**
 * 제목줄 알림 옆의 작은 진척도 — 누르면 기간(이번 주 · 이번 달 · 전체)을 고른다.
 * 직원은 같은 메뉴에서 회사 「업무 현황」(멈춘 업무 · 팀원별 · 과제와 가점) 시트를 연다. 인턴은 overview 를 받지 않는다.
 */
export function HeaderProgress({ tasks, overview }: { tasks: ProgressTask[]; overview?: TasksOverviewSheetProps }) {
  const [period, setPeriod] = useState<PeriodKey>("week")
  const [sheetOpen, setSheetOpen] = useState(false)
  const stats = useMemo(() => progressOf(tasks, period), [tasks, period])
  // 원 둘레 — 반지름 7 의 진척 고리
  const C = 2 * Math.PI * 7

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              data-header-progress
              aria-label={`진행률 ${PERIOD_LABELS[period]} ${stats.rate}%`}
              title={`${PERIOD_LABELS[period]} 움직인 업무 ${stats.total}건 중 완료 ${stats.done}건`}
              className="glass touch-hit inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full pr-2.5 pl-1.5 text-[11.5px] font-medium text-foreground transition-transform active:scale-[0.97] focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [@media(pointer:coarse)]:h-9"
            />
          }
        >
          <svg viewBox="0 0 18 18" className="size-[18px] -rotate-90" aria-hidden>
            <circle cx="9" cy="9" r="7" fill="none" strokeWidth="2.5" className="stroke-muted" />
            <circle
              cx="9"
              cy="9"
              r="7"
              fill="none"
              strokeWidth="2.5"
              strokeLinecap="round"
              className="stroke-primary transition-[stroke-dashoffset] duration-300"
              strokeDasharray={C}
              strokeDashoffset={C * (1 - stats.rate / 100)}
            />
          </svg>
          <span className="tabular-nums">{stats.rate}%</span>
          <span className="text-muted-foreground">{PERIOD_LABELS[period]}</span>
          <HugeiconsIcon icon={ArrowDown01Icon} size={10} aria-hidden className="text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-[148px]">
          <DropdownMenuRadioGroup value={period} onValueChange={(v) => setPeriod(v as PeriodKey)}>
            {(Object.keys(PERIOD_LABELS) as PeriodKey[]).map((key) => (
              <DropdownMenuRadioItem key={key} value={key}>
                {PERIOD_LABELS[key]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          {overview && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setSheetOpen(true)}>업무 현황</DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {overview && (
        <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
          <SheetContent side="right" className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
            <SheetHeader>
              <SheetTitle>업무 현황</SheetTitle>
              <SheetDescription className="text-xs">멈춰 있는 업무 · 팀원별 현황 · 과제와 가점항목</SheetDescription>
            </SheetHeader>
            <TasksOverviewSheet {...overview} />
          </SheetContent>
        </Sheet>
      )}
    </>
  )
}
