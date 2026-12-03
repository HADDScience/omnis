"use client"

import { useCallback, useEffect, useRef, useState, type RefObject } from "react"
import { apiUrl } from "@/lib/base-path"
import { nextRunning, RUNNING_EXPIRE_MS, RUNNING_POLL_MS } from "@/lib/agent/running-rules"
import { useVisibleInterval } from "@/hooks/use-visible-interval"

const NONE: ReadonlySet<string> = new Set()

/**
 * 지금 옴니스가 실행 중인 방 id — 채팅 목록의 무지개 테두리가 쓴다.
 * 목록이 화면에 보이고 사람이 있을 때만 묻는다. 저장하지 않는다 — 새로 열면 첫 답이 올 때까지 멈춘 모양이다.
 * 답이 끊기면 RUNNING_EXPIRE_MS 뒤 멈춘 것으로 되돌린다.
 */
export function useRunningRooms(listRef: RefObject<HTMLElement | null>, enabled: boolean, version: number): ReadonlySet<string> {
  const [running, setRunning] = useState(NONE)
  const seq = useRef(0)
  const busy = useRef(false)
  const expire = useRef<ReturnType<typeof setTimeout> | null>(null)

  const ask = useCallback(async () => {
    // 폰에서 방에 들어가 있거나 접힌 패널이면 목록이 안 보인다 — 묻지 않는다
    if (busy.current || !listRef.current || listRef.current.offsetParent === null) return
    busy.current = true
    const mine = ++seq.current
    try {
      const res = await fetch(apiUrl("/api/chat/rooms/running"), { cache: "no-store", signal: AbortSignal.timeout(RUNNING_EXPIRE_MS) })
      if (!res.ok) return
      const body = (await res.json()) as { rooms?: unknown }
      if (mine !== seq.current) return
      setRunning((prev) => nextRunning(prev, body?.rooms))
      if (expire.current) clearTimeout(expire.current)
      expire.current = setTimeout(() => setRunning((prev) => nextRunning(prev, [])), RUNNING_EXPIRE_MS)
    } catch {
      // 못 받으면 앞 답이 만료될 때 멈춘 모양이 된다
    } finally {
      busy.current = false
    }
  }, [listRef])

  useEffect(() => {
    if (enabled) void ask()
  }, [ask, enabled, version])
  useVisibleInterval(() => void ask(), RUNNING_POLL_MS, enabled)

  useEffect(
    () => () => {
      seq.current = -1
      if (expire.current) clearTimeout(expire.current)
    },
    [],
  )
  return running
}
