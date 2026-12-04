"use client"

// 옴니스 코어 수집 — 채팅 글 옆의 작은 점 · 누르면 여는 카드 · 말이 바뀐 줄 (2026-12-04 시안 → C3 에서 실제 데이터).
// 이 부품은 아무것도 저장하지 않는다 — 누른 결과는 onAnswer 로 넘기고, 저장은 components/collect/use-collect-marks.ts 가
// /api/collect/answer 로 한다. 점과 카드는 그 글 · 그 제안을 볼 수 있는 사람에게만 서버가 내려 준다(lib/objects/collect/marks.ts).

import { useState } from "react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

export interface CollectField {
  key: string
  label: string
  value: string
}

/** 글 하나에 대해 옴니스가 이해한 것. 볼 것 없는 글은 아예 넘기지 않는다(점 없음) */
export interface CollectView {
  /** reading: 읽는 중(흐린 점) · applied: 회사 기록이나 제안에 반영됨(진한 점) */
  status: "reading" | "applied"
  /** 행사 · 거래처 · 연혁 … */
  kind?: string
  title?: string
  fields?: CollectField[]
  /** 이 글 때문에 앞 내용이 바뀌었을 때만 — 메시지 아래 한 줄 */
  change?: { from: string; to: string }
}

export type CollectAnswer =
  | { kind: "confirm" }
  | { kind: "fix"; fields: CollectField[] }
  | { kind: "reject" }
  | { kind: "undo" }

/** 시간 옆의 점. 읽는 중에는 누를 수 없다 */
export function CollectDot({
  view,
  onAnswer,
  defaultOpen = false,
  defaultEditing = false,
}: {
  view: CollectView
  onAnswer?: (answer: CollectAnswer) => void
  /** 시안 캡처용 — 처음부터 카드를 연다 */
  defaultOpen?: boolean
  defaultEditing?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  const [editing, setEditing] = useState(defaultEditing)
  const [draft, setDraft] = useState<CollectField[]>(view.fields ?? [])

  if (view.status === "reading") {
    return (
      <span
        data-collect-dot="reading"
        aria-label="옴니스가 읽는 중"
        className="inline-block size-[5px] shrink-0 rounded-full bg-muted-foreground/30 motion-safe:animate-pulse"
      />
    )
  }

  const close = () => {
    setOpen(false)
    setEditing(false)
    setDraft(view.fields ?? [])
  }

  return (
    <Popover open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
      <PopoverTrigger
        data-collect-dot="applied"
        aria-label={`옴니스가 이해한 내용${view.title ? `: ${view.title}` : ""}`}
        className="-m-2 inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full p-2 outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        <span className="block size-[5px] rounded-full bg-primary/80" />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="center"
        sideOffset={8}
        className="glass w-[min(20rem,calc(var(--app-vw,100vw)-2rem))] gap-3 rounded-2xl p-3.5 shadow-none ring-0 [background:color-mix(in_oklab,var(--background)_96%,transparent)]!"
      >
        <div className="flex items-center gap-2">
          {view.kind && (
            <span className="glass-pill shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium text-muted-foreground">{view.kind}</span>
          )}
          <span className="min-w-0 truncate text-[14px] font-semibold">{view.title}</span>
        </div>

        {editing ? (
          <div className="flex flex-col gap-1.5">
            {draft.map((f, i) => (
              <label key={f.key} className="grid grid-cols-[2.75rem_1fr] items-center gap-2 text-[13px]">
                <span className="text-muted-foreground">{f.label}</span>
                <input
                  value={f.value}
                  autoFocus={i === 0}
                  onChange={(e) => setDraft(draft.map((d) => (d.key === f.key ? { ...d, value: e.target.value } : d)))}
                  className="min-w-0 rounded-md bg-background/70 px-2 py-1 text-[16px] outline-none ring-1 ring-foreground/15 focus:ring-primary/50 md:text-[13px]"
                />
              </label>
            ))}
          </div>
        ) : (
          <dl className="grid grid-cols-[2.75rem_1fr] gap-x-2 gap-y-1 text-[13px]">
            {(view.fields ?? []).map((f) => (
              <div key={f.key} className="contents">
                <dt className="text-muted-foreground">{f.label}</dt>
                <dd className="min-w-0 break-keep">{f.value}</dd>
              </div>
            ))}
          </dl>
        )}

        <div className="flex gap-1.5">
          {editing ? (
            <>
              <CardButton
                primary
                onClick={() => {
                  onAnswer?.({ kind: "fix", fields: draft })
                  setOpen(false)
                  setEditing(false)
                }}
              >
                저장
              </CardButton>
              <CardButton onClick={() => (setEditing(false), setDraft(view.fields ?? []))}>취소</CardButton>
            </>
          ) : (
            <>
              <CardButton
                primary
                onClick={() => {
                  onAnswer?.({ kind: "confirm" })
                  setOpen(false)
                }}
              >
                맞아요
              </CardButton>
              <CardButton onClick={() => setEditing(true)}>고치기</CardButton>
              <CardButton
                onClick={() => {
                  onAnswer?.({ kind: "reject" })
                  setOpen(false)
                }}
              >
                아니에요
              </CardButton>
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

function CardButton({ primary = false, onClick, children }: { primary?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`min-h-9 flex-1 rounded-full px-3 text-[13px] font-medium transition-colors active:opacity-70 ${
        primary ? "bg-primary text-primary-foreground hover:bg-primary/90" : "glass-pill text-foreground hover:bg-foreground/10"
      }`}
    >
      {children}
    </button>
  )
}

/** 말이 바뀐 것을 알아챈 글 아래 한 줄. 되돌리면 사라진다 */
export function CollectChangeLine({ change, onUndo }: { change: { from: string; to: string }; onUndo?: () => void }) {
  return (
    <div
      data-collect-change
      className="flex items-center gap-1 px-0.5 text-[11.5px] text-muted-foreground motion-safe:animate-in motion-safe:fade-in-0 in-data-[messenger]:text-[12.5px]"
    >
      <span className="min-w-0 truncate">
        <span className="line-through decoration-muted-foreground/50">{change.from}</span>
        {" → "}
        <span className="text-foreground/80">{change.to}</span>
        {roParticle(change.to)} 고쳤어요
      </span>
      {onUndo && (
        <>
          <span aria-hidden>·</span>
          <button type="button" onClick={onUndo} className="-my-2 shrink-0 rounded px-1 py-2 font-medium underline-offset-2 hover:underline">
            되돌리기
          </button>
        </>
      )}
    </div>
  )
}

/** 「서울로 · 판교로 · 12일로 · 회의실으로」 — 받침이 있으면 「으로」, ㄹ 받침과 받침 없음은 「로」 */
function roParticle(word: string): string {
  const last = word.trim().at(-1) ?? ""
  const code = last.charCodeAt(0) - 0xac00
  if (code < 0 || code > 11171) return "로"
  const jong = code % 28
  return jong === 0 || jong === 8 ? "로" : "으로"
}
