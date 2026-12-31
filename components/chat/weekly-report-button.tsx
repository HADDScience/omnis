"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { HugeiconsIcon } from "@hugeicons/react"
import { Calendar03Icon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { WeeklyReportSheet, type WeeklyReportTarget } from "./weekly-report-sheet"

/** 「주간보고 쓰기」 — 주간보고 업무의 상세 · 업무방, 올린 카드와 보고서의 「고치기」. 누르면 그 자리로 시트를 연다 */
export function WeeklyReportButton({ label = "주간보고 쓰기", variant = "outline", className, onPosted, ...target }: WeeklyReportTarget & { label?: string; variant?: "outline" | "ghost"; className?: string }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [seq, setSeq] = useState(0)
  return (
    <>
      <Button
        type="button"
        variant={variant}
        data-weekly-write
        className={className ?? "h-[44px]"}
        onClick={(e) => {
          e.stopPropagation()
          setSeq((n) => n + 1)
          setOpen(true)
        }}
      >
        <HugeiconsIcon icon={Calendar03Icon} size={15} /> {label}
      </Button>
      {seq > 0 && (
        // 카드 안에서 열어도 시트 안을 누른 것이 말풍선의 누르기 · 밀기로 올라가지 않게
        <span className="contents" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} onTouchStart={(e) => e.stopPropagation()}>
          <WeeklyReportSheet key={seq} open={open} onOpenChange={setOpen} target={{ ...target, onPosted: onPosted ?? (() => router.refresh()) }} />
        </span>
      )}
    </>
  )
}
