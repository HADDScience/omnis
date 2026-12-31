"use client"

import { useState } from "react"
import { Pill } from "@/components/chat/step-sheet"
import { Input } from "@/components/ui/input"
import { dueLabel } from "@/lib/task-series"
import { cn } from "@/lib/utils"

export interface RoundRow {
  seq: number
  dueDate: string
  assigneeIds: string[]
  skipped: boolean
  /** 고칠 수 없는 회차(이미 업무로 만들어졌거나 멈춘 반복) */
  locked?: boolean
  /** 오른쪽에 붙는 것 — 만든 업무로 가는 링크 */
  end?: React.ReactNode
}

type RoundChange = Partial<Pick<RoundRow, "dueDate" | "assigneeIds" | "skipped">>

/**
 * 반복 업무의 회차 목록 — 업무 지시 폼의 미리보기, 업무 등록 창, 업무 상세가 같이 쓴다.
 * 줄을 누르면 그 자리에서 펼쳐 마감일 · 담당을 바꾼다. single 이면 한 명만 고른다(차례로).
 */
export function SeriesRounds({
  rounds,
  users,
  single,
  busy,
  onChange,
}: {
  rounds: RoundRow[]
  users: { id: string; name: string }[]
  single: boolean
  busy?: boolean
  onChange: (seq: number, change: RoundChange) => void
}) {
  const [open, setOpen] = useState<number | null>(null)
  const nameOf = (id: string) => users.find((u) => u.id === id)?.name ?? "(없는 사람)"
  return (
    <ol data-series-rounds aria-busy={busy} className="flex flex-col divide-y overflow-hidden rounded-xl border bg-background">
      {rounds.map((r) => {
        const names = r.assigneeIds.map(nameOf).join(", ") || "담당 없음"
        const line = (
          <>
            <span className="w-6 shrink-0 text-right text-[12px] text-muted-foreground tabular-nums">{r.seq}</span>
            <span className={cn("w-[108px] shrink-0 text-[13.5px] whitespace-nowrap tabular-nums", r.skipped && "line-through")}>{dueLabel(r.dueDate)}</span>
            <span className={cn("min-w-0 flex-1 truncate text-[13.5px] font-medium", r.skipped && "font-normal line-through")}>{names}</span>
          </>
        )
        const row = "flex min-h-[44px] min-w-0 flex-1 items-center gap-2 px-2 text-left"
        return (
          <li key={r.seq} data-series-round={r.seq} data-skipped={r.skipped || undefined}>
            <div className={cn("flex items-center", r.skipped && "text-muted-foreground")}>
              {r.locked ? (
                <div className={row}>{line}</div>
              ) : (
                <button type="button" aria-expanded={open === r.seq} disabled={busy} onClick={() => setOpen((o) => (o === r.seq ? null : r.seq))} className={cn(row, "transition-colors hover:bg-muted/50")}>
                  {line}
                </button>
              )}
              {r.end}
              {!r.locked && (
                <button
                  type="button"
                  aria-pressed={r.skipped}
                  aria-label={`${r.seq}회차 건너뛰기`}
                  disabled={busy}
                  onClick={() => onChange(r.seq, { skipped: !r.skipped })}
                  className="min-h-[44px] shrink-0 px-3 text-[12.5px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                >
                  {r.skipped ? "되살리기" : "건너뛰기"}
                </button>
              )}
            </div>
            {open === r.seq && !r.locked && (
              <div className="flex flex-col gap-2 border-t bg-muted/30 px-3 py-2.5">
                {/* 날짜는 칸을 떠날 때 넘긴다 — 해를 치는 도중의 0002-… 같은 값이 나가지 않게 */}
                <Input
                  key={r.dueDate}
                  type="date"
                  aria-label={`${r.seq}회차 마감일`}
                  defaultValue={r.dueDate}
                  disabled={busy}
                  onBlur={(e) => {
                    if (e.target.value && e.target.value !== r.dueDate) onChange(r.seq, { dueDate: e.target.value })
                  }}
                />
                <div className="flex flex-wrap gap-1.5" role="group" aria-label={`${r.seq}회차 담당`}>
                  {users.map((u) => {
                    const on = r.assigneeIds.includes(u.id)
                    return (
                      <Pill
                        key={u.id}
                        small
                        pressed={on}
                        disabled={busy}
                        data-round-person={u.name}
                        onClick={() => {
                          if (single) {
                            if (!on || r.assigneeIds.length > 1) onChange(r.seq, { assigneeIds: [u.id] })
                            setOpen(null)
                          } else if (!on) onChange(r.seq, { assigneeIds: [...r.assigneeIds, u.id] })
                          else if (r.assigneeIds.length > 1) onChange(r.seq, { assigneeIds: r.assigneeIds.filter((x) => x !== u.id) })
                        }}
                      >
                        {u.name}
                      </Pill>
                    )
                  })}
                </div>
              </div>
            )}
          </li>
        )
      })}
    </ol>
  )
}
