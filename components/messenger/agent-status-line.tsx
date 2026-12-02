"use client"

import { Fragment, useEffect, useState } from "react"
import { useTouring } from "@/components/onboarding/onboarding-provider"
import { apiUrl } from "@/lib/base-path"
import { statusLine, type AgentStatus } from "@/lib/agent/status-line"
import { cn } from "@/lib/utils"

/**
 * 옴니스 입력창 바로 아래 한 줄 — 모델 · 컨텍스트 · 사용량(lib/agent/status-line.ts). 보이기만 한다.
 * 방이 바뀔 때와 답이 끝날 때(busy true → false) 다시 읽는다. 못 읽으면 줄을 그리지 않는다.
 * 안내(시연) 중에는 읽지 않는다 — 시연은 API 를 부르지 않는다. 폰 키보드 위에 입력창을 붙인 동안은 줄을 감춘다(app/globals.css).
 * 폰 폭에서는 넓은 화면용 조각(토큰 수 · 오늘)을 감추고, 그래도 넘치면 줄 끝을 말줄임으로 자른다 — 두 줄로 꺾지 않는다
 */
export function AgentStatusLine({ roomId, busy }: { roomId: string | null; busy: boolean }) {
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
      .then((s) => { if (!ctl.signal.aborted) setStatus(s) })
      .catch(() => {})
    return () => ctl.abort()
  }, [roomId, tick, touring])

  if (!status || touring) return null
  const { parts, label } = statusLine(status)
  return (
    <div
      data-agent-status
      className="-mt-[6px] shrink-0 bg-background px-2.5 pb-[6px] in-data-[messenger]:px-3 in-data-[messenger]:sm:px-6 max-md:in-data-[messenger]:px-[20px]!"
    >
      <p
        title={label}
        className="mx-auto w-full max-w-[760px] truncate px-1 text-[10.5px] tabular-nums text-muted-foreground in-data-[messenger]:text-[12px]"
      >
        <span className="sr-only">{label}</span>
        {parts.map((p, i) => (
          <Fragment key={p.key}>
            {i > 0 && <span aria-hidden className={cn(p.wide && "max-sm:hidden")}> · </span>}
            <span aria-hidden className={cn("whitespace-nowrap", p.wide && "max-sm:hidden")}>{p.text}</span>
          </Fragment>
        ))}
      </p>
    </div>
  )
}
