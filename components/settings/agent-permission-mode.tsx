"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { HugeiconsIcon } from "@hugeicons/react"
import { AiMagicIcon } from "@hugeicons/core-free-icons"
import { Skeleton } from "@/components/ui/skeleton"
import { apiUrl } from "@/lib/base-path"
import { cn } from "@/lib/utils"
import { AGENT_PERMISSION_MODES, AGENT_PERMISSION_MODE_LABELS, type AgentPermissionMode } from "@/lib/agent/permission-mode"

/**
 * 마이 › 일반의 한 줄 — 옴니스 AI 가 쓰기 도구를 다루는 방식(매번 묻기 · 자동 승인 · 읽기만).
 * 화면은 저장만 한다. 실행 때 따르는 값은 서버가 DB 에서 다시 읽는다(lib/agent/permission-mode.ts).
 */
export function AgentPermissionModeRow() {
  const [mode, setMode] = useState<AgentPermissionMode | null>(null)
  const [error, setError] = useState(false)
  const saving = useRef(false)

  const load = useCallback(() => {
    setError(false)
    fetch(apiUrl("/api/agent/permission-mode"))
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { mode: AgentPermissionMode }) => setMode(d.mode))
      .catch(() => setError(true))
  }, [])
  useEffect(load, [load])

  async function choose(next: AgentPermissionMode) {
    if (!mode || next === mode || saving.current) return
    saving.current = true
    const before = mode
    setMode(next)
    try {
      const res = await fetch(apiUrl("/api/agent/permission-mode"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: next }),
      })
      if (!res.ok) throw new Error()
      setMode(((await res.json()) as { mode: AgentPermissionMode }).mode)
    } catch {
      setMode(before)
      toast.error("옴니스 쓰기 설정을 바꾸지 못했습니다.")
    } finally {
      saving.current = false
    }
  }

  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 text-[13px]" data-agent-permission-mode>
      <HugeiconsIcon icon={AiMagicIcon} size={16} className="text-muted-foreground" aria-hidden />
      <span id="agent-permission-mode-label" className="flex-1">
        옴니스 쓰기
      </span>
      {error ? (
        <button type="button" onClick={load} className="touch-target text-[12px] text-destructive underline underline-offset-4">
          다시 불러오기
        </button>
      ) : mode === null ? (
        <Skeleton className="h-8 w-[13.5rem] rounded-full" aria-busy="true" />
      ) : (
        <div role="radiogroup" aria-labelledby="agent-permission-mode-label" className="flex flex-wrap gap-1.5">
          {AGENT_PERMISSION_MODES.map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              data-mode={m}
              onClick={() => void choose(m)}
              className={cn(
                "touch-target rounded-full border px-3 py-1 text-[12.5px] transition-colors",
                mode === m ? "border-primary bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted",
              )}
            >
              {AGENT_PERMISSION_MODE_LABELS[m]}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
