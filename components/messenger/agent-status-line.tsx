"use client"

import { Fragment, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { useTouring } from "@/components/onboarding/onboarding-provider"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import { apiUrl } from "@/lib/base-path"
import { chipText, compactTokens, contextPercent, modelName, percentLabel, statusLine, REASONING_LABEL, type AgentStatus } from "@/lib/agent/status-line"
import { AGENT_PERMISSION_MODES, AGENT_PERMISSION_MODE_LABELS, DEFAULT_AGENT_PERMISSION_MODE, type AgentPermissionMode } from "@/lib/agent/permission-mode"
import { cn } from "@/lib/utils"
import { motion, useReducedMotion } from "motion/react"
import { POP, PRESS_SCALE, SHEET_STYLE, SPRING_SOFT } from "@/lib/motion-springs"

/**
 * 옴니스 입력창의 모델 · 컨텍스트 · 사용량 · 권한 모드(lib/agent/status-line.ts, GET /api/agent/status).
 *
 * - 폰: 입력창 아래에 정보를 두지 않는다 — 입력창 알약 안 작은 원(AgentContextButton)이 정보 시트(AgentStatusSheet)를 연다.
 *   입력창은 다른 방과 같은 한 줄 알약이다(카톡을 바탕으로 AI 에 필요한 것만 얹는다, 2026-12-02)
 * - PC: 원과 함께 입력창 아래 한 줄(AgentStatusLine)도 둔다. 시트와 같은 조각이다
 * - 모델은 바꾸지 않는다 — 옴니스 AI 의 모델은 회사 전체가 같은 서버 설정(OMNIS_AGENT_MODEL)이다. 시트는 보이기만 하고
 *   권한 모드만 바꾼다(PATCH /api/agent/permission-mode, 마이 › 일반과 같은 값)
 * - 안내(시연) 중에는 읽지 않는다 — 시연은 API 를 부르지 않는다
 */
export function useAgentStatus(roomId: string | null, busy: boolean) {
  const [status, setStatus] = useState<AgentStatus | null>(null)
  const [tick, setTick] = useState(0)
  const touring = useTouring()
  // 답이 끝난 순간을 그리는 중에 잡는다(이전 값을 상태로 들고 있다가 바뀌면 바로 고친다)
  const [prevBusy, setPrevBusy] = useState(busy)
  if (prevBusy !== busy) {
    setPrevBusy(busy)
    if (prevBusy && !busy) setTick((t) => t + 1)
  }
  useEffect(() => {
    if (touring) return
    const ctl = new AbortController()
    const q = roomId ? `?roomId=${encodeURIComponent(roomId)}` : ""
    fetch(apiUrl(`/api/agent/status${q}`), { signal: ctl.signal, cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<AgentStatus>) : null))
      .then((s) => {
        if (!ctl.signal.aborted) setStatus(s)
      })
      .catch(() => {})
    return () => ctl.abort()
  }, [roomId, tick, touring])
  return { status: touring ? null : status, setStatus }
}

const num = (n: number) => Math.round(n).toLocaleString("ko-KR")

/** PC 입력창 아래 한 줄 — 폰에서는 그리지 않는다(칩 · 시트로 본다). 넘치면 두 줄로 꺾인다 — 글자를 자르지 않는다 */
export function AgentStatusLine({ status }: { status: AgentStatus | null }) {
  if (!status) return null
  const { parts, label } = statusLine(status)
  return (
    <div data-agent-status className="hidden shrink-0 px-3 pb-2.5 md:block in-data-[messenger]:sm:px-6">
      <p title={label} className="mx-auto flex w-full max-w-[760px] flex-wrap gap-x-1.5 gap-y-0.5 px-1 text-[13px] leading-[20px] tabular-nums text-muted-foreground">
        <span className="sr-only">{label}</span>
        {parts.map((p, i) => (
          <Fragment key={p.key}>
            {i > 0 && <span aria-hidden>·</span>}
            <span aria-hidden className="whitespace-nowrap">{p.text}</span>
          </Fragment>
        ))}
      </p>
    </div>
  )
}

/**
 * 입력창 알약 안, 보내기 단추 바로 앞의 작은 원(32px) — 컨텍스트를 얼마나 썼는지 고리로 보이고, 누르면 정보 시트.
 * 다른 방과 같은 한 줄 입력창을 지키려고 칩 대신 원으로 둔다(폰 폭에서 안내 문구를 자르지 않게).
 * 권한 모드가 기본(매번 묻기)이 아니면 작은 점을 단다 — 자동 승인 · 읽기만은 늘 눈에 보여야 한다
 */
