"use client"

// 분류 확인 카드 — 「어느 일 얘기인가요?」(옴니스 DM, 시안 ask-card-mock-261216 A안).
// 한 묶음에서 답한 것은 한 줄로 접고, 아직 안 한 것 중 첫 장만 편다(나머지는 차례 「2/4」 로만 보인다).
// 후보는 섞인 차례 그대로(서버가 섞어 둔다), AI 판단 · 순위는 보이지 않는다. 한 번 누르면 끝이다. 안내 문구를 쓰지 않는다.
// 서버: lib/proactive/ask.ts · 답은 POST /api/omnis/prompts/[id]/answer(사람 정답만 남고 업무 연결은 바뀌지 않는다)
import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { useIsMobile } from "@/hooks/use-mobile"
import { apiUrl } from "@/lib/base-path"
import { cn } from "@/lib/utils"
import { CLASSIFY_WHY_LABEL, type PromptAnswer, type PromptView } from "@/lib/schemas/omnis-prompt"

const OPEN_STATUSES: PromptView["status"][] = ["sent"]

/** 한 글에 매단 분류 확인 묶음 */
export function ClassifyStack({ prompts, onChange }: { prompts: PromptView[]; onChange: (p: PromptView) => void }) {
  const current = prompts.findIndex((p) => OPEN_STATUSES.includes(p.status))
  return (
    <div data-classify-stack className="flex flex-col gap-2">
      {prompts.map((p, i) =>
        OPEN_STATUSES.includes(p.status) ? (
          i === current ? <ClassifyCard key={p.id} prompt={p} index={i + 1} total={prompts.length} onChange={onChange} /> : null
        ) : (
          <DoneLine key={p.id} prompt={p} />
        ),
      )}
    </div>
  )
}

/** 답한 · 미룬 · 지나간 카드 — 한 줄 */
function DoneLine({ prompt }: { prompt: PromptView }) {
  const label = prompt.answer ? (prompt.options.find((o) => o.key === prompt.answer)?.label ?? null) : null
  const later = prompt.status === "snoozed"
  const gone = prompt.status === "expired" || prompt.status === "dropped" || prompt.status === "superseded"
  return (
    <div
      data-classify-done={prompt.status}
      className="flex min-h-11 max-w-[34rem] items-center gap-2 rounded-2xl bg-foreground/[0.05] px-3 text-[13px] in-data-[messenger]:text-[14px]"
    >
      <span
        aria-hidden
        className={cn(
          "grid size-[18px] shrink-0 place-items-center rounded-full text-[11px] text-white",
          later || gone ? "bg-muted-foreground/60" : "bg-primary",
        )}
      >
        {later ? "…" : gone ? "–" : "✓"}
      </span>
      <span className="min-w-0 flex-1 truncate">
        “{oneLine(prompt.quote?.text ?? "")}”
        {label && !later && <b className="font-semibold"> → {label}</b>}
        {later && <span className="text-muted-foreground"> → 나중에</span>}
        {gone && <span className="text-muted-foreground"> → 지나감</span>}
      </span>
    </div>
  )
}

