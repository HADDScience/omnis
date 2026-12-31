"use client"

import { useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Calendar03Icon } from "@hugeicons/core-free-icons"
import type { WeeklyCard } from "@/lib/weekly-report-format"
import { CardFiles, type CardFile } from "./card-files"
import { WeeklyReportButton } from "./weekly-report-button"
import { WeeklyReportView, WeeklyStatusBadge } from "./weekly-report-view"

const PREVIEW = 3

/**
 * 채팅의 주간보고 카드 — 주간보고 글을 말풍선 대신 그린다(message-list · 업무 스레드). 접힌 카드에는 업무 이름과 상태만, 누르면 전문.
 * 쓴 사람에게는 「고치기」 가 있고 같은 자리 · 같은 주의 시트가 열린다. 글 본문은 서버에 그대로 남아 검색 · 알림 · AI 가 읽는다.
 */
export function WeeklyReportCard({ weekly, files, messageId, mine }: { weekly: WeeklyCard; files: CardFile[]; messageId: string; mine: boolean }) {
  const [open, setOpen] = useState(false)
  const rest = weekly.items.length - PREVIEW
  return (
    <div
      data-weekly-card={weekly.reportId}
      className="flex w-[min(380px,100%,calc(var(--app-vw,100vw)*0.78))] flex-col gap-2.5 rounded-2xl border border-primary/25 bg-background px-4 py-3 text-left text-[13.5px] leading-[1.55] text-foreground not-italic in-data-[messenger]:text-[14.5px]"
    >
      <button
        type="button"
        data-weekly-card-toggle
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation()
          setOpen((v) => !v)
        }}
        className="-mx-2 -my-1 flex min-h-[44px] min-w-0 flex-col gap-1.5 rounded-xl px-2 py-1 text-left hover:bg-muted/40"
      >
        <span className="inline-flex w-fit items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11.5px] font-semibold text-primary in-data-[messenger]:text-[12.5px]">
          <HugeiconsIcon icon={Calendar03Icon} size={12} aria-hidden />
          주간보고
        </span>
        <span data-weekly-card-title className="text-[15px] font-semibold leading-snug in-data-[messenger]:text-[16.5px]">{weekly.weekLabel}</span>
        {!open && (
          <span className="flex w-full min-w-0 flex-col gap-1">
            {weekly.items.slice(0, PREVIEW).map((t, i) => (
              <span key={i} className="flex min-w-0 items-center justify-between gap-2">
                <span className="min-w-0 truncate">{t.name}</span>
                <WeeklyStatusBadge status={t.status} />
              </span>
            ))}
            {rest > 0 && <span className="text-muted-foreground">외 {rest}건</span>}
          </span>
        )}
        {!open && <span className="text-[13px] font-medium text-primary">전문 보기</span>}
      </button>
      {open && <WeeklyReportView report={weekly} />}
      <CardFiles files={files} messageId={messageId} marker="data-weekly-card-files" />
      {(open || mine) && (
        <div className="-mb-1 flex items-center justify-between">
          {open ? (
            <button type="button" onClick={(e) => { e.stopPropagation(); setOpen(false) }} className="-mx-1 min-h-[44px] rounded-lg px-1 text-[13px] font-medium text-primary hover:bg-muted/60 md:min-h-8">
              접기
            </button>
          ) : <span />}
          {mine && (
            <WeeklyReportButton label="고치기" variant="ghost" className="min-h-[44px] px-2 text-[13px] md:min-h-8" roomId={weekly.roomId} taskId={weekly.taskId} week={weekly.isoWeek} />
          )}
        </div>
      )}
    </div>
  )
}