export function AgentContextButton({ status, onOpen }: { status: AgentStatus | null; onOpen: () => void }) {
  if (!status) return null
  const { model, effort } = chipText(status)
  const mode = status.permissionMode ?? DEFAULT_AGENT_PERMISSION_MODE
  const pct = contextPercent(status.context.tokens, status.context.limit)
  const shown = pct === null ? 0 : Math.min(Math.max(pct, 0), 100)
  const R = 12
  const C = 2 * Math.PI * R
  return (
    <button
      type="button"
      data-agent-model-chip
      onClick={onOpen}
      // 누르는 순간 입력칸이 포커스를 잃지 않게 — 폰 키보드가 내려갔다 올라오지 않는다
      onMouseDown={(e) => e.preventDefault()}
      aria-haspopup="dialog"
      aria-label={`모델 ${model}${effort ? ` · 노력 ${effort}` : ""} · 컨텍스트 ${pct === null ? "기록 없음" : percentLabel(pct)} · ${AGENT_PERMISSION_MODE_LABELS[mode]} — 모델 정보`}
      title={`${model}${effort ? ` ${effort}` : ""} · 컨텍스트 ${pct === null ? "–" : percentLabel(pct)}`}
      className={cn(
        "touch-target relative mr-1 flex size-8 shrink-0 items-center justify-center self-center rounded-full text-muted-foreground transition-colors hover:bg-muted/60",
        // 폰 입력창이 두 줄 카드일 때(room-composer · data-expanded)는 ＋ 옆의 「모델 · 컨텍스트」 칩
        "max-md:in-data-[messenger]:in-data-[expanded]:w-auto max-md:in-data-[messenger]:in-data-[expanded]:bg-muted max-md:in-data-[messenger]:in-data-[expanded]:px-2.5",
      )}
    >
      <span
        aria-hidden
        className="hidden animate-in fade-in-0 delay-[70ms] duration-(--dur-fast) fill-mode-both whitespace-nowrap text-[12.5px] font-medium tabular-nums max-md:in-data-[messenger]:in-data-[expanded]:inline motion-reduce:animate-none"
      >
        {model} · {pct === null ? "–" : `${Math.round(pct)}%`}
      </span>
      <svg aria-hidden viewBox="0 0 28 28" className="size-7 -rotate-90 max-md:in-data-[messenger]:in-data-[expanded]:hidden">
        <circle cx="14" cy="14" r={R} fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.5" />
        <circle cx="14" cy="14" r={R} fill="none" stroke="var(--primary)" strokeWidth="2.5" strokeLinecap="round" strokeDasharray={`${(shown / 100) * C} ${C}`} />
      </svg>
      <span aria-hidden className="absolute text-[10px] font-semibold tabular-nums text-foreground max-md:in-data-[messenger]:in-data-[expanded]:hidden">{pct === null ? "–" : Math.round(pct)}</span>
      {mode !== DEFAULT_AGENT_PERMISSION_MODE && (
        <span data-agent-chip-mode={AGENT_PERMISSION_MODE_LABELS[mode]} aria-hidden className="absolute top-0 right-0 size-2 rounded-full bg-primary ring-2 ring-card" />
      )}
    </button>
  )
}

export type StatusSection = "model" | "usage" | "mode"

function Bar({ pct }: { pct: number | null }) {
  const w = pct === null ? 0 : Math.min(Math.max(pct, 0), 100)
  return (
    <div aria-hidden className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <div className={cn("h-full rounded-full bg-primary", w >= 90 && "bg-destructive")} style={{ width: `${w}%` }} />
    </div>
  )
}

