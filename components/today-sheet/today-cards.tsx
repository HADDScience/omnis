"use client"

import { useState, type ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { BubbleChatIcon, Tick02Icon } from "@hugeicons/core-free-icons"
import { AuthorAvatar } from "@/components/chat/message-parts"
import { timeLabel } from "@/lib/chat-layout"
import { decideText, dueLabel, loosePieces, markSegments, offerReview, shortDay, shuffledCandidates, type ReviewDeckCard } from "@/lib/today-sheet/deck"
import type { ItemKind, TodayItem, TodayTask } from "@/lib/today-sheet/types"
import { cn } from "@/lib/utils"
import { useTodaySheet } from "./today-sheet-context"

const KIND: Record<ItemKind, string> = { decide: "정할 것", answer: "답할 것", wait: "답 기다리는 것", promise: "하기로 한 것" }
// 계약: 서버가 decide → answer → wait → promise 순서로 보낸다. 묶을 때도 같은 순서
const ORDER: ItemKind[] = ["decide", "answer", "wait", "promise"]
const CHIP: Record<NonNullable<TodayTask["chip"]>, string> = { new_reply: "어제 답 옴", due_soon: "마감 임박", overdue: "마감 지남", marked_done: "완료로 표시됨" }

const when = (iso: string) => {
  const d = new Date(iso)
  return `${d.getMonth() + 1}/${d.getDate()} ${timeLabel(d)}`
}

export const BTN =
  "inline-flex min-h-[40px] items-center justify-center rounded-full border bg-background px-3.5 text-[13.5px] transition-colors hover:border-[color-mix(in_srgb,var(--acc)_45%,var(--border))] disabled:opacity-45"
const PRI = "inline-flex min-h-[40px] items-center justify-center rounded-full bg-[var(--acc)] px-4 text-[13.5px] font-semibold text-white disabled:opacity-45"
const GHOST = "inline-flex min-h-[40px] items-center px-2 text-[13.5px] text-muted-foreground hover:text-foreground"

function Sent({ text }: { text: string }) {
  return (
    <div data-today-sent className="flex items-center gap-2 text-[13px]">
      <span className="grid size-[18px] shrink-0 place-items-center rounded-full bg-emerald-600 text-white">
        <HugeiconsIcon icon={Tick02Icon} size={12} strokeWidth={2.5} aria-hidden />
      </span>
      <span className="min-w-0 flex-1 truncate">{text}</span>
    </div>
  )
}

function WriteForm({ placeholder, submit, onSubmit }: { placeholder: string; submit: string; onSubmit: (v: string) => void }) {
  const [v, setV] = useState("")
  return (
    <form
      className="mt-2 flex gap-1.5"
      onSubmit={(e) => {
        e.preventDefault()
        if (v.trim()) onSubmit(v.trim())
      }}
    >
      <input
        autoFocus
        value={v}
        maxLength={4000}
        onChange={(e) => setV(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-[40px] min-w-0 flex-1 rounded-xl border bg-background px-3 text-[14.5px] outline-none focus:border-[var(--acc)]"
      />
      <button type="submit" className={PRI} disabled={!v.trim()}>
        {submit}
      </button>
    </form>
  )
}

function ItemRow({ task, it }: { task: TodayTask; it: TodayItem }) {
  const s = useTodaySheet()!
  const [writing, setWriting] = useState(false)
  const [sel, setSel] = useState<string[]>([])
  const sent = s.progress.answered[it.id]
  const dismiss = (
    <button type="button" className={GHOST} onClick={() => void s.answer(it.id, "해당 없음", "dismiss")}>
      해당 없음
    </button>
  )
  let act: ReactNode = null
  if (sent) act = <div className="mt-2.5"><Sent text={sent} /></div>
  else if (it.kind === "decide" && it.options?.length) {
    const max = it.multi ?? 1
    act = (
      <>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {it.options.map((o) => (
            <button
              key={o}
              type="button"
              aria-pressed={sel.includes(o)}
              onClick={() => setSel((x) => (x.includes(o) ? x.filter((y) => y !== o) : max === 1 ? [o] : [...x, o].slice(-max)))}
              className={cn(BTN, sel.includes(o) && "border-[var(--acc)] bg-[color-mix(in_srgb,var(--acc)_14%,transparent)] font-semibold text-[var(--acc)]")}
            >
              {o}
            </button>
          ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <button type="button" className={PRI} disabled={!sel.length} onClick={() => void s.answer(it.id, decideText(sel))}>
            보내기
          </button>
          <button type="button" className={GHOST} onClick={() => setWriting((w) => !w)}>
            직접 쓰기
          </button>
          {dismiss}
        </div>
      </>
    )
  } else {
    const quick: [string, () => void][] =
      it.kind === "wait"
        ? [
            ["다시 여쭙기", () => void s.answer(it.id, `${it.to ? `${it.to.name}님, ` : ""}이 건 확인 부탁드립니다`)],
            ["답 받았어요", () => void s.answer(it.id, "답 받음", "resolved")],
          ]
        : it.kind === "promise"
          ? [["했어요", () => void s.answer(it.id, "했음", "resolved")]]
          : []
    act = (
      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {quick.map(([label, fn]) => (
          <button key={label} type="button" className={BTN} onClick={fn}>
            {label}
          </button>
        ))}
        <button type="button" className={it.kind === "answer" ? BTN : GHOST} onClick={() => setWriting((w) => !w)}>
          {it.kind === "answer" ? "답하기" : "직접 쓰기"}
        </button>
        {dismiss}
      </div>
    )
  }
  return (
    <div data-today-item={it.kind} className="mb-2 rounded-2xl bg-muted p-3 dark:bg-white/[0.06]">
      <div className="flex gap-2">
        <AuthorAvatar name={it.author.name} size={28} />
        <div className="min-w-0 flex-1">
          <div className="mb-0.5 text-[12px] text-muted-foreground">
            <b className="font-semibold text-foreground">{it.author.name}</b>
            {it.to ? ` → ${it.to.name}` : ""} · {when(it.at)}
          </div>
          <p className="line-clamp-5 text-[14.5px] leading-normal whitespace-pre-wrap break-words">{it.text}</p>
          {it.label && <p className="mt-1.5 text-[13px] font-semibold">{it.label}</p>}
          {it.note && <p className="mt-1 line-clamp-2 text-[12.5px] text-muted-foreground">↳ {it.note}</p>}
        </div>
      </div>
      {act}
      {writing && !sent && <WriteForm placeholder={`${task.title}에 남길 글`} submit="보내기" onSubmit={(v) => void s.answer(it.id, v).then(() => setWriting(false))} />}
    </div>
  )
}

export function TaskCardBody({ task }: { task: TodayTask }) {
  const groups = ORDER.map((k) => [k, task.items.filter((i) => i.kind === k)] as const).filter(([, v]) => v.length)
  const dueSoon = task.chip === "due_soon" || task.chip === "overdue"
  return (
    <div data-today-card="task">
      <div className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[12px] text-muted-foreground">
        {task.chip && (
          <span className={cn("rounded-full px-2 py-0.5 font-semibold text-foreground", dueSoon ? "bg-amber-400/25" : "bg-[color-mix(in_srgb,var(--acc)_16%,transparent)]")}>
            {CHIP[task.chip]}
          </span>
        )}
        {task.due && <span className="rounded-full bg-foreground/[0.06] px-2 py-0.5 font-semibold text-foreground">{dueLabel(task.due)}</span>}
        {task.assignees.length > 0 && <span>{task.assignees.join(" · ")}</span>}
        {task.lastAt && <span>· {shortDay(task.lastAt)}</span>}
      </div>
      <h3 className="mb-1 text-[20px] leading-tight font-extrabold tracking-tight">{task.title}</h3>
      {groups.map(([k, v]) => (
        <section key={k}>
          <h4 className="mx-0.5 mt-3.5 mb-1.5 text-[12.5px] font-bold text-muted-foreground">
            {KIND[k]} {v.length}
          </h4>
          {v.map((it) => (
            <ItemRow key={it.id} task={task} it={it} />
          ))}
        </section>
      ))}
    </div>
  )
}

export function ReviewCardBody({ card }: { card: ReviewDeckCard }) {
  const s = useTodaySheet()!
  const picked = s.progress.picked[card.id]
  const n = card.messages.length
  // 사실 한 줄은 묶음 전체에 붙는다 — 가른 장(글 하나)에는 붙이지 않는다
  const fact = !card.pieceKeys && card.card.fact?.text.trim() ? card.card.fact : null
  return (
    <div data-today-card="review">
      <div className="mb-1.5 flex items-center gap-1.5 text-[12px] text-muted-foreground">
        <span className="rounded-full bg-[color-mix(in_srgb,var(--acc)_18%,transparent)] px-2 py-0.5 font-semibold text-foreground">대화 확인</span>
        <span>{card.card.roomName}</span>
      </div>
      <button type="button" data-today-quote onClick={() => s.setPeek(card.id)} className="flex w-full flex-col gap-1.5 text-left" aria-label="이 글이 있는 대화 보기">
        {card.messages.map((m) => (
          <div key={m.messageId} className="w-full rounded-2xl border-l-[3px] border-[var(--acc)] bg-muted p-3 dark:bg-white/[0.06]">
            <div className="mb-1.5 flex items-center gap-1.5 text-[12px] text-muted-foreground">
              <AuthorAvatar name={m.author.name} size={22} />
              <b className="font-semibold text-foreground">{m.author.name}</b>
              {when(m.at)}
            </div>
            <p className="line-clamp-6 text-[15px] leading-relaxed whitespace-pre-wrap break-words">
              {markSegments(m.full, m.pieces).map((seg, i) =>
                seg.mark ? (
                  <mark key={i} className="rounded bg-[color-mix(in_srgb,var(--acc)_26%,transparent)] px-0.5 text-inherit">
                    {seg.text}
                  </mark>
                ) : (
                  <span key={i}>{seg.text}</span>
                ),
              )}
            </p>
            {loosePieces(m).map((pc) => (
              <p key={pc.key} className="mt-1.5 text-[13px]">
                <mark className="rounded bg-[color-mix(in_srgb,var(--acc)_26%,transparent)] px-1 text-inherit">{pc.text}</mark>
              </p>
            ))}
          </div>
        ))}
      </button>
      {fact && (
        <p data-today-fact className="mx-0.5 mt-2 flex gap-1.5 text-[12.5px] leading-snug text-muted-foreground">
          <span aria-hidden>↑</span>
          <span className="line-clamp-2">
            {when(fact.at)} <b className="font-semibold text-foreground">{fact.author.name}</b> “{fact.text.replace(/\s+/g, " ")}”
          </span>
        </p>
      )}
      <button
        type="button"
        data-today-peek
        onClick={() => s.setPeek(card.id)}
        className="mt-2.5 inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-[color-mix(in_srgb,var(--acc)_13%,transparent)] px-3 text-[13px] font-bold text-[var(--acc)]"
      >
        <HugeiconsIcon icon={BubbleChatIcon} size={15} aria-hidden />
        대화 보기
      </button>
      <h4 className="mx-0.5 mt-4 mb-2 text-[15px] font-extrabold">{n > 1 ? `이 ${n}개 글은 어느 일 얘기인가요?` : "어느 일 얘기인가요?"}</h4>
      {picked ? (
        <Sent text={picked} />
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            {shuffledCandidates(card.card.id, card.card.candidates).map((c) => (
              <button
                key={c.taskId}
                type="button"
                data-today-cand
                onClick={() => void s.pick(card, { taskId: c.taskId }, c.title)}
                className="flex min-h-[44px] flex-col items-start gap-0.5 rounded-[14px] border bg-background px-3 py-2.5 text-left transition-colors hover:border-[color-mix(in_srgb,var(--acc)_45%,var(--border))]"
              >
                <span className="text-[14.5px] font-semibold">{c.title}</span>
                <span className="text-[12px] text-muted-foreground">
                  {[c.done ? "끝남" : null, c.assignees.length ? c.assignees.join(" · ") : "담당 없음", c.lastAt ? shortDay(c.lastAt) : null].filter(Boolean).join(" · ")}
                </span>
              </button>
            ))}
          </div>
          <ReviewAlts card={card} />
        </>
      )}
    </div>
  )
}

/** 후보 밖의 답 — 카드와 대화 보기 아래 독이 같이 쓴다 */
export function ReviewAlts({ card, compact }: { card: ReviewDeckCard; compact?: boolean }) {
  const s = useTodaySheet()!
  const [writing, setWriting] = useState(false)
  const canSplit = card.messages.length > 1 && !card.pieceKeys
  return (
    <>
      <div className={cn("mt-2 flex gap-1.5", compact ? "overflow-x-auto [scrollbar-width:none]" : "flex-wrap")}>
        <button type="button" className={cn(BTN, "shrink-0")} onClick={() => setWriting((w) => !w)}>
          새 일이에요
        </button>
        <button type="button" className={cn(BTN, "shrink-0")} onClick={() => void s.pick(card, "none", "업무 아님")}>
          업무 아님
        </button>
        <button type="button" className={cn(BTN, "shrink-0")} onClick={() => void s.pick(card, "unsure", "잘 모르겠어요")}>
          잘 모르겠어요
        </button>
        {canSplit && (
          <button type="button" data-today-split className={cn(GHOST, "shrink-0")} onClick={() => s.split(card.card.id)}>
            글마다 달라요
          </button>
        )}
      </div>
      {writing && <WriteForm placeholder="일 이름" submit="확인" onSubmit={(v) => void s.pick(card, { newTask: v }, `새 일 · ${v}`)} />}
    </>
  )
}

export function FinBody() {
  const s = useTodaySheet()!
  const sheet = s.sheet!
  const later = s.cards.filter((c) => s.progress.later[c.id]).length
  const brief = s.deck === "brief"
  const handled = brief
    ? sheet.brief.flatMap((t) => t.items).filter((i) => s.progress.answered[i.id]).length
    : s.cards.filter((c) => c.type === "review" && s.progress.picked[c.id]).length
  const cont = brief ? offerReview(sheet, s.progress, s.done) : 0
  return (
    <div data-today-fin className="flex h-full flex-col items-center justify-center gap-3.5 p-6 text-center">
      <div className="grid size-16 place-items-center rounded-full bg-emerald-600/15 text-emerald-600">
        <HugeiconsIcon icon={Tick02Icon} size={30} strokeWidth={2.2} aria-hidden />
      </div>
      <p className="text-[22px] font-extrabold tracking-tight">{brief ? "오늘 할 일은 여기까지예요" : "대화 확인은 여기까지예요"}</p>
      <div className="flex gap-2.5">
        {[
          [handled, brief ? "답하고 정함" : "대화 확인"],
          [later, "나중에"],
        ].map(([v, l]) => (
          <div key={l} className="min-w-[84px] rounded-2xl bg-muted p-3 dark:bg-white/[0.06]">
            <b className="block text-[22px]">{v}</b>
            <span className="text-[12px] text-muted-foreground">{l}</span>
          </div>
        ))}
      </div>
      {cont ? (
        <>
          <button
            type="button"
            data-today-continue
            onClick={() => s.openDeck("review")}
            className="inline-flex h-12 items-center gap-2 rounded-full bg-[oklch(0.6_0.17_300)] px-5 text-[15px] font-bold text-white"
          >
            대화 확인 이어서 하기
            <span className="grid h-[22px] min-w-[22px] place-items-center rounded-full bg-white/25 px-1.5 text-[12.5px]">{cont}</span>
          </button>
          <button type="button" className={GHOST} onClick={s.close}>
            다음에
          </button>
        </>
      ) : (
        <button type="button" data-today-close onClick={s.close} className={cn(PRI, "h-11 px-6")}>
          닫기
        </button>
      )}
    </div>
  )
}
