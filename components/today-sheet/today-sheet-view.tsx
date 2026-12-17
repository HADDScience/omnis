"use client"

import { useRef, useState, type CSSProperties, type ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Cancel01Icon } from "@hugeicons/core-free-icons"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import { useMediaQuery } from "@/hooks/use-media-query"
import { PHONE_TOUCH_QUERY } from "@/lib/keyboard-viewport"
import { remaining } from "@/lib/today-sheet/deck"
import type { Deck } from "@/lib/today-sheet/types"
import { cn } from "@/lib/utils"
import { FinBody, ReviewCardBody, TaskCardBody } from "./today-cards"
import { TodayChatPeek } from "./today-chat-peek"
import { useTodaySheet } from "./today-sheet-context"

/** 덱 색 — 오늘 할 일은 파랑, 대화 확인은 보라. 카드 · 단추 · 진행 표시가 --acc 하나를 본다 */
export const DECK_ACC: Record<Deck, string> = { brief: "oklch(0.55 0.19 255)", review: "oklch(0.6 0.17 300)" }
const LABEL: Record<Deck, string> = { brief: "오늘 할 일", review: "대화 확인" }

/**
 * 오늘 아침 시트 — 폰은 아래 서랍, PC 는 가운데 판. 덱 두 개(탭), 한 장씩 넘긴다(밀기 · ← → · 넘기기 · 나중에).
 * 대화 확인 카드에서 「대화 보기」 를 누르면 폰은 시트 안에서 대화로 바뀌고, PC 는 카드 옆에 대화를 나란히 편다(「겹쳐」 로 바꿀 수 있다).
 */
