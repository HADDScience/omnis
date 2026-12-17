"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowLeft01Icon } from "@hugeicons/core-free-icons"
import { MessageList } from "@/components/chat/message-list"
import { ChatPhotoViewer } from "@/components/photo-viewer/chat-photo-viewer"
import { BrandLoader } from "@/components/brand/brand-loader"
import { apiUrl } from "@/lib/base-path"
import { shuffledCandidates, toListMessages, type ReviewDeckCard } from "@/lib/today-sheet/deck"
import type { ConversationPage } from "@/lib/today-sheet/types"
import { cn } from "@/lib/utils"
import { ReviewAlts } from "./today-cards"
import { useTodaySheet } from "./today-sheet-context"

type Raw = ConversationPage["messages"][number]

/**
 * 대화 보기 — 그 방의 실제 대화를 읽기 전용으로(GET /api/today-sheet/conversation, 계약 api.md). 물어보는 글로 내려가 강조하고,
 * 위아래로 굴리면 커서로 더 불러온다. 말풍선은 방 화면 것(MessageList)을 그대로 쓴다.
 * 고르기 단추는 아래에 떠 있다 — 대화를 보다가 바로 고른다. 답하기 · 고치기 · 지우기는 없다(ux-rules 18: 읽기 전용은 버튼을 그리지 않는다)
 */
export function TodayChatPeek({
  card,
  me,
  onBack,
  head,
  dock = true,
}: {
  card: ReviewDeckCard
  me: string
  onBack?: () => void
  /** 머리 줄 오른쪽(PC 의 나란히 · 겹쳐) */
  head?: React.ReactNode
  /** 아래 고르기 독 — PC 나란히에서는 옆 카드에 같은 단추가 있어 끈다 */
  dock?: boolean
}) {
  const s = useTodaySheet()!
  const roomId = card.card.roomId
  const target = card.messages[0].messageId
  const [raw, setRaw] = useState<Raw[]>([])
  const [failed, setFailed] = useState(false)
  const [up, setUp] = useState<{ cursor: string | null; loading: boolean }>({ cursor: null, loading: false })
  const [down, setDown] = useState<{ cursor: string | null; loading: boolean }>({ cursor: null, loading: false })
  const [highlight, setHighlight] = useState<{ id: string; n: number } | null>(null)
  const messages = useMemo(() => toListMessages(raw), [raw])
  const ref = useRef(raw)
  useEffect(() => {
    ref.current = raw
  }, [raw])

  const load = useCallback(
    (q: Record<string, string>) =>
      fetch(apiUrl(`/api/today-sheet/conversation?${new URLSearchParams({ roomId, limit: "30", ...q })}`))
        .then((r) => (r.ok ? (r.json() as Promise<ConversationPage>) : null))
        .catch(() => null),
    [roomId],
  )

  const around = useCallback(
    async (id: string) => {
      const d = await load({ around: id })
      if (!d) return setFailed(true)
      setRaw(d.messages)
      setUp({ cursor: d.before, loading: false })
      setDown({ cursor: d.after, loading: false })
      setHighlight((h) => ({ id, n: (h?.n ?? 0) + 1 }))
    },
    [load],
  )

  useEffect(() => {
    void around(target)
  }, [around, target])

  const page = useCallback(
    async (dir: "before" | "after") => {
      const st = dir === "before" ? up : down
      if (st.loading || !st.cursor) return
      const set = dir === "before" ? setUp : setDown
      set((x) => ({ ...x, loading: true }))
      const d = await load({ [dir]: st.cursor })
      if (!d) return set((x) => ({ ...x, loading: false }))
      setRaw((prev) => {
        const ids = new Set(prev.map((m) => m.id))
        const fresh = d.messages.filter((m) => !ids.has(m.id))
        return dir === "before" ? [...fresh, ...prev] : [...prev, ...fresh]
      })
      set({ cursor: dir === "before" ? d.before : d.after, loading: false })
    },
    [load, up, down],
  )

  const goTo = useCallback(
    (id: string) => {
      if (ref.current.some((m) => m.id === id)) setHighlight((h) => ({ id, n: (h?.n ?? 0) + 1 }))
      else void around(id)
    },
    [around],
  )

  const picked = s.progress.picked[card.id]
  return (
    <div data-today-chat className="flex h-full min-h-0 flex-col bg-background/60">
      <div className="flex h-12 shrink-0 items-center gap-1 border-b px-2">
        {onBack && (
          <button type="button" onClick={onBack} aria-label="카드로 돌아가기" className="grid size-10 place-items-center rounded-full hover:bg-muted">
            <HugeiconsIcon icon={ArrowLeft01Icon} size={20} aria-hidden />
          </button>
        )}
        <b className="min-w-0 flex-1 truncate px-1 text-[15px]">{card.card.roomName}</b>
        {head}
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        {failed ? (
          <p className="p-6 text-center text-[13px] text-muted-foreground">대화를 불러오지 못했어요</p>
        ) : messages.length === 0 ? (
          <div className="grid h-full place-items-center">
            <BrandLoader className="h-5 w-5" size={24} />
          </div>
        ) : (
          <ChatPhotoViewer roomId={roomId} messages={messages} currentUserId={me} onGoToMessage={goTo} onDelete={async () => {}} onNeedMessage={goTo}>
            <MessageList
              messages={messages}
              currentUserId={me}
              onLoadOlder={() => void page("before")}
              hasMoreOlder={!!up.cursor}
              loadingOlder={up.loading}
              onLoadNewer={() => void page("after")}
              hasMoreNewer={!!down.cursor}
              loadingNewer={down.loading}
              highlight={highlight}
              jumped={!!down.cursor}
              onGoToReply={(r) => goTo(r.id)}
            />
          </ChatPhotoViewer>
        )}
      </div>
      {dock && (
      <div data-today-dock className="glass shrink-0 border-t px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {picked ? (
          <p className="py-1.5 text-center text-[13.5px] font-semibold">{picked}</p>
        ) : (
          <>
            <div className="flex gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none]">
              {shuffledCandidates(card.card.id, card.card.candidates).map((c) => (
                <button
                  key={c.taskId}
                  type="button"
                  onClick={() => void s.pick(card, { taskId: c.taskId }, c.title)}
                  className={cn(
                    "inline-flex min-h-[40px] max-w-[220px] shrink-0 items-center truncate rounded-full border bg-background px-3.5 text-[13.5px] font-semibold",
                    "hover:border-[color-mix(in_srgb,var(--acc)_45%,var(--border))]",
                  )}
                >
                  <span className="truncate">{c.title}</span>
                </button>
              ))}
            </div>
            <ReviewAlts card={card} compact />
          </>
        )}
      </div>
      )}
    </div>
  )
}
