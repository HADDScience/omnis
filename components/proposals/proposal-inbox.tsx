"use client"

import { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Spinner } from "@/components/ui/spinner"
import { apiUrl } from "@/lib/base-path"
import type { ProposalView, TypeStatsView, Verdict } from "@/lib/objects/proposals"

/**
 * AI 제안 통합 목록(옴니스 코어 P7) — 연혁 후보와 지식 카드 갱신을 한 목록에서 판단한다.
 * 목록 · 판단 · 정확도는 /api/proposals(lib/objects/proposals.ts). 도구 list_proposals · decide_proposal 과 같은 함수다.
 * 연혁 후보는 고쳐서 채택할 수 있다 — 정확도에서는 원안과 다름으로 센다.
 */

type TypeFilter = "" | "record" | "card"
type StatusFilter = "pending" | "decided"

const TYPE_TABS: { key: TypeFilter; label: string }[] = [
  { key: "", label: "모두" },
  { key: "record", label: "연혁" },
  { key: "card", label: "지식 카드" },
]

const STATUS_TEXT: Record<string, string> = {
  pending: "확인 대기",
  accepted: "채택",
  rejected: "거절",
  auto_applied: "자동 반영",
  superseded: "대체됨",
  stale: "낡음",
}

const RECORD_KINDS = [
  ["grant", "지원사업"],
  ["award", "수상"],
  ["exhibition", "학회·전시"],
  ["forum", "포럼·세미나"],
  ["education", "교육"],
  ["networking", "네트워킹"],
  ["internal", "내부행사"],
  ["milestone", "주요"],
] as const

const pct = (r: number | null) => (r === null ? "-" : `${Math.round(r * 100)}%`)

