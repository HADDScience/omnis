"use client"

// 옴니스 코어 C3 — 채팅 목록에 점 · 카드 · 바뀐 줄을 붙인다. 서버(/api/collect/marks)가 볼 수 있는 것만 내려 준다.
// 스위치(OMNIS_COLLECT_MARKS)가 on 이 아니면 첫 응답이 on:false 라 그 방에서는 더 묻지 않고 아무것도 그리지 않는다.
// 바뀐 줄은 이 방을 연 뒤에 들어온 글에만 보인다 — 방을 다시 열면 사라진다(시안 정해 주실 것 4). 이력은 제안 화면에 남는다.

import { useCallback, useEffect, useState } from "react"
import { toast } from "sonner"
import { apiUrl } from "@/lib/base-path"
import type { CollectMark } from "@/lib/objects/collect/marks"
import { CollectChangeLine, CollectDot, type CollectAnswer } from "./collect-mark"

/** 마지막 글이 바뀐 뒤 다시 묻는 때(ms) — 글마다 처리는 응답 뒤에 돌아 몇 초 늦게 생긴다 */
const FOLLOW_UPS = [600, 3_000, 8_000, 20_000]
/** 읽는 중 점이 있으면 이 간격으로 다시 묻는다 */
const READING_POLL = 3_000
/** 한 번에 보내는 글 수 — 화면 아래쪽(최근) 글만 */
const WINDOW = 120

export function useCollectMarks(roomId: string, messages: readonly { id: string; createdAt: string; deletedAt?: string | null }[]) {
  const [on, setOn] = useState(true)
  const [marks, setMarks] = useState<Record<string, CollectMark>>({})
  const [mountedAt] = useState(() => Date.now())
  const idsKey = messages
    .filter((m) => !m.id.startsWith("temp-") && !m.deletedAt)
    .slice(-WINDOW)
    .map((m) => m.id)
    .join(",")

  const refresh = useCallback(async () => {
    if (!on || !idsKey) return
    try {
      const res = await fetch(apiUrl(`/api/collect/marks?roomId=${encodeURIComponent(roomId)}&ids=${encodeURIComponent(idsKey)}`))
      if (!res.ok) return
      const j = (await res.json()) as { on: boolean; marks: Record<string, CollectMark> }
      if (!j.on) {
        setOn(false)
        setMarks({})
        return
      }
      setMarks(j.marks)
    } catch {
      // 점은 덤이다 — 못 받아도 채팅은 그대로
    }
  }, [on, roomId, idsKey])

  // 글 목록이 바뀌면(새 글 · 앞 글 읽기) 몇 번 다시 묻는다
  useEffect(() => {
    if (!on || !idsKey) return
    const timers = FOLLOW_UPS.map((ms) => setTimeout(refresh, ms))
    return () => timers.forEach(clearTimeout)
  }, [idsKey, on, refresh])

  const reading = Object.values(marks).some((m) => m.status === "reading")
  useEffect(() => {
    if (!on || !reading) return
    const t = setInterval(refresh, READING_POLL)
    return () => clearInterval(t)
  }, [on, reading, refresh])

  const send = useCallback(
    async (messageId: string, answer: CollectAnswer) => {
      const body = answer.kind === "fix" ? { messageId, answer: { kind: "fix", fields: answer.fields.map((f) => ({ key: f.key, value: f.value })) } } : { messageId, answer: { kind: answer.kind } }
      try {
        const res = await fetch(apiUrl("/api/collect/answer"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
        // 잘 되면 알리지 않는다(시안: 카드만 닫힌다). 안 되면 까닭만 짧게
        if (!res.ok) toast.error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "저장하지 못했습니다")
      } catch {
        toast.error("저장하지 못했습니다")
      }
      await refresh()
    },
    [refresh]
  )

  const created = new Map(messages.map((m) => [m.id, new Date(m.createdAt).getTime()]))

  const collectMark = useCallback(
    (id: string) => {
      const m = marks[id]
      if (!m) return null
      return (
        <CollectDot
          key={`${id}:${m.target?.id ?? "r"}:${m.fields?.map((f) => f.value).join("|") ?? ""}`}
          view={{ status: m.status, kind: m.kind, title: m.title, fields: m.fields }}
          onAnswer={(a) => void send(id, a)}
        />
      )
    },
    [marks, send]
  )

  const collectLine = (id: string) => {
    const ch = marks[id]?.change
    if (!ch || (created.get(id) ?? 0) < mountedAt) return null
    return <CollectChangeLine change={ch} onUndo={() => void send(id, { kind: "undo" })} />
  }

  return on ? { collectMark, collectLine } : { collectMark: undefined, collectLine: undefined }
}
