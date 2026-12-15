"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { format } from "date-fns"
// date-fns 의 ko 가 아니라 DayPicker 의 ko — 드롭다운 · 이동 버튼의 화면낭독 이름까지 한국어다
import { ko } from "react-day-picker/locale"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowDown01Icon, ArrowLeft01Icon, ArrowRight01Icon } from "@hugeicons/core-free-icons"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Spinner } from "@/components/ui/spinner"
import { useMediaQuery } from "@/hooks/use-media-query"
import { useVisibleInterval } from "@/hooks/use-visible-interval"
import {
  addDayKey,
  gridWindow,
  itemDayKeys,
  monthGrid,
  monthKey,
  parseMonthKey,
  shiftMonth,
  thisSeoulMonth,
  todayKey,
} from "@/lib/calendar/grid"
import { splitMonth } from "@/lib/calendar/periods"
import { CALENDAR_GROUPS, calendarGroupsFor, type CalendarGroup, type CalendarItem, type CalendarResponse } from "@/lib/calendar/types"
import { CalendarFilters } from "./calendar-filters"
import { AgendaList } from "./agenda-list"
import { EventDetail } from "./event-detail"
import { MonthGrid } from "./month-grid"
import { PeriodPill } from "./period-pill"

export type CalendarPrefs = {
  groups: CalendarGroup[]
  /** 끈 웍스 캘린더 id */
  hiddenCalendars: string[]
  taskScope: "mine" | "all"
}

const PREFS_KEY = "omnis.calendar.prefs.v1"
const DEFAULT_PREFS: CalendarPrefs = {
  groups: CALENDAR_GROUPS.filter((g) => g.defaultOn).map((g) => g.key),
  hiddenCalendars: [],
  taskScope: "mine",
}

/** 켜고 끈 것은 이 브라우저에만 남긴다. 저장소가 막혀 있어도(사생활 보호 창) 화면은 돈다 */
function readPrefs(): CalendarPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY)
    if (!raw) return DEFAULT_PREFS
    const p = JSON.parse(raw) as Partial<CalendarPrefs>
    const known = new Set<string>(CALENDAR_GROUPS.map((g) => g.key))
    return {
      groups: Array.isArray(p.groups) ? p.groups.filter((g): g is CalendarGroup => known.has(g)) : DEFAULT_PREFS.groups,
      hiddenCalendars: Array.isArray(p.hiddenCalendars) ? p.hiddenCalendars.filter((x) => typeof x === "string") : [],
      taskScope: p.taskScope === "all" ? "all" : "mine",
    }
  } catch {
    return DEFAULT_PREFS
  }
}

function writePrefs(p: CalendarPrefs) {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(p))
  } catch {
    // 저장이 안 돼도 이번 화면에서는 그대로 쓴다
  }
}

/**
 * 마지막으로 받은 달력 — 달마다 하나. 뒤로 가기 · 다시 들어오기는 화면을 새로 만들어 예전에는 빈 칸(스켈레톤)으로 시작해
 * /api/calendar 응답을 기다렸다(2026-11-12 측정: 폰에서 화면이 바뀌기까지 0.2초 이상, 운영 왕복이면 더). 받아 둔 것을 먼저 그리고
 * 새로 받은 것으로 바꾼다. 모듈 변수라 새로고침하면 비고, 다른 사람 계정으로 들어오면 그 사이에 새로고침이 있다.
 */
const lastByMonth = new Map<string, CalendarResponse>()

/** 웍스 동기화 간격. 서버도 60초 안의 재시도는 요청 없이 돌려보낸다 */
const SYNC_MS = 60_000

