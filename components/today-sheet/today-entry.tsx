"use client"

import { HugeiconsIcon } from "@hugeicons/react"
import { Tick02Icon } from "@hugeicons/core-free-icons"
import { remaining, total } from "@/lib/today-sheet/deck"
import type { Deck } from "@/lib/today-sheet/types"
import { cn } from "@/lib/utils"
import { useTodaySheet } from "./today-sheet-context"
import { DECK_ACC } from "./today-sheet-view"

const LABEL: Record<Deck, string> = { brief: "오늘 할 일", review: "대화 확인" }

/**
 * 입구 카드 — 채팅 목록 맨 위(where="list")와 방 대화의 「오늘」 날짜 줄 아래(where="room").
 * 칸 둘(오늘 할 일 · 대화 확인)을 누르면 그 덱으로 시트가 열린다. 둘 다 끝나면 「오늘 아침 · 완료」 한 줄로 접힌다.
 * 문맥이 없으면(스위치 꺼짐 · 메신저 밖) 아무것도 그리지 않는다.
 */
export function TodayEntry({ where }: { where: "list" | "room" }) {
  const s = useTodaySheet()
  if (!s?.sheet) return null
  const { sheet, progress } = s
  const left = { brief: remaining(sheet, "brief", progress), review: remaining(sheet, "review", progress) }
  const all = { brief: total(sheet, "brief", progress), review: total(sheet, "review", progress) }
  if (all.brief + all.review === 0) return null
  const complete = (left.brief === 0 || s.done.brief) && (left.review === 0 || s.done.review)
  const wrap = where === "list" ? "mx-2 mb-1.5" : "mx-auto my-2 w-full max-w-[520px] px-3"

  if (complete) {
    return (
      <div className={wrap}>
        <button
          type="button"
          data-today-entry="done"
          onClick={() => s.openDeck("brief")}
          className="flex w-full items-center justify-center gap-1.5 py-1.5 text-[12.5px] text-muted-foreground hover:text-foreground"
        >
          <HugeiconsIcon icon={Tick02Icon} size={13} strokeWidth={2.4} className="text-emerald-600" aria-hidden />
          오늘 아침 · 완료
        </button>
      </div>
    )
  }
  return (
    <div className={wrap}>
      <div data-today-entry={where} className="glass grid grid-cols-2 gap-1.5 rounded-2xl p-1.5">
        {(["brief", "review"] as Deck[]).map((d) => {
          const doneN = all[d] - left[d]
          const off = all[d] === 0
          return (
            <button
              key={d}
              type="button"
              data-today-cell={d}
              disabled={off}
              onClick={() => s.openDeck(d)}
              className={cn(
                "flex min-h-[64px] flex-col justify-between gap-1.5 rounded-xl bg-background/70 px-3 py-2.5 text-left transition-colors hover:bg-background disabled:opacity-50",
                "dark:bg-white/[0.05] dark:hover:bg-white/[0.09]",
              )}
            >
              <span className="flex items-center gap-1.5 text-[13.5px] font-semibold">
                <span className="size-2 rounded-full" style={{ background: DECK_ACC[d] }} aria-hidden />
                {LABEL[d]}
                <b className="ml-auto text-[17px] tabular-nums" style={{ color: left[d] ? DECK_ACC[d] : undefined }}>
                  {left[d] || <HugeiconsIcon icon={Tick02Icon} size={15} strokeWidth={2.4} className="text-emerald-600" aria-label="끝" />}
                </b>
              </span>
              <span className="h-1 overflow-hidden rounded-full bg-foreground/10" aria-label={`${all[d]}개 중 ${doneN}개 끝`}>
                <span className="block h-full rounded-full transition-[width]" style={{ width: `${all[d] ? (doneN / all[d]) * 100 : 0}%`, background: DECK_ACC[d] }} />
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
