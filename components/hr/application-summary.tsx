"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { HugeiconsIcon } from "@hugeicons/react"
import { AiMagicIcon } from "@hugeicons/core-free-icons"

import { apiUrl } from "@/lib/base-path"

export interface SummaryView {
  summary: string
  keywords: string[]
  trackLabel: string | null
  trackReason: string
  questions: string[]
  /** 만든 때(서울) · 읽은 문서 — 화면 아래 한 줄 */
  meta: string
}

/**
 * 지원자 AI 요약 — 지원서 화면의 한 칸. 접수 때 저절로 만들어지고, 없거나 다시 만들 때는 버튼으로 부른다(app/api/hr/applications/[id]/summary).
 * 요약은 지원서에 적힌 것만 옮긴다(lib/hr/summary.ts) — 연락처 · 이메일은 싣지 않는다.
 */
export function ApplicationSummary({ applicationId, view }: { applicationId: string; view: SummaryView | null }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)

  async function make() {
    setBusy(true)
    try {
      const res = await fetch(apiUrl(`/api/hr/applications/${applicationId}/summary`), { method: "POST" })
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `만들지 못했습니다 (${res.status})`)
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "만들지 못했습니다")
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="glass rounded-2xl p-4" aria-labelledby="hr-app-summary" data-hr-summary={view ? "ready" : "empty"}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id="hr-app-summary" className="text-[13px] font-semibold text-muted-foreground">AI 요약</h2>
        <button
          type="button"
          onClick={make}
          disabled={busy}
          aria-busy={busy}
          data-hr-summary-make
          className="glass-pill touch-target inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium transition-colors hover:bg-foreground/[0.06] disabled:opacity-60"
        >
          <HugeiconsIcon icon={AiMagicIcon} size={14} strokeWidth={2} aria-hidden />
          {busy ? "만드는 중…" : view ? "다시 만들기" : "만들기"}
        </button>
      </div>
      {view && (
        <div className="flex flex-col gap-3 text-sm">
          <p className="leading-relaxed break-keep" data-hr-summary-line>{view.summary}</p>
          {view.keywords.length > 0 && (
            <ul className="flex flex-wrap gap-1.5" aria-label="키워드">
              {view.keywords.map((k) => (
                <li key={k} className="glass-pill rounded-full px-2.5 py-0.5 text-[12px] font-medium">{k}</li>
              ))}
            </ul>
          )}
          <dl className="grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-2">
            <dt className="text-muted-foreground">추천 프로젝트</dt>
            <dd className="min-w-0 break-keep" data-hr-summary-track>{view.trackLabel ?? <span className="text-muted-foreground">-</span>}</dd>
            {view.trackReason && (
              <>
                <dt className="text-muted-foreground">추천 이유</dt>
                <dd className="min-w-0 break-keep">{view.trackReason}</dd>
              </>
            )}
            {view.questions.length > 0 && (
              <>
                <dt className="text-muted-foreground">물어볼 것</dt>
                <dd className="min-w-0">
                  <ul className="flex list-disc flex-col gap-1 pl-4 break-keep">
                    {view.questions.map((q) => <li key={q}>{q}</li>)}
                  </ul>
                </dd>
              </>
            )}
          </dl>
          <p className="text-[12px] text-muted-foreground break-keep">{view.meta}</p>
        </div>
      )}
    </section>
  )
}
