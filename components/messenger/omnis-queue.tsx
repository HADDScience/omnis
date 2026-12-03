"use client"

// 옴니스 방 입력 큐 — 답하는 중에 보낸 글을 입력칸 위에 순서대로 보인다. 서버(lib/agent/queue.ts)가 원본이다.
import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowUp01Icon, Attachment01Icon, Cancel01Icon, PencilEdit01Icon, Tick02Icon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { apiUrl } from "@/lib/base-path"
import { OMNIS_MESSAGE_MAX } from "@/lib/schemas/chat-room"
import type { QueueItem } from "@/lib/agent/queue"
import { mergeQueue } from "@/lib/agent/queue-view"
import { cn } from "@/lib/utils"

/** saving — 서버가 아직 받았다고 하지 않은 글 */
export type ShownQueueItem = QueueItem & { saving?: boolean }
export interface QueueState {
  queue: QueueItem[]
  activeRun: { id: string; status: string } | null
}

export function useOmnisQueue(initial: QueueItem[]) {
  const [items, setItems] = useState<ShownQueueItem[]>(initial)
  const itemsRef = useRef(items)
  useEffect(() => {
    itemsRef.current = items
  }, [items])
  /** 넣기는 하나씩 — 연달아 보낸 글의 순서가 서버에서도 같게 */
  const chain = useRef<Promise<unknown>>(Promise.resolve())

  /** 서버가 준 큐로 갈아 끼운다. 넣는 중인 글은 남긴다 */
  const apply = useCallback((queue: QueueItem[]) => setItems((prev) => mergeQueue(prev, queue)), [])

  /** 넣는다. 받지 못하면 오류를 던진다 — 부른 쪽이 글 · 첨부를 입력칸에 되돌린다 */
  const add = useCallback(
    (roomId: string, item: QueueItem): Promise<QueueState> => {
      setItems((prev) => [...prev, { ...item, saving: true }])
      const job = chain.current.then(async () => {
        const body = JSON.stringify({ content: item.content, clientId: item.clientId, ...(item.files.length ? { fileIds: item.files.map((f) => f.id) } : {}) })
        const post = () => fetch(apiUrl(`/api/agent/rooms/${roomId}/queue`), { method: "POST", headers: { "Content-Type": "application/json" }, body })
        // 응답만 끊겼을 수 있다 — 같은 clientId 라 한 번 더 보내도 두 번 들어가지 않는다
        const res = await post().catch(() => post())
        const data = (await res.json().catch(() => null)) as (QueueState & { error?: string }) | null
        if (!res.ok || !data?.queue) throw new Error(data?.error ?? `보내지 못했습니다 (${res.status})`)
        setItems((prev) => mergeQueue(prev.filter((i) => i.clientId !== item.clientId), data.queue))
        return data
      })
      chain.current = job.catch(() => {})
      return job.catch((err) => {
        setItems((prev) => prev.filter((i) => i.clientId !== item.clientId))
        throw err
      })
    },
    [],
  )

  const edit = useCallback(async (id: string, content: string) => {
    const res = await fetch(apiUrl(`/api/agent/queue/${id}`), { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content }) }).catch(() => null)
    if (res?.ok) setItems((prev) => prev.map((i) => (i.id === id ? { ...i, content } : i)))
    return res?.ok ? null : (((await res?.json().catch(() => null)) as { error?: string } | null)?.error ?? "고치지 못했습니다")
  }, [])

  const remove = useCallback(async (id: string) => {
    const res = await fetch(apiUrl(`/api/agent/queue/${id}`), { method: "DELETE" }).catch(() => null)
    if (res?.ok) setItems((prev) => prev.filter((i) => i.id !== id))
    else toast.error(((await res?.json().catch(() => null)) as { error?: string } | null)?.error ?? "지우지 못했습니다")
  }, [])

  return { items, itemsRef, apply, add, edit, remove }
}