export function CalendarView({
  isAdmin,
  intern = false,
  initialMonth,
  initialDay = null,
}: {
  isAdmin: boolean
  /** 인턴 — 본인 업무 마감만 받는다(서버가 거른다). 묶음 · 웍스 캘린더 거르개는 보이지 않는다 */
  intern?: boolean
  initialMonth: string | null
  /** 고른 채 열 날(YYYY-MM-DD) — 새 일정 알림을 누르면 온다. initialMonth 가 그 날의 달이다 */
  initialDay?: string | null
}) {
  const [ym, setYm] = useState(() => parseMonthKey(initialMonth) ?? thisSeoulMonth())
  const days = useMemo(() => monthGrid(ym.year, ym.month), [ym])
  const range = useMemo(() => gridWindow(days), [days])

  const [prefs, setPrefsState] = useState<CalendarPrefs>(DEFAULT_PREFS)
  const [prefsReady, setPrefsReady] = useState(false)
  useEffect(() => {
    setPrefsState(readPrefs())
    setPrefsReady(true)
  }, [])
  const setPrefs = useCallback((next: CalendarPrefs) => {
    setPrefsState(next)
    writePrefs(next)
  }, [])

  const [data, setData] = useState<CalendarResponse | null>(() => lastByMonth.get(monthKey(ym.year, ym.month)) ?? null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [selected, setSelected] = useState<string>(() =>
    initialDay && initialDay.startsWith(monthKey(ym.year, ym.month)) ? initialDay : defaultDay(ym.year, ym.month)
  )

  // 폰에서 아래 목록을 내리면 위 주 표시의 날짜가 따라간다 — 목록의 시작(selected)은 그대로 두고 표시만 옮긴다
  const [focus, setFocus] = useState<string | null>(null)

  // 마지막 요청만 반영한다 — 달을 빠르게 넘기면 앞의 응답이 늦게 와서 덮을 수 있다
  const seq = useRef(0)
  const load = useCallback(async () => {
    const mine = ++seq.current
    setLoading(true)
    // 이 달을 받아 둔 적이 있으면 그것부터 — 달을 오가거나 돌아올 때 빈 칸을 거치지 않는다
    const cached = lastByMonth.get(monthKey(ym.year, ym.month))
    if (cached) setData(cached)
    try {
      const qs = new URLSearchParams({
        from: range.from.toISOString(),
        until: range.until.toISOString(),
        groups: (intern ? calendarGroupsFor(true, ["tasks"]) : prefs.groups).join(","),
        taskScope: intern ? "mine" : prefs.taskScope,
      })
      const res = await fetch(`/api/calendar?${qs}`, { cache: "no-store" })
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`)
      const json = (await res.json()) as CalendarResponse
      if (mine !== seq.current) return
      lastByMonth.set(monthKey(ym.year, ym.month), json)
      setData(json)
      setError(null)
    } catch (err) {
      if (mine !== seq.current) return
      const message = err instanceof Error ? err.message : "불러오지 못했습니다"
      setError(message)
      toast.error(`캘린더를 불러오지 못했습니다 — ${message}`)
    } finally {
      if (mine === seq.current) setLoading(false)
    }
  }, [range, ym, prefs.groups, prefs.taskScope, intern])

  useEffect(() => {
    if (prefsReady) load()
  }, [load, prefsReady])

  // 웍스에서 당겨 오고, 바뀐 것이 있으면 다시 읽는다. 실패해도 화면은 DB 에 있는 것으로 그대로 보인다
  const worksConfigured = data?.worksConfigured ?? false
  const sync = useCallback(async () => {
    setSyncing(true)
    try {
      const res = await fetch("/api/calendar/sync", { method: "POST" })
      if (!res.ok) return
      const json = (await res.json()) as { changed: number; status: string }
      if (json.changed > 0) await load()
    } catch {
      // 배경 동기화 실패는 조용히 — 다음 주기에 다시 한다 (ux-rules 29 예외)
    } finally {
      setSyncing(false)
    }
  }, [load])

  const syncedMonth = useRef<string | null>(null)
  useEffect(() => {
    const key = monthKey(ym.year, ym.month)
    if (!worksConfigured || syncedMonth.current === key) return
    syncedMonth.current = key
    sync()
  }, [worksConfigured, ym, sync])
  useVisibleInterval(sync, SYNC_MS, worksConfigured)

  /** 그 달로 옮기고 그 날을 고른다. 날을 안 주면 이번 달은 오늘, 다른 달은 1일 */
  const goTo = useCallback((next: { year: number; month: number }, day?: string) => {
    // 같은 달이면 객체를 바꾸지 않는다 — 바꾸면 달 범위가 새로 잡혀 같은 달을 다시 읽는다
    setYm((prev) => (prev.year === next.year && prev.month === next.month ? prev : next))
    setSelected(day ?? defaultDay(next.year, next.month))
    setFocus(null)
    try {
      window.history.replaceState(null, "", `?month=${monthKey(next.year, next.month)}`)
    } catch {
      // 주소를 못 바꿔도 화면은 바뀐다
    }
  }, [])
  const goMonth = useCallback((next: { year: number; month: number }) => goTo(next), [goTo])

  // 달력 창에서 고른 날로 바로 — 몇 해 전이라도 화살표를 여러 번 누르지 않게
  const [pickerOpen, setPickerOpen] = useState(false)
  const pickDate = useCallback(
    (date: Date | undefined) => {
      if (!date) return
      setPickerOpen(false)
      // 달력의 Date 는 브라우저 시각 자정이다. 고른 칸의 연·월·일을 그대로 쓴다
      goTo({ year: date.getFullYear(), month: date.getMonth() + 1 }, format(date, "yyyy-MM-dd"))
    },
    [goTo]
  )

  const calendarOrder = useMemo(() => (data?.calendars ?? []).map((c) => c.id), [data])
  const visible = useMemo(() => {
    const hidden = new Set(prefs.hiddenCalendars)
    return (data?.items ?? []).filter((i) => !(i.group === "works" && i.calendarId && hidden.has(i.calendarId)))
  }, [data, prefs.hiddenCalendars])

  // 점은 칸에, 이 달을 다 덮는 기간은 알약에, 이 달 안에서 시작 · 끝나는 기간은 칸 바닥 선으로(lib/calendar/periods.ts)
  const monthFirst = `${monthKey(ym.year, ym.month)}-01`
  const monthLast = useMemo(() => days.filter((d) => d.inMonth).at(-1)!.key, [days])
  const { pointsByDay, fullMonth, rails } = useMemo(() => {
    const { points, fullMonth, rails } = splitMonth(visible, monthFirst, monthLast)
    const pointsByDay = new Map<string, CalendarItem[]>()
    for (const item of points) for (const key of itemDayKeys(item)) pointsByDay.set(key, [...(pointsByDay.get(key) ?? []), item])
    for (const list of pointsByDay.values()) list.sort(byTime)
    return { pointsByDay, fullMonth, rails }
  }, [visible, monthFirst, monthLast])

  // 웍스 일정 상세 — 옴니스에 원본이 없어 페이지 대신 패널(폰은 아래 서랍)로 연다
  const [detail, setDetail] = useState<CalendarItem | null>(null)
  const openDetail = useCallback((item: CalendarItem) => setDetail(item), [])

  const today = todayKey()
  const lastKey = days[days.length - 1].key
  const shown = focus ?? selected

  // 폰 — 기본은 고른 날이 든 한 주. 손잡이를 끌어 내리거나 누르면 한 달
  const narrow = useMediaQuery(NARROW)
  const [collapsed, setCollapsed] = useState(true)
  const stickyRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  /** 날을 고른다. 폰에서 목록을 내려 둔 상태면 목록 맨 위(그 날)로 올린다 */
  const selectDay = useCallback(
    (key: string) => {
      if (!key.startsWith(monthKey(ym.year, ym.month)) && !(key >= days[0].key && key <= lastKey)) {
        const [y, m] = key.split("-").map(Number)
        goTo({ year: y, month: m }, key)
      } else {
        setSelected(key)
        setFocus(null)
      }
      // 목록을 내려 둔 채 다른 날을 고르면 목록 맨 위(그 날)로 — 셸의 스크롤 칸이 움직인다(window 가 아니다)
      const list = listRef.current
      const scroller = scrollerOf(list)
      if (narrow && list && scroller) {
        const gap = list.getBoundingClientRect().top - (stickyRef.current?.getBoundingClientRect().bottom ?? 0) - 8
        if (gap < 0) scroller.scrollBy({ top: gap })
      }
    },
    [ym, days, lastKey, goTo, narrow]
  )

  const swipeWeek = useCallback(
    (delta: 1 | -1) => {
      const next = addDayKey(shown, delta * 7)
      // 다른 달로 넘어가면 그 달을 연다
      if (next.slice(0, 7) !== monthKey(ym.year, ym.month)) {
        const [y, m] = next.split("-").map(Number)
        goTo({ year: y, month: m }, next)
      } else selectDay(next)
    },
    [shown, ym, goTo, selectDay]
  )

  // 목록을 내리면 화면 위쪽(주 표시 바로 아래)에 걸린 날을 주 표시에 따라 보인다
  useEffect(() => {
    if (!narrow || !data) return
    let frame = 0
    const onScroll = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const line = (stickyRef.current?.getBoundingClientRect().bottom ?? 0) + 12
        let cur: string | null = null
        for (const el of document.querySelectorAll<HTMLElement>("[data-agenda-day]")) {
          if (el.getBoundingClientRect().top <= line) cur = el.dataset.agendaDay ?? null
          else break
        }
        setFocus(cur && cur !== selected ? cur : null)
      })
    }
    // 스크롤은 셸 안쪽 칸에서 일어나고 scroll 은 거품이 일지 않는다 — 문서에서 capture 로 받는다
    document.addEventListener("scroll", onScroll, { passive: true, capture: true })
    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true })
      cancelAnimationFrame(frame)
    }
  }, [narrow, data, selected])

  const handleDrag = useRef<number | null>(null)
  const handleDragged = useRef(false)
  const nextAfterGrid = addDayKey(lastKey, 1)
  const sticky = narrow && collapsed

  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 pt-4 pb-6 sm:px-6 lg:grid lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-6">
      <div
        ref={stickyRef}
        className={sticky ? "glass sticky! top-0 z-[var(--z-dock)] -mx-4 rounded-b-2xl px-4 pt-2 pb-1" : ""}
      >
        <div className="mb-3 flex flex-wrap items-center gap-1.5 sm:gap-2">
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              className="touch-target"
              aria-label="이전 달"
              onClick={() => goMonth(shiftMonth(ym.year, ym.month, -1))}
            >
              <HugeiconsIcon icon={ArrowLeft01Icon} size={16} />
            </Button>
            <h1 className="text-[17px] font-bold tracking-[-0.02em]" aria-live="polite">
              <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
                <PopoverTrigger
                  render={
                    <button
                      type="button"
                      aria-label={`${ym.year}년 ${ym.month}월 — 날짜로 이동`}
                      title="날짜로 이동"
                      className="touch-target flex items-center sm:min-w-[7.5em] justify-center gap-1 rounded-md px-1.5 tabular-nums transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    />
                  }
                >
                  {/* 폰은 한 줄에 다 들어가게 올해면 연도를 뺀다 */}
                  <span className={ym.year === thisSeoulMonth().year ? "hidden sm:inline" : ""}>{ym.year}년&nbsp;</span>
                  {ym.month}월
                  <HugeiconsIcon icon={ArrowDown01Icon} size={14} aria-hidden className="text-muted-foreground" />
                </PopoverTrigger>
                <PopoverContent align="start" side="bottom" className="w-auto p-0">
                  <Calendar
                    mode="single"
                    locale={ko}
                    captionLayout="dropdown"
                    startMonth={new Date(PICKER_FIRST_YEAR, 0)}
                    endMonth={new Date(new Date().getFullYear() + PICKER_YEARS_AHEAD, 11)}
                    defaultMonth={new Date(ym.year, ym.month - 1)}
                    selected={dateOfKey(selected)}
                    onSelect={pickDate}
                  />
                </PopoverContent>
              </Popover>
            </h1>
            <Button
              variant="ghost"
              size="icon-sm"
              className="touch-target"
              aria-label="다음 달"
              onClick={() => goMonth(shiftMonth(ym.year, ym.month, 1))}
            >
              <HugeiconsIcon icon={ArrowRight01Icon} size={16} />
            </Button>
          </div>
          <Button variant="outline" size="sm" className="touch-target" onClick={() => goMonth(thisSeoulMonth())}>
            오늘
          </Button>
          <PeriodPill items={fullMonth} calendarOrder={calendarOrder} onOpen={openDetail} />
          {(loading || syncing) && (
            <span className="flex items-center gap-1.5 text-[12px] text-muted-foreground" role="status">
              <Spinner className="size-3.5" />
              <span className="hidden sm:inline">{syncing ? "웍스 확인 중" : "불러오는 중"}</span>
            </span>
          )}
          {!intern && (
            <div className="ml-auto">
              <CalendarFilters prefs={prefs} onChange={setPrefs} data={data} isAdmin={isAdmin} onAudienceChanged={load} />
            </div>
          )}
        </div>

        {error && !data && (
          <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-destructive/40 px-3 py-2 text-[13px]">
            캘린더를 불러오지 못했습니다 — {error}
            <Button size="sm" variant="outline" className="touch-target" onClick={() => load()}>
              다시 시도
            </Button>
          </div>
        )}

        <section aria-label={`${ym.year}년 ${ym.month}월`} className="min-w-0">
          <MonthGrid
            days={days}
            pointsByDay={pointsByDay}
            rails={rails}
            selected={shown}
            today={today}
            onSelect={selectDay}
            onOpen={openDetail}
            calendarOrder={calendarOrder}
            collapsed={collapsed}
            onSwipeWeek={narrow && collapsed ? swipeWeek : undefined}
          />
          <button
            type="button"
            data-week-handle
            aria-expanded={!collapsed}
            aria-label={collapsed ? "한 달 보기" : "한 주 보기"}
            onPointerDown={(e) => {
              handleDrag.current = e.clientY
            }}
            onPointerUp={(e) => {
              const from = handleDrag.current
              handleDrag.current = null
              if (from === null) return
              const dy = e.clientY - from
              if (Math.abs(dy) > 16) {
                handleDragged.current = true
                setCollapsed(dy < 0)
              }
            }}
            onClick={() => {
              // 끌어서 이미 바꿨으면 뒤따르는 click 은 넘긴다
              if (handleDragged.current) {
                handleDragged.current = false
                return
              }
              setCollapsed((v) => !v)
            }}
            className="touch-target flex w-full touch-none items-center justify-center py-1.5 md:hidden"
          >
            <span className="h-1 w-9 rounded-full bg-muted-foreground/30" aria-hidden />
          </button>
        </section>
      </div>

      <div ref={listRef} className="min-w-0 pt-2 md:pt-4 lg:sticky lg:top-4 lg:self-start lg:pt-[52px]">
          <AgendaList
            startKey={selected}
            lastKey={lastKey}
            today={today}
            items={data ? visible : null}
            loading={loading}
            calendarOrder={calendarOrder}
            onOpen={openDetail}
            footer={
              <button
                type="button"
                onClick={() => {
                  const [y, m] = nextAfterGrid.split("-").map(Number)
                  goTo({ year: y, month: m }, nextAfterGrid)
                  scrollerOf(listRef.current)?.scrollTo({ top: 0 })
                }}
                className="touch-target mt-1 self-center rounded-full px-4 py-2 text-[12.5px] text-muted-foreground hover:text-foreground md:hidden"
              >
                {Number(nextAfterGrid.slice(5, 7))}월 {Number(nextAfterGrid.slice(8))}일부터 이어 보기
              </button>
            }
          />
      </div>

      <EventDetail item={detail} calendarOrder={calendarOrder} onClose={() => setDetail(null)} />
    </div>
  )
}

/** 세로로 스크롤되는 가장 가까운 조상 — 셸이 window 대신 안쪽 칸을 스크롤한다 */
function scrollerOf(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY
    if ((o === "auto" || o === "scroll") && p.scrollHeight > p.clientHeight) return p
  }
  return null
}

/** 폰 폭 — 한 주 접기 · 이어지는 목록 · 아래 서랍 */
const NARROW = "(max-width: 767px)"

/** 날짜 고르기 창의 연도 범위. 회사 기록(연혁)이 창업 무렵부터 있다 */
const PICKER_FIRST_YEAR = 2015
const PICKER_YEARS_AHEAD = 3

/** "YYYY-MM-DD" → 브라우저 시각 자정의 Date (달력 컴포넌트가 쓰는 꼴) */
function dateOfKey(key: string): Date {
  const [y, m, d] = key.split("-").map(Number)
  return new Date(y, m - 1, d)
}

/** 그 달을 열었을 때 처음 고를 날 — 이번 달이면 오늘, 아니면 1일 */
function defaultDay(year: number, month: number) {
  const today = todayKey()
  return today.startsWith(monthKey(year, month)) ? today : `${monthKey(year, month)}-01`
}

function byTime(a: CalendarItem, b: CalendarItem) {
  return Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start) || a.title.localeCompare(b.title)
}
