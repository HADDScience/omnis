"use client"

import { useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { Step } from "@/components/crm/step"
import { useRoomListNudge } from "@/hooks/use-room-list-nudge"
import { apiUrl } from "@/lib/base-path"
import { FORWARD_COMMENT_MAX } from "@/lib/chat-forward-rules"
import { Folded, StepSheet, StepSheetBody, StepSheetFooter } from "./step-sheet"

interface RoomChoice {
  id: string
  name: string
  kind: string
}
const KIND_LABEL: Record<string, string> = { COMPANY: "전사방", DM: "1:1", GROUP: "단톡방", TASK: "업무방" }

/** 전달할 글(사진 묶음이면 여럿)을 고르면 열리는 시트 — 방 고르기 → 한마디 → 전달. 메시지 목록 · 업무 스레드가 같이 쓴다 */
export function useForwardSheet(currentRoomId: string, onPosted: () => void) {
  const [target, setTarget] = useState<{ ids: string[]; seq: number } | null>(null)
  const [open, setOpen] = useState(false)
  return {
    forward: (ids: string[]) => {
      setTarget((t) => ({ ids, seq: (t?.seq ?? 0) + 1 }))
      setOpen(true)
    },
    sheet: target && <ForwardSheet key={target.seq} messageIds={target.ids} currentRoomId={currentRoomId} open={open} onOpenChange={setOpen} onPosted={onPosted} />,
  }
}

function ForwardSheet({
  messageIds,
  currentRoomId,
  open,
  onOpenChange,
  onPosted,
}: {
  messageIds: string[]
  currentRoomId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onPosted: () => void
}) {
  const nudgeRoomList = useRoomListNudge()
  const [q, setQ] = useState("")
  const [rooms, setRooms] = useState<RoomChoice[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [room, setRoom] = useState<RoomChoice | null>(null)
  const [check, setCheck] = useState<{ wider: boolean } | { error: string } | null>(null)
  const [comment, setComment] = useState("")
  const [busy, setBusy] = useState(false)
  // 응답만 끊긴 뒤 다시 눌러도 같은 글이 두 번 올라가지 않는다. 방을 바꾸면 새로 만든다
  const clientIds = useMemo(() => messageIds.map(() => ({ room: room?.id, id: crypto.randomUUID() })), [messageIds, room?.id])

  // 업무방은 목록에 최근 것만 온다 — 찾는 말은 서버에 묻는다
  useEffect(() => {
    let alive = true
    const t = setTimeout(
      () => {
        setError(null)
        fetch(apiUrl(`/api/chat/rooms?q=${encodeURIComponent(q.trim())}`))
          .then(async (r) => {
            if (!r.ok) throw new Error()
            return (await r.json()) as { company: RoomChoice[]; groups: RoomChoice[]; tasks: RoomChoice[] }
          })
          .then((d) => alive && setRooms([...d.company, ...d.groups, ...d.tasks].filter((r) => r.id !== currentRoomId)))
          .catch(() => alive && setError("방 목록을 불러오지 못했어요"))
      },
      q ? 200 : 0,
    )
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [q, attempt, currentRoomId])

  // 받는 방 사람이 새로 보게 되는지 — 보내기 전에 알린다
  const roomId = room?.id
  useEffect(() => {
    if (!roomId) return
    let alive = true
    setCheck(null)
    fetch(apiUrl(`/api/chat/messages/${messageIds[0]}/forward?roomId=${encodeURIComponent(roomId)}`))
      .then(async (r) => {
        const d = (await r.json().catch(() => null)) as { wider?: boolean; error?: string } | null
        if (alive) setCheck(r.ok ? { wider: !!d?.wider } : { error: d?.error ?? "전달할 수 없어요" })
      })
      .catch(() => alive && setCheck({ error: "연결이 끊겼어요. 방을 다시 골라 주세요" }))
    return () => {
      alive = false
    }
  }, [roomId, messageIds])

  async function send() {
    if (!room || busy) return
    setBusy(true)
    try {
      for (const [i, id] of messageIds.entries()) {
        const res = await fetch(apiUrl(`/api/chat/messages/${id}/forward`), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ roomId: room.id, clientId: clientIds[i].id, ...(i === 0 && comment.trim() ? { comment: comment.trim() } : {}) }),
        }).catch(() => null)
        if (!res?.ok) throw new Error(((await res?.json().catch(() => null)) as { error?: string } | null)?.error ?? "전달하지 못했어요")
      }
      toast.success(`「${room.name}」에 전달했어요`)
      nudgeRoomList()
      onPosted()
      onOpenChange(false)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <StepSheet open={open} onOpenChange={onOpenChange} title="전달" marker="data-forward-sheet">
      {() => (
        <>
          <StepSheetBody>
            {room ? (
              <>
                <Folded n={1} label="받는 방" text={room.name} onOpen={() => setRoom(null)} />
                {check && "error" in check && (
                  <p role="alert" className="text-[13.5px] text-destructive">
                    {check.error}
                  </p>
                )}
                {check && "wider" in check && check.wider && (
                  <p role="status" data-forward-wider className="rounded-lg bg-amber-500/10 px-3 py-2.5 text-[13.5px] text-amber-800 dark:text-amber-200">
                    이 방 사람들도 보게 됩니다
                  </p>
                )}
                <Step label="한마디 (선택)">
                  <Textarea
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    maxLength={FORWARD_COMMENT_MAX}
                    aria-label="한마디"
                    className="max-h-40 text-[16px] md:text-[14px]"
                  />
                </Step>
              </>
            ) : (
              <Step label="받는 방">
                <div className="flex flex-col gap-2">
                  <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="방 찾기" aria-label="방 찾기" className="h-[44px] text-[16px] md:text-[14px]" />
                  {error ? (
                    <div className="flex items-center justify-between gap-2 text-[13.5px] text-destructive">
                      {error}
                      <Button type="button" variant="outline" className="h-[44px]" onClick={() => setAttempt((n) => n + 1)}>
                        다시 불러오기
                      </Button>
                    </div>
                  ) : rooms === null ? (
                    Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-[44px] w-full rounded-lg" />)
                  ) : rooms.length === 0 ? (
                    <p className="py-3 text-[13.5px] text-muted-foreground">맞는 방이 없어요</p>
                  ) : (
                    <ul className="flex flex-col gap-1" aria-label="받는 방">
                      {rooms.map((r) => (
                        <li key={r.id}>
                          <button
                            type="button"
                            data-forward-room={r.id}
                            onClick={() => setRoom(r)}
                            className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg border px-3 text-left text-sm transition-colors hover:bg-muted"
                          >
                            <span className="min-w-0 truncate">{r.name}</span>
                            <span className="shrink-0 text-[11.5px] text-muted-foreground">{KIND_LABEL[r.kind]}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </Step>
            )}
          </StepSheetBody>
          <StepSheetFooter>
            <Button type="button" variant="ghost" className="h-[44px]" onClick={() => onOpenChange(false)}>
              취소
            </Button>
            <Button type="button" data-forward-send className="h-[44px] min-w-24" disabled={!room || busy || !check || "error" in check} onClick={() => void send()}>
              {busy ? <Spinner className="size-4" /> : "전달"}
            </Button>
          </StepSheetFooter>
        </>
      )}
    </StepSheet>
  )
}