export function QueuePanel({ items, userId, sending, onEdit, onRemove, onSendHeld }: {
  items: ShownQueueItem[]
  userId: string | null | undefined
  sending: boolean
  onEdit: (item: ShownQueueItem, content: string) => Promise<boolean>
  onRemove: (item: ShownQueueItem) => void
  onSendHeld: () => void
}) {
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const [saving, setSaving] = useState(false)
  if (items.length === 0) return null
  const isMine = (i: ShownQueueItem) => !userId || i.author.id === userId
  const held = items.some((i) => isMine(i) && i.heldReason)

  async function save(item: ShownQueueItem) {
    const text = editing?.text.trim() ?? ""
    if (text.length < 2 || text.length > OMNIS_MESSAGE_MAX || saving) return
    setSaving(true)
    if (await onEdit(item, text)) setEditing(null)
    setSaving(false)
  }

  return (
    <div className="px-2.5 pt-1 in-data-[messenger]:px-3 in-data-[messenger]:sm:px-6 max-md:in-data-[messenger]:px-[20px]">
      <div data-omnis-queue className="glass mx-auto w-full max-w-[760px] overflow-hidden rounded-[22px] p-1.5">
        <ul aria-label="보낼 글" className="flex max-h-[min(34vh,260px)] flex-col overflow-y-auto">
          {items.map((item) => {
            const mine = isMine(item)
            const open = editing?.id === item.id
            return (
              <li
                key={item.clientId}
                data-queue-item={item.saving ? "saving" : item.heldReason ? "held" : "waiting"}
                className="flex min-h-11 items-center gap-1 rounded-2xl py-0.5 pr-0.5 pl-3 text-[13px] in-data-[messenger]:text-[15px]"
              >
                {open ? (
                  <textarea
                    autoFocus
                    rows={Math.min(4, editing.text.split("\n").length)}
                    aria-label="보낼 글 고치기"
                    value={editing.text}
                    maxLength={OMNIS_MESSAGE_MAX}
                    onChange={(e) => setEditing({ id: item.id, text: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setEditing(null)
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        void save(item)
                      }
                    }}
                    className="min-w-0 flex-1 resize-none bg-transparent py-2 text-[16px] leading-[22px] outline-none sm:text-[14px]"
                  />
                ) : (
                  <span className={cn("min-w-0 flex-1", item.saving && "opacity-60")}>
                    {!mine && <span className="mr-1.5 text-muted-foreground">{item.author.name}</span>}
                    <span className="line-clamp-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{item.content}</span>
                    {item.files.length > 0 && (
                      <span className="flex items-center gap-1 text-[12px] text-muted-foreground in-data-[messenger]:text-[13px]">
                        <HugeiconsIcon icon={Attachment01Icon} size={12} aria-hidden className="shrink-0" />
                        <span className="truncate">{item.files.map((f) => f.name).join(" · ")}</span>
                      </span>
                    )}
                  </span>
                )}
                {item.saving ? (
                  <Spinner className="mr-2 size-3.5" />
                ) : mine ? (
                  <>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="touch-target size-9 shrink-0 rounded-full"
                      aria-label={open ? "고친 글 저장" : "보낼 글 고치기"}
                      disabled={saving || (open && editing.text.trim().length < 2)}
                      onClick={() => (open ? void save(item) : setEditing({ id: item.id, text: item.content }))}
                    >
                      <HugeiconsIcon icon={open ? Tick02Icon : PencilEdit01Icon} size={16} aria-hidden />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="touch-target size-9 shrink-0 rounded-full"
                      aria-label={open ? "고치기 취소" : "보낼 글 지우기"}
                      onClick={() => (open ? setEditing(null) : onRemove(item))}
                    >
                      <HugeiconsIcon icon={Cancel01Icon} size={16} aria-hidden />
                    </Button>
                  </>
                ) : null}
              </li>
            )
          })}
        </ul>
        {held && (
          <div className="flex justify-end p-1">
            <Button size="sm" className="touch-target gap-1 rounded-full in-data-[messenger]:h-10 in-data-[messenger]:px-4" data-queue-send disabled={sending} onClick={onSendHeld}>
              {sending ? <Spinner className="size-3.5" /> : <HugeiconsIcon icon={ArrowUp01Icon} size={15} aria-hidden />}
              보내기
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
