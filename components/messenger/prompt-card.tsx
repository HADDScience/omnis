"use client"

// 옴니스가 먼저 묻는 카드 — 옴니스 방의 시스템 글 아래에 붙는다(lib/proactive).
// 모양은 채팅 속 수집 카드(점을 누르면 뜨는 카드)와 같다: 유리 판 · 질문 한 문장 · 인용 한 줄 · 알약 버튼(첫째가 primary).
// 답하면 한 줄로 접히고 상태 알약만 남는다. 안내 문구를 쓰지 않는다.
// 계획: mydocs/plans/2026-12-04-omnis-proactive-pr3.md
import { useRef, useState } from "react"
import { toast } from "sonner"
import { apiUrl } from "@/lib/base-path"
import { cn } from "@/lib/utils"
import { PROMPT_ANSWER_LABEL, type PromptAnswer, type PromptView } from "@/lib/schemas/omnis-prompt"
import { ClassifyStack } from "./classify-card"

/** 묶음에서 펴 보이는 카드 수 — 나머지는 「N건 더」 로 접는다(lib/proactive/rules.ts DEFAULT_LIMITS.batchOpen) */
const OPEN_CARDS = 3

const STATE: Partial<Record<PromptView["status"], { label: string; tone: string }>> = {
  answered: { label: "답함", tone: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" },
  snoozed: { label: "나중에", tone: "bg-muted text-muted-foreground" },
  expired: { label: "지나감", tone: "bg-muted text-muted-foreground" },
  dropped: { label: "거둠", tone: "bg-muted text-muted-foreground" },
  superseded: { label: "바뀜", tone: "bg-muted text-muted-foreground" },
}

/** 한 글에 매단 카드 묶음 */
export function PromptStack({ prompts: all, onChange }: { prompts: PromptView[]; onChange: (p: PromptView) => void }) {
  const [more, setMore] = useState(false)
  const refs = useRef<(HTMLElement | null)[]>([])
  if (all.length === 0) return null
  // 분류 확인은 한 장씩 차례로(./classify-card.tsx), 나머지 종류는 펴서 보인다
  const classify = all.filter((p) => p.kind === "classify_check")
  const prompts = all.filter((p) => p.kind !== "classify_check")
  const shown = more ? prompts : prompts.slice(0, OPEN_CARDS)
  const hidden = prompts.length - shown.length
  return (
    <div data-prompt-stack className="mt-2 ml-[38px] flex flex-col gap-2 in-data-[messenger]:mt-3 in-data-[messenger]:ml-[50px] in-data-[messenger]:gap-2.5 max-md:in-data-[messenger]:ml-0">
      {classify.length > 0 && <ClassifyStack prompts={classify} onChange={onChange} />}
      {shown.map((p, i) => (
        <PromptCard
          key={p.id}
          ref={(el) => {
            refs.current[i] = el
          }}
          prompt={p}
          onChange={(next) => {
            onChange(next)
            // 답한 뒤 초점은 다음 카드로
            refs.current[i + 1]?.querySelector<HTMLButtonElement>("button")?.focus()
          }}
        />
      ))}
      {hidden > 0 && (
        <button
          type="button"
          data-prompt-more
          onClick={() => setMore(true)}
          className="glass-pill min-h-11 self-start rounded-full px-4 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground in-data-[messenger]:text-[14.5px]"
        >
          {hidden}건 더
        </button>
      )}
    </div>
  )
}

export function PromptCard({
  prompt,
  onChange,
  ref,
}: {
  prompt: PromptView
  onChange: (p: PromptView) => void
  ref?: React.Ref<HTMLElement>
}) {
  const [busy, setBusy] = useState<PromptAnswer | null>(null)
  const open = prompt.status === "sent"

  async function answer(key: PromptAnswer) {
    if (busy) return
    setBusy(key)
    try {
      const res = await fetch(apiUrl(`/api/omnis/prompts/${prompt.id}/answer`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answer: key }),
      })
      const data = (await res.json().catch(() => null)) as { prompt?: PromptView; note?: string; error?: string } | null
      if (!res.ok || !data?.prompt) throw new Error(data?.error ?? "답을 남기지 못했어요")
      onChange(data.prompt)
      if (data.note) toast(data.note)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "답을 남기지 못했어요")
    } finally {
      setBusy(null)
    }
  }

  if (!open) {
    const s = STATE[prompt.status]
    const label = prompt.answer ? (prompt.options.find((o) => o.key === prompt.answer)?.label ?? PROMPT_ANSWER_LABEL[prompt.answer] ?? prompt.answer) : null
    return (
      <section
        ref={ref}
        aria-label={`옴니스가 물은 것: ${prompt.question}`}
        data-prompt-card={prompt.status}
        className="flex min-h-11 items-center gap-2 rounded-full px-1 text-[12.5px] text-muted-foreground in-data-[messenger]:text-[14px]"
      >
        <span className="min-w-0 truncate">
          {prompt.question}
          {label && <span className="text-foreground/80"> → {label}</span>}
        </span>
        {s && <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium in-data-[messenger]:text-[12.5px]", s.tone)}>{s.label}</span>}
      </section>
    )
  }

  return (
    <section
      ref={ref}
      aria-label={`옴니스가 묻는 것: ${prompt.question}`}
      data-prompt-card="sent"
      className="glass flex max-w-[34rem] flex-col gap-2.5 rounded-2xl p-3.5 [background:color-mix(in_oklab,var(--background)_96%,transparent)]! in-data-[messenger]:gap-3 in-data-[messenger]:p-4"
    >
      <p className="text-[14px] font-semibold break-keep in-data-[messenger]:text-[16px]">{prompt.question}</p>
      {prompt.quote && (
        <p className="flex min-w-0 gap-1.5 border-l-2 border-primary/40 pl-2 text-[12.5px] text-muted-foreground in-data-[messenger]:text-[14px]">
          {(prompt.quote.author || prompt.quote.at) && (
            <span className="shrink-0">
              {[prompt.quote.author, prompt.quote.at ? quoteDate(prompt.quote.at) : null].filter(Boolean).join(" · ")}
            </span>
          )}
          <span className="min-w-0 truncate text-foreground/80">{prompt.quote.text}</span>
        </p>
      )}
      <div className="flex flex-wrap gap-1.5">
        {prompt.options.map((o, i) => (
          <button
            key={o.key}
            type="button"
            disabled={!!busy}
            aria-busy={busy === o.key}
            data-prompt-answer={o.key}
            onClick={() => void answer(o.key)}
            className={cn(
              "min-h-11 min-w-[5.5rem] flex-1 rounded-full px-4 text-[13px] font-medium transition-colors active:opacity-70 disabled:opacity-60 in-data-[messenger]:text-[14.5px] sm:flex-none",
              i === 0 ? "bg-primary text-primary-foreground hover:bg-primary/90" : "glass-pill text-foreground hover:bg-foreground/10",
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </section>
  )
}

/** 「11/13」 — 한국 날짜 */
function quoteDate(iso: string): string {
  const d = new Date(iso)
  const f = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric" }).formatToParts(d)
  const m = f.find((p) => p.type === "month")?.value
  const day = f.find((p) => p.type === "day")?.value
  return m && day ? `${m}/${day}` : ""
}