export function ClassifyCard({ prompt, index, total, onChange }: { prompt: PromptView; index: number; total: number; onChange: (p: PromptView) => void }) {
  const [busy, setBusy] = useState<PromptAnswer | null>(null)
  const [ctxOpen, setCtxOpen] = useState(false)
  const piece = prompt.piece
  const quote = prompt.quote

  async function answer(key: PromptAnswer) {
    if (busy) return
    setBusy(key)
    try {
      const res = await fetch(apiUrl(`/api/omnis/prompts/${prompt.id}/answer`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answer: key }),
      })
      const data = (await res.json().catch(() => null)) as { prompt?: PromptView; error?: string } | null
      if (!res.ok || !data?.prompt) throw new Error(data?.error ?? "답을 남기지 못했어요")
      onChange(data.prompt)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "답을 남기지 못했어요")
    } finally {
      setBusy(null)
    }
  }

  const pill = "min-h-11 rounded-full px-4 text-[13.5px] font-medium transition-colors active:opacity-70 disabled:opacity-60 in-data-[messenger]:text-[14.5px]"
  return (
    <section
      aria-label={`옴니스가 묻는 것: ${prompt.question}`}
      data-classify-card={prompt.id}
      className="flex w-full max-w-[34rem] min-w-0 flex-col gap-3 rounded-[22px] border border-border/70 bg-background p-4 shadow-sm"
    >
      <header className="flex items-center gap-2 text-[13px] text-muted-foreground in-data-[messenger]:text-[14px]">
        {quote?.author && <b className="font-semibold text-foreground">{quote.author}</b>}
        {quote?.at && <span>{whenLong(quote.at)}</span>}
        {total > 1 && (
          <span data-classify-count className="ml-auto tabular-nums">
            {index}/{total}
          </span>
        )}
      </header>

      {quote && (
        <div className="min-w-0 rounded-2xl border-l-[3px] border-primary bg-foreground/[0.04] px-3.5 py-3">
          <p className="text-[15px] leading-relaxed break-keep whitespace-pre-wrap [overflow-wrap:anywhere] in-data-[messenger]:text-[16px]">{quote.text}</p>
          {piece && (
            <button
              type="button"
              data-classify-context
              onClick={() => setCtxOpen(true)}
              className="mt-2 flex min-h-9 flex-wrap items-center gap-2 text-left text-[12.5px] text-muted-foreground hover:text-foreground in-data-[messenger]:text-[13.5px]"
            >
              <span className="rounded-full bg-primary/12 px-2 py-0.5 font-medium text-primary">{CLASSIFY_WHY_LABEL[piece.why]}</span>
              <span>{piece.roomName} 앞뒤 대화 ›</span>
            </button>
          )}
        </div>
      )}

      <p className="text-[15px] font-semibold in-data-[messenger]:text-[16px]">{prompt.question}</p>

      <div className="flex flex-col gap-1.5">
        {prompt.candidates.map((c) => (
          <button
            key={c.key}
            type="button"
            disabled={!!busy}
            aria-busy={busy === c.key}
            data-classify-answer={c.key}
            onClick={() => void answer(c.key)}
            className="flex min-h-11 flex-col items-start gap-0.5 rounded-2xl border border-border bg-background px-3.5 py-2.5 text-left transition-colors hover:border-primary/50 active:scale-[.99] disabled:opacity-60"
          >
            <span className="text-[14.5px] font-semibold break-keep [overflow-wrap:anywhere] in-data-[messenger]:text-[15.5px]">{c.name}</span>
            <span className="text-[12px] text-muted-foreground in-data-[messenger]:text-[13px]">
              {[c.who.length ? c.who.join(" · ") : "담당 없음", c.lastAt ? whenShort(c.lastAt) : null, c.done ? "끝남" : null].filter(Boolean).join(" · ")}
            </span>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {(["new_task", "not_work", "unknown"] as const).map((k) => {
          const o = prompt.options.find((x) => x.key === k)
          if (!o) return null
          return (
            <button key={k} type="button" disabled={!!busy} aria-busy={busy === k} data-classify-answer={k} onClick={() => void answer(k)} className={cn(pill, "bg-foreground/[0.06] hover:bg-foreground/10")}>
              {o.label}
            </button>
          )
        })}
        {prompt.options.some((o) => o.key === "later") && (
          <button type="button" disabled={!!busy} data-classify-answer="later" onClick={() => void answer("later")} className={cn(pill, "ml-auto px-3 text-muted-foreground hover:text-foreground")}>
            나중에
          </button>
        )}
      </div>

      {piece && <ContextSheet open={ctxOpen} onOpenChange={setCtxOpen} promptId={prompt.id} room={piece.roomName} at={quote?.at ?? null} />}
    </section>
  )
}

interface Line {
  id: string
  author: string
  at: string
  text: string
  files: string[]
  focus: boolean
}

/** 앞뒤 대화 — PC 는 오른쪽, 폰은 아래에서 올라오는 시트. 물은 글에 테두리 */
function ContextSheet({ open, onOpenChange, promptId, room, at }: { open: boolean; onOpenChange: (v: boolean) => void; promptId: string; room: string; at: string | null }) {
  const mobile = useIsMobile()
  const [lines, setLines] = useState<Line[] | null>(null)
  const [error, setError] = useState(false)
  const focusRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open || lines) return
    let alive = true
    fetch(apiUrl(`/api/omnis/prompts/${promptId}/context`))
      .then(async (r) => (r.ok ? ((await r.json()) as { lines: Line[] }) : Promise.reject(new Error(String(r.status)))))
      .then((d) => alive && setLines(d.lines))
      .catch(() => alive && setError(true))
    return () => {
      alive = false
    }
  }, [open, lines, promptId])

  useEffect(() => {
    if (open && lines) requestAnimationFrame(() => focusRef.current?.scrollIntoView({ block: "center" }))
  }, [open, lines])

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side={mobile ? "bottom" : "right"} data-classify-sheet className={cn("gap-0 p-0", mobile ? "max-h-[85dvh] rounded-t-3xl" : "sm:max-w-md")}>
        <div className="flex items-baseline gap-2 border-b border-border/60 px-5 py-4 pr-14">
          <SheetTitle className="text-[16px] font-semibold">{room}</SheetTitle>
          {at && <span className="text-[13px] text-muted-foreground">{whenDay(at)}</span>}
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-3">
          {error && <p className="py-6 text-center text-[13px] text-muted-foreground">대화를 불러오지 못했어요</p>}
          {!lines && !error && <p className="py-6 text-center text-[13px] text-muted-foreground">…</p>}
          <div className="flex flex-col gap-3">
            {lines?.map((l) => (
              <div key={l.id} ref={l.focus ? focusRef : undefined} data-context-line={l.focus ? "focus" : "line"} className="flex flex-col gap-1">
                <span className="text-[12.5px] text-muted-foreground">
                  {l.author} · {whenTime(l.at)}
                </span>
                <div className={cn("w-fit max-w-full rounded-2xl bg-foreground/[0.05] px-3.5 py-2.5 text-[14px] break-keep whitespace-pre-wrap [overflow-wrap:anywhere]", l.focus && "ring-2 ring-primary")}>
                  {l.text || (l.files.length ? `📎 ${l.files.join(", ")}` : "…")}
                  {l.text && l.files.length > 0 && <span className="mt-1 block text-[12.5px] text-muted-foreground">📎 {l.files.join(", ")}</span>}
                </div>
              </div>
            ))}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}

const KST = "Asia/Seoul"
const fmt = (iso: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("ko-KR", { timeZone: KST, ...o }).format(new Date(iso))
const dayKey = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: KST }).format(d)
const oneLine = (s: string) => {
  const f = s.replace(/\s+/g, " ").trim()
  return f.length > 40 ? `${f.slice(0, 40)}…` : f
}
/** 「12월 15일 오전 10:32」 */
const whenLong = (iso: string) => `${fmt(iso, { month: "long", day: "numeric" })} ${whenTime(iso)}`
const whenTime = (iso: string) => fmt(iso, { hour: "numeric", minute: "2-digit" })
const whenDay = (iso: string) => fmt(iso, { month: "long", day: "numeric" })
/** 후보의 마지막 글 — 오늘 · 어제 · 「12월 14일」 */
function whenShort(iso: string): string {
  const today = dayKey(new Date())
  const yesterday = dayKey(new Date(Date.now() - 86_400_000))
  const k = dayKey(new Date(iso))
  return k === today ? "오늘" : k === yesterday ? "어제" : whenDay(iso)
}