export function TodaySheetView() {
  const s = useTodaySheet()
  const phone = useMediaQuery(PHONE_TOUCH_QUERY)
  const [overlap, setOverlap] = useState(false)
  if (!s?.sheet) return null
  const open = s.open !== null
  const onOpenChange = (o: boolean) => !o && s.close()
  const card = s.cards[s.pos]
  const peekCard = s.peek && card?.type === "review" && card.id === s.peek ? card : null
  const style = { "--acc": DECK_ACC[s.deck] } as CSSProperties

  const deckPane = <DeckPane />
  if (phone) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange} repositionInputs={false} noBodyStyles>
        <DrawerContent
          data-today-sheet={s.deck}
          aria-describedby={undefined}
          style={style}
          overlayClassName="bg-black/40 supports-backdrop-filter:backdrop-blur-none"
          className="glass h-[92dvh] max-h-[92dvh] pb-[var(--safe-bottom)] pl-[var(--safe-left)] pr-[var(--safe-right)]"
        >
          <DrawerTitle className="sr-only">오늘 아침</DrawerTitle>
          {peekCard ? (
            <div className="mx-2 mt-2 min-h-0 flex-1 overflow-hidden rounded-xl">
              <TodayChatPeek card={peekCard} me={s.me} onBack={() => s.setPeek(null)} />
            </div>
          ) : (
            deckPane
          )}
        </DrawerContent>
      </Drawer>
    )
  }
  const side = !!peekCard && !overlap
  const layout = (
    <div className="flex shrink-0 rounded-full bg-muted p-0.5 text-[12px]" role="group" aria-label="대화 보기 배치">
      {(
        [
          [false, "나란히"],
          [true, "겹쳐"],
        ] as const
      ).map(([v, l]) => (
        <button
          key={l}
          type="button"
          data-today-layout={v ? "overlap" : "side"}
          aria-pressed={overlap === v}
          onClick={() => setOverlap(v)}
          className={cn("rounded-full px-2.5 py-1", overlap === v && "bg-background font-semibold shadow-sm")}
        >
          {l}
        </button>
      ))}
    </div>
  )
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-today-sheet={s.deck}
        aria-describedby={undefined}
        showCloseButton={false}
        style={style}
        className={cn(
          "glass flex h-[min(780px,88vh)] w-[calc(var(--app-vw,100vw)-1.5rem)] flex-row gap-0 overflow-hidden rounded-2xl p-0 transition-[max-width] duration-200",
          side ? "max-w-[min(1120px,calc(100vw-3rem))] sm:max-w-[min(1120px,calc(100vw-3rem))]" : "max-w-[480px] sm:max-w-[480px]",
        )}
      >
        <DialogTitle className="sr-only">오늘 아침</DialogTitle>
        {side && (
          <div className="min-w-0 flex-1 border-r">
            <TodayChatPeek card={peekCard} me={s.me} head={layout} dock={false} />
          </div>
        )}
        <div className="relative flex w-full max-w-[480px] min-w-0 shrink-0 flex-col">
          {deckPane}
          {peekCard && overlap && (
            <div className="absolute inset-0 z-10 flex flex-col bg-background">
              <TodayChatPeek card={peekCard} me={s.me} head={layout} onBack={() => s.setPeek(null)} />
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function DeckPane() {
  const s = useTodaySheet()!
  const sheet = s.sheet!
  const card = s.cards[s.pos]
  const drag = useRef<{ x: number; y: number; id: number } | null>(null)
  const [dx, setDx] = useState(0)
  const n = s.cards.length - 1

  // 옆으로 밀어 넘긴다 — 세로 스크롤 · 글 고르기와 겹치지 않게 가로로 분명히 움직였을 때만
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse") return
    const t = e.target as HTMLElement
    if (t.closest("input,textarea,button,a,[data-today-quote]")) return
    drag.current = { x: e.clientX, y: e.clientY, id: e.pointerId }
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    const x = e.clientX - d.x
    if (Math.abs(e.clientY - d.y) > Math.abs(x) && Math.abs(x) < 12) return
    setDx(x)
  }
  const end = () => {
    if (!drag.current) return
    drag.current = null
    if (dx < -70) s.go(1)
    else if (dx > 70) s.go(-1)
    setDx(0)
  }

  let body: ReactNode = null
  if (card?.type === "task") body = <TaskCardBody key={card.id} task={card.task} />
  else if (card?.type === "review") body = <ReviewCardBody key={card.id} card={card} />
  else if (card?.type === "fin") body = <FinBody />

  return (
    <div
      className="flex min-h-0 flex-1 flex-col outline-none"
      tabIndex={-1}
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).closest("input,textarea")) return
        if (e.key === "ArrowRight") s.go(1)
        if (e.key === "ArrowLeft") s.go(-1)
      }}
    >
      <div className="flex shrink-0 items-center gap-2 px-3 pt-3 pb-2">
        <div role="tablist" aria-label="덱" className="flex flex-1 gap-1 rounded-full bg-muted p-1">
          {(["brief", "review"] as Deck[]).map((d) => {
            const left = remaining(sheet, d, s.progress)
            const on = s.deck === d
            return (
              <button
                key={d}
                type="button"
                role="tab"
                aria-selected={on}
                data-today-tab={d}
                onClick={() => s.openDeck(d)}
                className={cn(
                  "flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full text-[13.5px] font-semibold text-muted-foreground transition-colors",
                  on && "bg-background text-foreground shadow-sm",
                )}
              >
                <span className="size-2 rounded-full" style={{ background: DECK_ACC[d] }} aria-hidden />
                {LABEL[d]}
                {left > 0 && (
                  <span className="grid h-[19px] min-w-[19px] place-items-center rounded-full px-1 text-[11.5px] text-white" style={{ background: DECK_ACC[d] }}>
                    {left}
                  </span>
                )}
              </button>
            )
          })}
        </div>
        <button type="button" onClick={s.close} aria-label="닫기" className="grid size-10 shrink-0 place-items-center rounded-full hover:bg-muted">
          <HugeiconsIcon icon={Cancel01Icon} size={18} aria-hidden />
        </button>
      </div>
      {n > 0 && (
        <div className="flex shrink-0 gap-1 px-4 pb-2" aria-label={`${n}장 중 ${Math.min(s.pos + 1, n)}번째`}>
          {s.cards.slice(0, n).map((c, i) => (
            <span
              key={c.id}
              className={cn("h-1 flex-1 rounded-full bg-foreground/10", i < s.pos && "bg-[color-mix(in_srgb,var(--acc)_45%,transparent)]", i === s.pos && "bg-[var(--acc)]")}
            />
          ))}
        </div>
      )}
      <div
        data-today-deck
        className="mx-2 min-h-0 flex-1 touch-pan-y overflow-x-hidden overflow-y-auto rounded-xl bg-background px-3.5 py-4"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={end}
        onPointerCancel={end}
        style={dx ? { transform: `translateX(${dx}px)`, opacity: 1 - Math.min(Math.abs(dx) / 400, 0.4) } : { transition: "transform 160ms" }}
      >
        {n === 0 && card?.type === "fin" ? <EmptyDeck /> : body}
      </div>
      {card && card.type !== "fin" && (
        <div className="flex shrink-0 items-center gap-2 px-3 py-2.5">
          <button type="button" data-today-later onClick={s.later} className="inline-flex min-h-[40px] items-center px-2 text-[13.5px] text-muted-foreground hover:text-foreground">
            나중에
          </button>
          <span className="flex-1 text-center text-[12.5px] text-muted-foreground tabular-nums">
            {s.pos + 1} / {n}
          </span>
          <button type="button" data-today-skip onClick={() => s.go(1)} className="inline-flex min-h-[40px] items-center px-2 text-[13.5px] text-muted-foreground hover:text-foreground">
            넘기기
          </button>
        </div>
      )}
    </div>
  )
}

function EmptyDeck() {
  const s = useTodaySheet()!
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="text-[17px] font-bold">{s.deck === "brief" ? "오늘 할 일이 없어요" : "확인할 대화가 없어요"}</p>
      <button type="button" onClick={s.close} className="inline-flex min-h-[40px] items-center rounded-full bg-[var(--acc)] px-5 text-[13.5px] font-semibold text-white">
        닫기
      </button>
    </div>
  )
}
