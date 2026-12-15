"use client"

import Link from "next/link"
import { useState } from "react"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useMediaQuery } from "@/hooks/use-media-query"
import { spanLabel } from "@/lib/calendar/grid"
import type { CalendarItem } from "@/lib/calendar/types"
import { toneOf } from "./tones"

const NARROW = "(max-width: 767px)"

/**
 * 그 달을 처음부터 끝까지 덮는 기간(해를 넘는 지원사업 …) — 어느 달을 열어도 같은 목록이라 달력 위에 펼치지 않고
 * 달 제목 옆 알약 하나에 담는다. 누르면 PC 는 팝오버, 폰은 아래 서랍.
 */
export function PeriodPill({ items, calendarOrder, onOpen }: { items: CalendarItem[]; calendarOrder: string[]; onOpen: (item: CalendarItem) => void }) {
  const [open, setOpen] = useState(false)
  const narrow = useMediaQuery(NARROW)
  if (items.length === 0) return null

  const trigger =
    "touch-target glass-pill inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[12px] text-muted-foreground transition-colors hover:text-foreground"
  const label = (
    <>
      기간 <b className="font-semibold text-foreground tabular-nums">{items.length}</b>
    </>
  )
  const list = (
    <ul className="flex flex-col" data-period-list>
      {items.map((i) => (
        <PeriodRow
          key={i.id}
          item={i}
          calendarOrder={calendarOrder}
          onOpen={(item) => {
            setOpen(false)
            onOpen(item)
          }}
        />
      ))}
    </ul>
  )

  if (narrow) {
    return (
      <>
        <button type="button" data-period-pill aria-label={`기간 ${items.length}건`} className={trigger} onClick={() => setOpen(true)}>
          {label}
        </button>
        <Drawer open={open} onOpenChange={setOpen} repositionInputs={false}>
          <DrawerContent
            data-period-sheet
            aria-describedby={undefined}
            overlayClassName="bg-black/40 supports-backdrop-filter:backdrop-blur-none"
            className="glass max-h-[80dvh] pb-[calc(var(--safe-bottom)+12px)] pl-[var(--safe-left)] pr-[var(--safe-right)]"
          >
            <DrawerTitle className="px-4 pt-2 pb-2 text-[15px] font-semibold">기간 {items.length}</DrawerTitle>
            <div className="mx-2 min-h-0 overflow-y-auto rounded-xl bg-background px-2 py-2">{list}</div>
          </DrawerContent>
        </Drawer>
      </>
    )
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger data-period-pill aria-label={`기간 ${items.length}건`} className={trigger}>
        {label}
      </PopoverTrigger>
      <PopoverContent align="start" side="bottom" data-period-sheet className="glass max-h-[60vh] w-[420px] overflow-y-auto rounded-2xl p-1.5">
        <div className="rounded-xl bg-background p-1.5">{list}</div>
      </PopoverContent>
    </Popover>
  )
}

/** 기간 한 줄 — 알약 목록과 그날 목록의 「진행 중인 기간」 이 같이 쓴다 */
export function PeriodRow({ item, calendarOrder, onOpen }: { item: CalendarItem; calendarOrder: string[]; onOpen: (item: CalendarItem) => void }) {
  const tone = toneOf(item, calendarOrder)
  const inner = (
    <>
      <span className={`size-1.5 shrink-0 rounded-full ${tone.dot}`} aria-hidden />
      <span className="shrink-0 text-[11.5px] text-muted-foreground">{item.tag}</span>
      <span className="min-w-0 flex-1 truncate">{item.title}</span>
      <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{spanLabel(item)}</span>
    </>
  )
  const row = "flex w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1.5 text-left text-[12.5px]"
  return (
    <li className="min-w-0">
      {item.href ? (
        <Link href={item.href} className={`${row} hover:bg-muted`}>
          {inner}
        </Link>
      ) : item.group === "works" ? (
        <button type="button" data-event-row={item.id} onClick={() => onOpen(item)} className={`${row} hover:bg-muted`}>
          {inner}
        </button>
      ) : (
        <div className={row}>{inner}</div>
      )}
    </li>
  )
}
