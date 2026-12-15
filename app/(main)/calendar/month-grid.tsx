"use client"

import { useMemo, useRef } from "react"
import { type GridDay, shortTime } from "@/lib/calendar/grid"
import { type RailSegment, weekRails } from "@/lib/calendar/periods"
import type { CalendarItem } from "@/lib/calendar/types"
import { toneOf } from "./tones"

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"]
const MAX_CHIPS = 3

/** 기간 선의 줄 높이(px). 이름이 붙는 줄은 글자 높이만큼 더 — 넓은 화면만 이름을 쓴다 */
const LANE = { wide: 6, wideLabeled: 18, narrow: 4 }

type Props = {
  days: GridDay[]
  /** 칸마다 그날의 점(하루 · 시각 일정) */
  pointsByDay: Map<string, CalendarItem[]>
  /** 이 달 안에서 시작하거나 끝나는 기간 — 칸 바닥의 선 */
  rails: CalendarItem[]
  selected: string
  today: string
  onSelect: (key: string) => void
  onOpen: (item: CalendarItem) => void
  calendarOrder: string[]
  /** 폰 — 고른 날이 든 한 주만 보인다(md 이상은 늘 한 달) */
  collapsed: boolean
  /** 한 주로 접힌 폰에서 좌우로 밀면. 없으면 밀기를 받지 않는다(PC) */
  onSwipeWeek?: (delta: 1 | -1) => void
}

export function MonthGrid({ days, pointsByDay, rails, selected, today, onSelect, onOpen, calendarOrder, collapsed, onSwipeWeek }: Props) {
  const weeks = useMemo(() => {
    const out: GridDay[][] = []
    for (let i = 0; i < days.length; i += 7) out.push(days.slice(i, i + 7))
    return out
  }, [days])
  const gridFirst = days[0]?.key ?? ""

  // 좌우로 밀어 주 넘기기 — 민 뒤에 오는 click 은 날 고르기로 받지 않는다
  const swipe = useRef<{ x: number; y: number } | null>(null)
  const swiped = useRef(false)

  return (
    <div
      className="touch-pan-y"
      onPointerDown={(e) => {
        swiped.current = false
        swipe.current = collapsed && onSwipeWeek ? { x: e.clientX, y: e.clientY } : null
      }}
      onPointerUp={(e) => {
        const s = swipe.current
        swipe.current = null
        if (!s) return
        const dx = e.clientX - s.x
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(e.clientY - s.y) * 1.5) {
          swiped.current = true
          onSwipeWeek?.(dx < 0 ? 1 : -1)
        }
      }}
      onClickCapture={(e) => {
        if (swiped.current) {
          swiped.current = false
          e.stopPropagation()
          e.preventDefault()
        }
      }}
    >
      <div className="grid grid-cols-7 border-b pb-1 text-center text-[11.5px] font-medium text-muted-foreground" aria-hidden>
        {WEEKDAYS.map((w, i) => (
          <div key={w} className={i === 0 ? "text-rose-600 dark:text-rose-400" : i === 6 ? "text-sky-700 dark:text-sky-400" : ""}>
            {w}
          </div>
        ))}
      </div>
      <div className="border-l" role="group" aria-label="날짜">
        {weeks.map((week) => {
          const hidden = collapsed && !week.some((d) => d.key === selected)
          return (
            <Week
              key={week[0].key}
              week={week}
              gridFirst={gridFirst}
              rails={rails}
              pointsByDay={pointsByDay}
              selected={selected}
              today={today}
              onSelect={onSelect}
              onOpen={onOpen}
              calendarOrder={calendarOrder}
              className={hidden ? "hidden md:grid" : "grid"}
            />
          )
        })}
      </div>
    </div>
  )
}

/** 줄마다 위치(top)와 그 줄의 선 위치(이름이 있는 줄은 이름 아래로 선을 내린다) */
function laneLayout(segs: RailSegment<CalendarItem>[], labeled: boolean) {
  const lanes = segs.reduce((m, s) => Math.max(m, s.lane + 1), 0)
  const tops: number[] = []
  const lineOffset: number[] = []
  let h = 0
  for (let l = 0; l < lanes; l++) {
    const hasLabel = labeled && segs.some((s) => s.lane === l && s.label)
    tops.push(h)
    lineOffset.push(hasLabel ? LANE.wideLabeled - LANE.wide : 0)
    h += labeled ? (hasLabel ? LANE.wideLabeled : LANE.wide) : LANE.narrow
  }
  return { tops, lineOffset, height: lanes ? h : 0 }
}

function Week({
  week,
  gridFirst,
  rails,
  pointsByDay,
  selected,
  today,
  onSelect,
  onOpen,
  calendarOrder,
  className,
}: Omit<Props, "days" | "collapsed" | "onSwipeWeek"> & { week: GridDay[]; gridFirst: string; className: string }) {
  const segs = useMemo(() => weekRails(rails, week.map((d) => d.key), gridFirst), [rails, week, gridFirst])
  const keys = week.map((d) => d.key)
  const wide = laneLayout(segs, true)
  const narrow = laneLayout(segs, false)

  return (
    <div
      className={`relative grid-cols-7 ${className}`}
      data-week={keys[0]}
      style={{ ["--rail-pad" as string]: `${narrow.height}px`, ["--rail-pad-sm" as string]: `${wide.height}px` }}
    >
      {week.map((d) => (
        <DayCell
          key={d.key}
          day={d}
          items={pointsByDay.get(d.key) ?? []}
          isToday={d.key === today}
          isSelected={d.key === selected}
          onSelect={() => onSelect(d.key)}
          onOpen={(item) => {
            onSelect(d.key)
            onOpen(item)
          }}
          calendarOrder={calendarOrder}
        />
      ))}

      {/* 기간 선 — 칸 바닥에 비워 둔 자리에만 그린다. 점(일정 칩) 위로 올라오지 않는다 */}
      {segs.length > 0 && (
        <>
          <Rails segs={segs} layout={narrow} calendarOrder={calendarOrder} labeled={false} className="sm:hidden" />
          <Rails segs={segs} layout={wide} calendarOrder={calendarOrder} labeled className="hidden sm:block" />
        </>
      )}
    </div>
  )
}