/** 정보 시트 — 지금 모델 · 컨텍스트 · 사용량 · 권한 모드. 모델은 고르지 않는다 */
export function AgentStatusSheet({
  open,
  onOpenChange,
  status,
  focus,
  onStatus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  status: AgentStatus | null
  /** 열 때 보일 칸(/usage · /mode) */
  focus?: StatusSection
  /** 권한 모드를 바꾼 뒤의 상태 */
  onStatus: (s: AgentStatus) => void
}) {
  const body = useRef<HTMLDivElement>(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (!open || !focus) return
    const t = window.setTimeout(() => body.current?.querySelector(`[data-status-section="${focus}"]`)?.scrollIntoView({ block: "nearest" }), 250)
    return () => window.clearTimeout(t)
  }, [open, focus])

  async function choose(next: AgentPermissionMode) {
    if (!status || saving || next === status.permissionMode) return
    setSaving(true)
    const before = status
    onStatus({ ...status, permissionMode: next })
    try {
      const res = await fetch(apiUrl("/api/agent/permission-mode"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: next }),
      })
      if (!res.ok) throw new Error()
      onStatus({ ...before, permissionMode: ((await res.json()) as { mode: AgentPermissionMode }).mode })
    } catch {
      onStatus(before)
      toast.error("권한 모드를 바꾸지 못했습니다.")
    } finally {
      setSaving(false)
    }
  }

  const ctxPct = status ? contextPercent(status.context.tokens, status.context.limit) : null
  const b = status?.budget
  const mode = status?.permissionMode ?? DEFAULT_AGENT_PERMISSION_MODE
  const reduce = useReducedMotion()
  const row = "rounded-2xl bg-muted/50 px-4 py-3.5"
  const label = "text-[13px] text-muted-foreground"
  return (
    <Drawer open={open} onOpenChange={onOpenChange} repositionInputs={false} noBodyStyles>
      <DrawerContent
        data-agent-status-sheet
        aria-describedby={undefined}
        overlayClassName="bg-black/40 supports-backdrop-filter:backdrop-blur-none"
        onCloseAutoFocus={(e) => e.preventDefault()}
        style={reduce ? undefined : SHEET_STYLE}
        className="mx-auto pb-[calc(var(--safe-bottom)+16px)] pl-[var(--safe-left)] pr-[var(--safe-right)] md:max-w-[520px] md:rounded-t-2xl"
      >
        <DrawerTitle className="pt-3 text-center text-[17px] font-semibold">옴니스 AI</DrawerTitle>
        {!status ? (
          <p className="px-5 py-8 text-center text-[15px] text-muted-foreground">정보를 불러오지 못했습니다</p>
        ) : (
          <motion.div ref={body} {...POP} transition={SPRING_SOFT} className="flex flex-col gap-3 overflow-y-auto px-4 pt-4 text-[15px]">
            <section data-status-section="model" className={row}>
              <p className={label}>모델</p>
              <p className="mt-1 flex items-baseline gap-2">
                <span className="font-semibold">{modelName(status.model)}</span>
                {status.reasoning && <span className="text-muted-foreground">노력 {REASONING_LABEL[status.reasoning]}</span>}
              </p>
            </section>
            <section data-status-section="context" className={row}>
              <div className="flex items-baseline justify-between gap-3">
                <p className={label}>컨텍스트</p>
                <p className="tabular-nums">
                  {status.context.tokens === null
                    ? "기록 없음"
                    : ctxPct === null
                      ? `${compactTokens(status.context.tokens)} 토큰`
                      : `${percentLabel(ctxPct)} · ${compactTokens(status.context.tokens)}/${compactTokens(status.context.limit!)} 토큰`}
                </p>
              </div>
              <Bar pct={ctxPct} />
            </section>
            {b && (
              <section data-status-section="usage" className={row}>
                <div className="flex items-baseline justify-between gap-3">
                  <p className={label}>오늘 내 사용</p>
                  <p className="tabular-nums">{num(b.todayKrw)} / {num(b.dailyLimitKrw)}원</p>
                </div>
                <Bar pct={contextPercent(b.todayKrw, b.dailyLimitKrw)} />
                <div className="mt-3.5 flex items-baseline justify-between gap-3">
                  <p className={label}>이번 달 회사 사용</p>
                  <p className="tabular-nums">{num(b.monthKrw)} / {num(b.monthlyLimitKrw)}원</p>
                </div>
                <Bar pct={contextPercent(b.monthKrw, b.monthlyLimitKrw)} />
              </section>
            )}
            <section data-status-section="mode" className={row}>
              <p id="agent-sheet-mode" className={label}>권한 모드</p>
              <div role="radiogroup" aria-labelledby="agent-sheet-mode" className="mt-2 grid grid-cols-3 gap-1.5">
                {AGENT_PERMISSION_MODES.map((m) => (
                  <motion.button
                    key={m}
                    type="button"
                    whileTap={{ scale: PRESS_SCALE }}
                    role="radio"
                    aria-checked={mode === m}
                    data-mode={m}
                    disabled={saving}
                    onClick={() => void choose(m)}
                    className={cn(
                      "touch-target min-h-11 rounded-xl border px-2 text-[14.5px] transition-colors",
                      mode === m ? "border-primary bg-primary/10 font-semibold text-primary" : "bg-background text-muted-foreground hover:bg-muted",
                    )}
                  >
                    {AGENT_PERMISSION_MODE_LABELS[m]}
                  </motion.button>
                ))}
              </div>
            </section>
          </motion.div>
        )}
      </DrawerContent>
    </Drawer>
  )
}