export function ProposalInbox({ initialType, initialStatus }: { initialType: TypeFilter; initialStatus: StatusFilter }) {
  const router = useRouter()
  const [type, setType] = useState<TypeFilter>(initialType)
  const [status, setStatus] = useState<StatusFilter>(initialStatus)
  const [rows, setRows] = useState<ProposalView[]>([])
  const [pending, setPending] = useState<Record<string, number>>({})
  const [stats, setStats] = useState<TypeStatsView[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async (t: TypeFilter, s: StatusFilter) => {
    setLoading(true)
    try {
      const q = new URLSearchParams({ status: s, ...(t ? { type: t } : {}) })
      const res = await fetch(apiUrl(`/api/proposals?${q}`))
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? "목록을 불러오지 못했습니다")
      setRows(data.proposals)
      setPending(data.pending)
      setStats(data.stats)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "오류가 발생했습니다")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(type, status)
  }, [type, status, load])

  const pick = (t: TypeFilter, s: StatusFilter) => {
    setType(t)
    setStatus(s)
    const q = new URLSearchParams({ ...(t ? { type: t } : {}), ...(s === "decided" ? { status: s } : {}) }).toString()
    router.replace(q ? `/proposals?${q}` : "/proposals", { scroll: false })
  }

  const decide = async (id: string, action: Verdict, edits?: Record<string, unknown>) => {
    setBusy(id)
    try {
      const res = await fetch(apiUrl("/api/proposals"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action, edits }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? "처리하지 못했습니다")
      toast.success(data.text)
      await load(type, status)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "오류가 발생했습니다")
    } finally {
      setBusy(null)
    }
  }

  const total = Object.values(pending).reduce((a, b) => a + b, 0)

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <nav aria-label="제안 유형" className="glass flex gap-0.5 rounded-full p-1">
          {TYPE_TABS.map((t) => {
            const n = t.key ? (pending[t.key] ?? 0) : total
            const on = type === t.key
            return (
              <button
                key={t.key || "all"}
                type="button"
                aria-pressed={on}
                onClick={() => pick(t.key, status)}
                className={`touch-target inline-flex h-8 items-center gap-1 rounded-full px-3 text-[12.5px] transition-colors ${
                  on ? "glass-pill font-semibold text-foreground" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {t.label}
                {n > 0 && <span className="tabular-nums text-[11px] text-muted-foreground">{n}</span>}
              </button>
            )
          })}
        </nav>
        <nav aria-label="제안 상태" className="glass flex gap-0.5 rounded-full p-1">
          {(["pending", "decided"] as const).map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={status === s}
              onClick={() => pick(type, s)}
              className={`touch-target inline-flex h-8 items-center rounded-full px-3 text-[12.5px] transition-colors ${
                status === s ? "glass-pill font-semibold text-foreground" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {s === "pending" ? "확인 대기" : "처리한 것"}
            </button>
          ))}
        </nav>
      </div>

      <StatsStrip stats={stats} />

      {loading ? (
        <div className="flex justify-center py-12">
          <Spinner />
        </div>
      ) : rows.length === 0 ? (
        <p className="glass rounded-2xl p-4 text-[13px] text-muted-foreground">{status === "pending" ? "확인할 제안이 없습니다." : "처리한 제안이 없습니다."}</p>
      ) : (
        <ul className="glass divide-y divide-[var(--glass-edge)] overflow-hidden rounded-2xl">
          {rows.map((p) => (
            <ProposalRow key={p.id} p={p} busy={busy === p.id} onDecide={decide} showType={!type} />
          ))}
        </ul>
      )}
    </div>
  )
}

/** 유형별 정확도 — 판단 · 원안 채택 · 비율 · 자동 반영 여부만 */
function StatsStrip({ stats }: { stats: TypeStatsView[] }) {
  const items = stats.flatMap((s) => s.groups.filter((g) => g.decided > 0).map((g) => ({ key: `${s.typeKey}:${g.label}`, s, g })))
  if (!items.length) return null
  return (
    <ul aria-label="정확도" className="flex flex-wrap gap-1.5">
      {items.map(({ key, s, g }) => (
        <li key={key} className="glass-pill rounded-full px-2.5 py-0.5 text-[11.5px] text-muted-foreground" title={s.rule}>
          {s.typeKey === "record" ? g.label : s.typeLabel} {g.matched}/{g.decided} ({pct(g.rate)})
          {g.auto && <span className="ml-1 font-semibold text-primary">자동 반영 중</span>}
        </li>
      ))}
    </ul>
  )
}

function ProposalRow({
  p,
  busy,
  onDecide,
  showType,
}: {
  p: ProposalView
  busy: boolean
  onDecide: (id: string, action: Verdict, edits?: Record<string, unknown>) => void
  showType: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [open, setOpen] = useState(false)
  const pl = p.payload as { title?: string; starts_on?: string | null; organizer?: string | null; kind?: string; grade?: string; confidential?: boolean }
  const [form, setForm] = useState({
    title: pl.title ?? p.title,
    occurred_on: pl.starts_on ?? "",
    organizer: pl.organizer ?? "",
    kind: pl.kind ?? "milestone",
    grade: pl.grade ?? "general",
    confidential: pl.confidential === true,
  })
  const quotes = p.evidence.filter((e) => e.quote || e.gone)
  const body = open ? p.body : p.body.slice(0, 2)
  const id = p.id.slice(0, 8)

  return (
    <li>
      <article aria-label={p.title} className="px-4 py-3.5">
        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
          {showType && <span className="glass-pill rounded-full px-2 py-px font-medium">{p.typeLabel}</span>}
          {p.chips.map((c, i) => (
            <span
              key={i}
              className={`rounded-full px-2 py-px ${
                c.tone === "warn" ? "bg-destructive/10 text-destructive" : c.tone === "strong" ? "bg-primary/10 text-primary" : "text-muted-foreground"
              }`}
            >
              {c.text}
            </span>
          ))}
          {p.needsWiden && <span className="rounded-full bg-amber-500/10 px-2 py-px text-amber-700 dark:text-amber-400">근거 범위 좁음</span>}
          {p.status !== "pending" && (
            <span className="rounded-full bg-muted px-2 py-px text-muted-foreground">
              {STATUS_TEXT[p.status] ?? p.status}
              {p.edited ? " (고쳐서)" : ""}
              {p.revertedAt ? " · 되돌림" : ""}
              {p.decidedBy ? ` · ${p.decidedBy}` : ""}
            </span>
          )}
          {p.confidence !== null && <span className="ml-auto tabular-nums text-muted-foreground">확신 {Math.round(p.confidence * 100)}%</span>}
        </div>

        <h3 className="mt-1.5 break-words text-[15px] font-semibold leading-snug">{p.title}</h3>
        {p.reason && <p className="mt-0.5 text-[12.5px] text-muted-foreground">{p.reason}</p>}

        {body.length > 0 && (
          <div className="mt-2 space-y-1.5">
            {body.map((b, i) => (
              <div key={i} className="text-[12.5px] leading-relaxed">
                {b.title && <span className="font-medium">{b.title} </span>}
                <span className="whitespace-pre-wrap text-muted-foreground">{b.text}</span>
              </div>
            ))}
            {p.body.length > 2 && (
              <button type="button" onClick={() => setOpen(!open)} className="touch-target text-[12px] text-muted-foreground underline underline-offset-2">
                {open ? "접기" : `섹션 ${p.body.length - 2}개 더`}
              </button>
            )}
          </div>
        )}

        {quotes.length > 0 && (
          <ul aria-label="근거" className="mt-2 space-y-1 border-l-2 border-[var(--glass-edge)] pl-2.5">
            {quotes.slice(0, 3).map((e, i) => (
              <li key={i} className="text-[12px] leading-relaxed">
                <span className="text-muted-foreground">{e.label}</span> <span className="break-words">{e.gone ? "원문이 지워졌습니다" : e.quote}</span>
              </li>
            ))}
          </ul>
        )}

        {editing && p.status === "pending" && (
          <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Label htmlFor={`pp-title-${id}`} className="mb-1 block text-[12px]">제목</Label>
              <Input id={`pp-title-${id}`} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            </div>
            <div>
              <Label htmlFor={`pp-date-${id}`} className="mb-1 block text-[12px]">날짜</Label>
              <Input id={`pp-date-${id}`} type="date" value={form.occurred_on} onChange={(e) => setForm({ ...form, occurred_on: e.target.value })} />
            </div>
            <div>
              <Label htmlFor={`pp-org-${id}`} className="mb-1 block text-[12px]">주관</Label>
              <Input id={`pp-org-${id}`} value={form.organizer} onChange={(e) => setForm({ ...form, organizer: e.target.value })} />
            </div>
            <div>
              <Label htmlFor={`pp-kind-${id}`} className="mb-1 block text-[12px]">종류</Label>
              <select
                id={`pp-kind-${id}`}
                value={form.kind}
                onChange={(e) => setForm({ ...form, kind: e.target.value })}
                className="h-9 w-full rounded-md border bg-background px-2 text-[13px]"
              >
                {RECORD_KINDS.map(([k, label]) => (
                  <option key={k} value={k}>{label}</option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor={`pp-grade-${id}`} className="mb-1 block text-[12px]">등급</Label>
              <select
                id={`pp-grade-${id}`}
                value={form.grade}
                onChange={(e) => setForm({ ...form, grade: e.target.value })}
                className="h-9 w-full rounded-md border bg-background px-2 text-[13px]"
              >
                <option value="major">기업현황카드 후보</option>
                <option value="general">상세 연혁</option>
              </select>
            </div>
            <label className="touch-target flex items-center gap-2 text-[12.5px] sm:col-span-2">
              <input type="checkbox" checked={form.confidential} onChange={(e) => setForm({ ...form, confidential: e.target.checked })} />
              대외비
            </label>
          </div>
        )}

        {p.needsWiden && p.status === "pending" && (
          <p className="mt-2 text-[12px] text-amber-700 dark:text-amber-400">
            근거가 일부 사람만 보는 방의 글입니다. 채택하면 이 내용이 전사에 공개됩니다.
          </p>
        )}

        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {p.status === "pending" &&
            (editing ? (
              <>
                <Button size="sm" className="touch-target" disabled={busy || !form.title.trim()} onClick={() => onDecide(p.id, "accept", form)}>
                  {busy && <Spinner />} 고친 대로 채택
                </Button>
                <Button size="sm" className="touch-target" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>
                  취소
                </Button>
              </>
            ) : (
              <>
                <Button size="sm" className="touch-target" disabled={busy} onClick={() => onDecide(p.id, "accept")}>
                  {busy && <Spinner />} 채택
                </Button>
                {p.editable && (
                  <Button size="sm" className="touch-target" variant="outline" disabled={busy} onClick={() => setEditing(true)}>
                    고쳐서 채택
                  </Button>
                )}
                <Button size="sm" className="touch-target" variant="ghost" disabled={busy} onClick={() => onDecide(p.id, "reject")}>
                  거절
                </Button>
              </>
            ))}
          {p.verdicts.includes("revert") && (
            <Button size="sm" className="touch-target" variant="ghost" disabled={busy} onClick={() => onDecide(p.id, "revert")}>
              {busy && <Spinner />} 되돌리기
            </Button>
          )}
          <span className="ml-auto flex flex-wrap gap-1.5">
            {p.task && (
              <Link href={`/tasks/${p.task.id}`} className="glass-pill touch-target inline-flex items-center rounded-full px-2.5 text-[11.5px] hover:bg-foreground/[0.06]">
                #{p.task.slug}
              </Link>
            )}
            {p.target && (
              <Link href={p.target.href} className="glass-pill touch-target inline-flex items-center rounded-full px-2.5 text-[11.5px] hover:bg-foreground/[0.06]">
                {p.target.label}
              </Link>
            )}
          </span>
        </div>
      </article>
    </li>
  )
}