function Rails({
  segs,
  layout,
  calendarOrder,
  labeled,
  className,
}: {
  segs: RailSegment<CalendarItem>[]
  layout: ReturnType<typeof laneLayout>
  calendarOrder: string[]
  labeled: boolean
  className: string
}) {
  return (
    <div className={`pointer-events-none absolute inset-x-0 bottom-1 ${className}`} style={{ height: layout.height }} data-rails aria-hidden>
      {segs.map((s) => {
        const tone = toneOf(s.item, calendarOrder)
        const top = layout.tops[s.lane]
        const off = layout.lineOffset[s.lane]
        return (
          <div
            key={s.item.id}
            data-rail={s.item.id}
            className="absolute"
            style={{
              left: `calc(${(s.startCol / 7) * 100}% + 4px)`,
              width: `calc(${((s.endCol - s.startCol + 1) / 7) * 100}% - 8px)`,
              top,
              height: off + (labeled ? 3 : 2),
            }}
          >
            {labeled && s.label && <span className="block truncate text-[10px] leading-[12px] text-muted-foreground">{s.item.title}</span>}
            <span className={`absolute inset-x-0 bottom-0 block rounded-full opacity-45 ${tone.dot}`} style={{ height: labeled ? 3 : 2 }} />
          </div>
        )
      })}
    </div>
  )
}

function DayCell({
  day,
  items,
  isToday,
  isSelected,
  onSelect,
  onOpen,
  calendarOrder,
}: {
  day: GridDay
  items: CalendarItem[]
  isToday: boolean
  isSelected: boolean
  onSelect: () => void
  onOpen: (item: CalendarItem) => void
  calendarOrder: string[]
}) {
  const label = `${day.key.slice(5, 7).replace(/^0/, "")}월 ${day.day}일, 일정 ${items.length}건`
  // 칸 전체가 날 고르기 단추(뒤에 깔린 absolute 단추)이고, 웍스 일정 줄만 그 위에서 따로 눌린다 — 단추 안에 단추를 넣지 않으려고
  return (
    <div
      data-day={day.key}
      className={`relative flex min-h-[52px] min-w-0 flex-col items-stretch gap-0.5 border-r border-b p-1 pb-[calc(var(--rail-pad)+6px)] text-left sm:min-h-[96px] sm:pb-[calc(var(--rail-pad-sm)+6px)] ${
        day.inMonth ? "" : "bg-muted/30 text-muted-foreground"
      } ${isSelected ? "bg-primary/[0.06] ring-1 ring-inset ring-primary/40" : ""}`}
    >
      <button
        type="button"
        aria-pressed={isSelected}
        aria-current={isToday ? "date" : undefined}
        aria-label={label}
        onClick={onSelect}
        className="absolute inset-0 outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      />
      <span
        aria-hidden
        className={`pointer-events-none relative flex size-6 items-center justify-center self-center rounded-full text-[12px] tabular-nums sm:self-start ${
          isToday ? "bg-primary font-semibold text-primary-foreground" : day.weekday === 0 ? "text-rose-600 dark:text-rose-400" : ""
        }`}
      >
        {day.day}
      </span>

      {/* 좁은 화면 — 점만 */}
      <span className="pointer-events-none relative flex flex-wrap justify-center gap-0.5 sm:hidden" aria-hidden>
        {items.slice(0, 4).map((i) => (
          <span key={i.id} className={`size-1.5 rounded-full ${toneOf(i, calendarOrder).dot} ${i.muted ? "opacity-40" : ""}`} />
        ))}
      </span>

      {/* 넓은 화면 — 점 + 시각 + 제목, 셋까지. 웍스 일정은 눌러서 상세를 연다 */}
      <span className="pointer-events-none relative hidden min-w-0 flex-col gap-px sm:flex">
        {items.slice(0, MAX_CHIPS).map((i) => {
          const body = (
            <>
              <span className={`size-1.5 shrink-0 rounded-full ${toneOf(i, calendarOrder).dot}`} aria-hidden />
              {!i.allDay && <span className="shrink-0 text-muted-foreground tabular-nums">{shortTime(i.start)}</span>}
              <span className={`min-w-0 truncate ${i.muted ? "text-muted-foreground line-through decoration-1" : ""}`}>{i.title}</span>
            </>
          )
          const row = "flex min-w-0 items-center gap-1 rounded-[3px] px-0.5 text-left text-[11px] leading-[15px]"
          return i.group === "works" ? (
            <button
              key={i.id}
              type="button"
              data-event-chip={i.id}
              onClick={() => onOpen(i)}
              className={`pointer-events-auto outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring ${row}`}
            >
              {body}
            </button>
          ) : (
            <span key={i.id} aria-hidden className={row}>
              {body}
            </span>
          )
        })}
        {items.length > MAX_CHIPS && (
          <span aria-hidden className="px-0.5 text-[10.5px] text-muted-foreground">+{items.length - MAX_CHIPS}건 더</span>
        )}
      </span>
    </div>
  )
}
