"use client"

import Link from "next/link"
import { useMemo, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Location01Icon, RepeatIcon } from "@hugeicons/core-free-icons"
import { Skeleton } from "@/components/ui/skeleton"
import { addDayKey, spanLabel, timeLabel } from "@/lib/calendar/grid"
import { dayAgenda, isPeriod } from "@/lib/calendar/periods"
import type { CalendarItem } from "@/lib/calendar/types"
import { PeriodRow } from "./period-pill"
import { toneOf } from "./tones"

const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"]
/** PC 오른쪽 칸은 고른 날부터 사흘. 폰은 그 뒤로도 일정이 있는 날을 이어 붙인다 */
const PC_DAYS = 3

function dayTitle(key: string) {
  const [y, m, d] = key.split("-").map(Number)
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  return `${m}월 ${d}일 (${WEEKDAY[wd]})`
}

/**
 * 고른 날부터 날짜별 일정. 날마다 머리(data-agenda-day)가 있어 폰에서는 스크롤 위치로 위 주 표시의 날짜를 따라가게 한다.
 * 기간은 고른 날 묶음 끝에 「진행 중인 기간 N」 한 줄로 접는다 — 그날 시작하는 기간만 목록에 나온다(periods.ts dayAgenda)
 */
export function AgendaList({
  startKey,
  lastKey,
  today,
  items,
  loading,
  calendarOrder,
  onOpen,
  footer,
}: {
  startKey: string
  /** 받아 둔 범위의 마지막 날 — 그 뒤로는 목록이 없다 */
  lastKey: string
  today: string
  items: CalendarItem[] | null
  loading: boolean
  calendarOrder: string[]
  onOpen: (item: CalendarItem) => void
  /** 목록 끝 — 다음 달로 이어 보기 */
  footer?: React.ReactNode
}) {
  const groups = useMemo(() => {
    if (!items) return []
    const out: { key: string; list: CalendarItem[]; ongoing: CalendarItem[]; idx: number }[] = []
    let key = startKey
    for (let idx = 0; key <= lastKey && idx < 62; idx++, key = addDayKey(key, 1)) {
      const { items: list, ongoing } = dayAgenda(items, key)
      if (idx < PC_DAYS || list.length > 0) out.push({ key, list, ongoing, idx })
    }
    return out
  }, [items, startKey, lastKey])

  if (!items) {
    return (
      <div className="flex flex-col gap-2" aria-busy={loading}>
        <Skeleton className="h-5 w-32" />
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-14 w-full rounded-md" style={{ opacity: 1 - i * 0.2 }} />
        ))}
      </div>
    )
  }

  return (
    <div className="flex flex-col" data-agenda>
      {groups.map((g) => (
        <section
          key={g.key}
          data-agenda-day={g.key}
          aria-label={`${dayTitle(g.key)} 일정`}
          // 고른 날부터 사흘은 PC 에도, 그 뒤는 폰에서만 이어진다
          className={`pb-3 ${g.idx >= PC_DAYS ? "md:hidden" : ""}`}
        >
          <h2 className="mb-1.5 flex items-baseline gap-2 text-[13.5px] font-semibold">
            {dayTitle(g.key)}
            {g.key === today && <span className="text-[11.5px] font-medium text-primary">오늘</span>}
            {g.list.length > 0 && <span className="text-[12px] font-normal text-muted-foreground">{g.list.length}건</span>}
          </h2>
          {g.list.length === 0 ? (
            <p className="px-1 pb-1 text-[12.5px] text-muted-foreground">일정 없음</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {g.list.map((i) => (
                <AgendaRow key={i.id} item={i} calendarOrder={calendarOrder} onOpen={onOpen} />
              ))}
            </ul>
          )}
          {g.idx === 0 && g.ongoing.length > 0 && <Ongoing items={g.ongoing} calendarOrder={calendarOrder} onOpen={onOpen} />}
        </section>
      ))}
      {footer}
    </div>
  )
}

function Ongoing({ items, calendarOrder, onOpen }: { items: CalendarItem[]; calendarOrder: string[]; onOpen: (item: CalendarItem) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="mt-2 border-t border-dashed pt-1" data-ongoing>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="touch-target flex w-full items-center justify-between rounded px-1 py-1 text-[12px] text-muted-foreground hover:text-foreground"
      >
        <span>진행 중인 기간 {items.length}</span>
        <span>{open ? "접기" : "펼치기"}</span>
      </button>
      {open && (
        <ul className="flex flex-col">
          {items.map((i) => (
            <PeriodRow key={i.id} item={i} calendarOrder={calendarOrder} onOpen={onOpen} />
          ))}
        </ul>
      )}
    </div>
  )
}

function AgendaRow({ item, calendarOrder, onOpen }: { item: CalendarItem; calendarOrder: string[]; onOpen: (item: CalendarItem) => void }) {
  const tone = toneOf(item, calendarOrder)
  const when = isPeriod(item) ? spanLabel(item) : item.allDay ? "종일" : `${timeLabel(item.start)} – ${timeLabel(item.end)}`
  const body = (
    <>
      <div className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-muted-foreground">
        <span className="shrink-0 tabular-nums">{when}</span>
        <span aria-hidden>·</span>
        <span className="min-w-0 truncate">{item.tag}</span>
        {item.recurring && <HugeiconsIcon icon={RepeatIcon} size={12} aria-label="반복 일정" className="shrink-0" />}
      </div>
      <div className={`min-w-0 text-[13.5px] leading-snug break-keep [overflow-wrap:anywhere] ${item.muted ? "text-muted-foreground line-through decoration-1" : ""}`}>
        {item.title}
      </div>
      {item.location && (
        <div className="mt-0.5 flex min-w-0 items-center gap-1 text-[12px] text-muted-foreground">
          <HugeiconsIcon icon={Location01Icon} size={12} aria-hidden className="shrink-0" />
          <span className="min-w-0 truncate">{item.location}</span>
        </div>
      )}
    </>
  )
  const box = `block min-w-0 rounded-md border-l-[3px] bg-card px-2.5 py-1.5 ${tone.bar}`
  return (
    <li className="min-w-0">
      {item.href ? (
        <Link href={item.href} className={`${box} touch-target transition-colors hover:bg-muted`}>
          {body}
        </Link>
      ) : item.group === "works" ? (
        // 웍스 일정은 옴니스에 원본이 없다 — 페이지 대신 상세 패널을 연다
        <button
          type="button"
          data-event-row={item.id}
          onClick={() => onOpen(item)}
          className={`${box} touch-target w-full text-left transition-colors hover:bg-muted`}
        >
          {body}
        </button>
      ) : (
        <div className={box}>{body}</div>
      )}
    </li>
  )
}
