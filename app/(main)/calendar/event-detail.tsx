"use client"

import type { ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Clock01Icon, LinkSquare02Icon, Location01Icon, Note01Icon, RepeatIcon, UserGroupIcon, UserIcon } from "@hugeicons/core-free-icons"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { useMediaQuery } from "@/hooks/use-media-query"
import { whenLabel } from "@/lib/calendar/grid"
import { WORKS_CALENDAR_URL, type CalendarItem, type CalendarPerson } from "@/lib/calendar/types"
import { toneOf } from "./tones"

/** 폰 폭이면 아래 서랍, 넓으면 오른쪽 패널. 터치 여부는 보지 않는다 — 좁은 PC 창도 서랍이 낫다 */
const NARROW = "(max-width: 767px)"

const PARTSTAT: Record<string, string> = {
  ACCEPTED: "수락",
  DECLINED: "거절",
  TENTATIVE: "미정",
  "NEEDS-ACTION": "응답 전",
  DELEGATED: "위임",
}

/**
 * 웍스 일정 상세 — 옴니스에 원본이 없는 일정이라 읽기만 한다. 없는 칸은 줄째 숨긴다.
 * 보이는 것은 캘린더 응답에 이미 실린 것뿐이다 — 공개 범위(audience)는 /api/calendar 가 이미 걸렀다.
 */
export function EventDetail({
  item,
  calendarOrder,
  onClose,
}: {
  item: CalendarItem | null
  calendarOrder: string[]
  onClose: () => void
}) {
  const narrow = useMediaQuery(NARROW)
  const open = item !== null
  const onOpenChange = (next: boolean) => {
    if (!next) onClose()
  }

  if (narrow) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange} repositionInputs={false}>
        <DrawerContent
          data-event-detail
          aria-describedby={undefined}
          overlayClassName="bg-black/40 supports-backdrop-filter:backdrop-blur-none"
          className="glass max-h-[88dvh] pb-[calc(var(--safe-bottom)+12px)] pl-[var(--safe-left)] pr-[var(--safe-right)]"
        >
          {item && <DetailBody item={item} calendarOrder={calendarOrder} Title={DrawerTitle} />}
        </DrawerContent>
      </Drawer>
    )
  }
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        data-event-detail
        aria-describedby={undefined}
        className="glass gap-0 overflow-hidden rounded-2xl border-0 p-0 data-[side=right]:inset-y-3 data-[side=right]:right-3 data-[side=right]:h-auto data-[side=right]:w-[min(380px,calc(100vw-1.5rem))] data-[side=right]:border-l-0 data-[side=right]:sm:max-w-[380px]"
      >
        {item && <DetailBody item={item} calendarOrder={calendarOrder} Title={SheetTitle} />}
      </SheetContent>
    </Sheet>
  )
}

function DetailBody({
  item,
  calendarOrder,
  Title,
}: {
  item: CalendarItem
  calendarOrder: string[]
  Title: typeof SheetTitle | typeof DrawerTitle
}) {
  const tone = toneOf(item, calendarOrder)
  const attendees = item.attendees ?? []
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-5 pt-4 pb-3 pr-12">
        <div className="mb-1 flex min-w-0 items-center gap-1.5 text-[12px] text-muted-foreground">
          <span className={`size-2 shrink-0 rounded-full ${tone.dot}`} aria-hidden />
          <span className="min-w-0 truncate" data-event-calendar>
            {item.tag}
          </span>
          {item.muted && <span className="shrink-0 rounded-full border px-1.5 text-[11px]">미정</span>}
        </div>
        <Title className="text-[17px] leading-snug font-semibold break-keep [overflow-wrap:anywhere]">{item.title}</Title>
      </div>

      <div className="mx-2 min-h-0 flex-1 overflow-y-auto rounded-xl bg-background px-3.5 py-3">
        <dl className="flex flex-col gap-3 text-[13.5px]">
          <Row icon={Clock01Icon} label="일시">
            <span className="tabular-nums" data-event-when>
              {whenLabel(item)}
            </span>
            {item.recurring && (
              <span className="mt-0.5 flex items-center gap-1 text-[12px] text-muted-foreground">
                <HugeiconsIcon icon={RepeatIcon} size={12} aria-hidden />
                반복 일정
              </span>
            )}
          </Row>
          {item.location && (
            <Row icon={Location01Icon} label="장소">
              <span data-event-location>{item.location}</span>
            </Row>
          )}
          {item.organizer && (
            <Row icon={UserIcon} label="주관">
              <span data-event-organizer className="flex min-w-0">
                <Person person={item.organizer} />
              </span>
            </Row>
          )}
          {attendees.length > 0 && (
            <Row icon={UserGroupIcon} label={`참석자 ${attendees.length}명`}>
              <ul className="flex flex-col gap-1" data-event-attendees>
                {attendees.map((a, i) => (
                  <li key={`${a.email ?? a.name}-${i}`} className="flex min-w-0 items-baseline gap-1.5">
                    <Person person={a} />
                    {a.partstat && PARTSTAT[a.partstat] && (
                      <span className="shrink-0 text-[11.5px] text-muted-foreground">{PARTSTAT[a.partstat]}</span>
                    )}
                  </li>
                ))}
              </ul>
            </Row>
          )}
          {item.description && (
            <Row icon={Note01Icon} label="설명">
              <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]" data-event-description>
                {item.description.trim()}
              </p>
            </Row>
          )}
        </dl>
      </div>

      <div className="flex items-center justify-end px-4 pt-3 pb-1">
        <a
          href={WORKS_CALENDAR_URL}
          target="_blank"
          rel="noopener noreferrer"
          data-event-works-link
          className="touch-target inline-flex h-9 items-center gap-1.5 rounded-full border bg-background px-3.5 text-[13px] font-medium transition-colors hover:bg-muted"
        >
          웍스에서 열기
          <HugeiconsIcon icon={LinkSquare02Icon} size={14} aria-hidden />
        </a>
      </div>
    </div>
  )
}

function Row({ icon, label, children }: { icon: typeof Clock01Icon; label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 gap-2.5">
      <dt className="mt-0.5 shrink-0 text-muted-foreground">
        <HugeiconsIcon icon={icon} size={16} aria-hidden />
        <span className="sr-only">{label}</span>
      </dt>
      <dd className="flex min-w-0 flex-1 flex-col">{children}</dd>
    </div>
  )
}

function Person({ person }: { person: CalendarPerson }) {
  if (!person.name) return <span className="min-w-0 truncate">{person.email}</span>
  return (
    <span className="min-w-0 truncate">
      {person.name}
      {person.email && <span className="ml-1 text-[12px] text-muted-foreground">{person.email}</span>}
    </span>
  )
}
