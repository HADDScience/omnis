"use client"

import { useState } from "react"
import type { BigRunRow } from "@/lib/ai-budget"

/**
 * 큰 실행 기록(lib/ai-budget.ts recordBigRun) — 실행 하나의 비용이 기준을 넘은 때의 상황.
 * 줄을 누르면 질문 · 도구 · 토큰을 펼친다. 관리자 AI 예산 화면만 쓴다.
 */
const KIND = { agent: "앱 AI", ask: "질문", classify: "분류", workbench: "작업용 컴퓨터" } as const
const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`
const sec = (ms: number) => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}분 ${Math.round((ms % 60_000) / 1000)}초` : `${(ms / 1000).toFixed(1)}초`)
const kst = (iso: string) => new Date(iso).toLocaleString("sv-SE", { timeZone: "Asia/Seoul" }).slice(0, 16)
const num = (n: number) => n.toLocaleString("ko-KR")

export function BigRunList({ rows }: { rows: BigRunRow[] }) {
  const [open, setOpen] = useState<string | null>(null)
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">기록이 없습니다.</p>
  return (
    <ul className="divide-y rounded-lg border" data-big-runs>
      {rows.map((r) => {
        const on = open === r.id
        const tools = Object.entries(r.tools ?? {}).sort((a, b) => b[1] - a[1])
        return (
          <li key={r.id}>
            <button
              type="button"
              aria-expanded={on}
              onClick={() => setOpen(on ? null : r.id)}
              className="flex min-h-[44px] w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-muted/50"
            >
              <span className="w-28 shrink-0 tabular-nums text-xs text-muted-foreground">{kst(r.at)}</span>
              <span className="w-16 shrink-0 truncate">{r.name}</span>
              {r.test && <span data-test-account className="shrink-0 rounded-full border px-1.5 text-[10.5px] text-muted-foreground">시험</span>}
              <span className="min-w-0 flex-1 truncate">{r.question}</span>
              <span className="shrink-0 tabular-nums font-medium">{won(r.costKrw)}</span>
            </button>
            {on && (
              <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1 px-3 pb-3 text-xs">
                <dt className="text-muted-foreground">질문</dt>
                <dd className="whitespace-pre-wrap break-words">{r.question}</dd>
                <dt className="text-muted-foreground">경로 · 모델</dt>
                <dd>{KIND[r.kind] ?? r.kind} · {r.model}</dd>
                <dt className="text-muted-foreground">턴</dt>
                <dd className="tabular-nums">{num(r.turns)}</dd>
                <dt className="text-muted-foreground">도구</dt>
                <dd>{tools.length ? tools.map(([n, c]) => `${n} ${c}`).join(" · ") : "-"}</dd>
                <dt className="text-muted-foreground">토큰</dt>
                <dd className="tabular-nums">입력 {num(r.inputTokens)} · 캐시 {num(r.cachedTokens)} · 출력 {num(r.outputTokens)}</dd>
                <dt className="text-muted-foreground">비용 · 시간</dt>
                <dd className="tabular-nums">{won(r.costKrw)}(기준 {won(r.thresholdKrw)}) · {sec(r.ms)}</dd>
                <dt className="text-muted-foreground">끝난 까닭</dt>
                <dd>{r.endReason}</dd>
              </dl>
            )}
          </li>
        )
      })}
    </ul>
  )
}
