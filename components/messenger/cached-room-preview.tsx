"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { usePathname } from "next/navigation"
import { HugeiconsIcon } from "@hugeicons/react"
import { PlusSignIcon } from "@hugeicons/core-free-icons"
import { toast } from "sonner"
import { RoomComposer } from "@/components/chat/room-composer"
import { Skeleton } from "@/components/ui/skeleton"
import { RoomLoadingBar } from "./room-loading-bar"
import { MyMessage, OmnisMessage, PeerMessage } from "./omnis-room"
import type { OmnisRoomMessage } from "@/lib/omnis-room"
import { roomKeyFromPath } from "@/lib/chat-list"
import { LIST_CACHE_KEY, readCache } from "@/lib/chat-cache"
import { readSnapshot, type SnapshotLine } from "@/lib/room-snapshot"
import { peekHandoff, queuedIsFresh, rememberedRoom, roomFromList, writeHandoff } from "@/lib/chat-entry"
import { tidyBody } from "@/lib/chat-layout"
import { kakaoMissingAttachment, missingAttachmentRest } from "@/lib/kakao-placeholder"
import { MissingAttachmentInline } from "@/components/chat/missing-attachment"
import { RobotText } from "@/components/chat/robot-text"
import { E2E_ATTACH, IS_DEMO } from "@/lib/demo"
import type { RoomList, RoomListItem } from "@/lib/chat-rooms"
import { cn } from "@/lib/utils"
import { useChatUserId, useRoomSurfaceReady } from "./messenger-context"
import { useChatDraft } from "@/hooks/use-chat-draft"
import { RoomHeader } from "./room-header"
import { RoomSkeleton } from "./room-skeleton"

/**
 * 방을 여는 동안(loading.tsx) — 머리 · 입력창은 바로 쓸 수 있게 그리고, 글 칸만 불러오는 중이다(2026-10-30 작업지시자).
 *
 * - 머리: 목록이 받아 둔 방 이름(lib/chat-entry.ts rememberedRoom → 기기 저장 목록)
 * - 글 칸: 기기에 저장해 둔 최근 글이 있으면 그것을 바로, 없으면 스켈레톤(stale-while-revalidate). 저장 범위: lib/chat-cache.ts
 * - 입력창: 진짜 입력칸이다. 쓴 글 · 커서 · 포커스 · 눌러 둔 보내기를 맡겨 두면 방 화면 입력창이 이어받는다(useComposerHandoff)
 *
 * 서버 화면이 오면 이것을 통째로 갈아 끼운다.
 */
export function CachedRoomPreview({ roomKey, overlay = false }: { roomKey?: string; overlay?: boolean } = {}) {
  const pathname = usePathname()
  // 셸이 그릴 때(방을 누른 순간 · 주소가 바뀌기 전)는 누른 방 키를 받는다. loading.tsx 는 주소에서 안다
  const key = roomKey ?? roomKeyFromPath(pathname)
  if (!key) return <RoomSkeleton />
  // 방을 옮기면 새로 시작한다 — 앞 방에 쓰던 글 · 받은 저장분이 다음 방에 남지 않게
  return <RoomEntry key={key} roomKey={key} overlay={overlay} />
}

type ComposerKind = "omnis" | "task" | "company" | "people" | "unknown"

function composerKind(room: RoomListItem | null, roomKey: string): ComposerKind {
  if (roomKey.startsWith("task:")) return "task"
  if (!room) return "unknown"
  if (room.kind === "OMNIS_DM") return "omnis"
  if (room.kind === "COMPANY") return "company"
  return "people"
}

/** 방 화면 입력창과 같은 문구 — 갈아 끼울 때 글자가 바뀌지 않게(omnis-room Composer · chat-panel · thread-composer) */
const PLACEHOLDER: Record<ComposerKind, string> = {
  omnis: "옴니스에게 물어보세요",
  task: "답장 · @ 사람 · # 업무",
  company: "메시지 입력...  / 명령 · @ 사람 · # 업무",
  people: "메시지 입력...  @ 사람",
  unknown: "메시지 입력",
}

/** overlay: 셸이 누른 순간 덮어 그린 것. 아니면 loading.tsx — 그려지면 셸의 덮개를 걷게 알린다 */
function RoomEntry({ roomKey, overlay }: { roomKey: string; overlay: boolean }) {
  const userId = useChatUserId()
  const surfaceReady = useRoomSurfaceReady()
  useLayoutEffect(() => {
    if (!overlay) surfaceReady(roomKey)
  }, [overlay, roomKey, surfaceReady])
  const [room, setRoom] = useState<RoomListItem | null>(() => rememberedRoom(roomKey))
  const [cached, setCached] = useState<SnapshotLine[] | null>(null)
  /** 보내기를 눌러 둔 글 — 방 화면이 오면 그쪽이 보낸다. 그때까지 내 말풍선으로 옅게.
   *  셸이 먼저 그린 입장 화면에서 눌렀으면 loading.tsx 로 갈아 끼워진 뒤에도 이어 보인다 */
  const [queued, setQueued] = useState<string | null>(() => {
    const h = peekHandoff(roomKey)
    return h && queuedIsFresh(h, Date.now()) ? h.queued : null
  })

  useEffect(() => {
    if (!userId) return
    let alive = true
    void readSnapshot<SnapshotLine>(userId, roomKey).then((s) => {
      // 전사 · 사람 방의 저장본은 글 그대로라 내 글 표시가 없고 지운 글 자리 · 업무 카드 표식도 있다
      const lines = s?.messages
        .filter((m) => !m.deletedAt && !m.content.startsWith("__"))
        .map((m) => ({ ...m, mine: m.mine ?? m.author.id === userId }))
      if (alive && lines?.length) setCached(lines)
    })
    // 목록을 아직 못 받았으면(새로고침 직후 방 주소로 바로 들어옴) 기기에 저장한 목록에서 이름을 찾는다
    if (!room) {
      void readCache<RoomList>(userId, LIST_CACHE_KEY).then((list) => {
        const hit = roomFromList(list, roomKey)
        if (alive && hit) setRoom(hit)
      })
    }
    return () => {
      alive = false
    }
    // room 은 처음 한 번만 본다 — 찾은 뒤 다시 읽을 까닭이 없다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomKey, userId])

  const kind = composerKind(room, roomKey)

  // 전사 · 사람 · 옴니스 방은 폰에서 머리 · 입력창이 글 위에 뜨는 유리다 — 방 화면과 같은 모양으로 연다(업무방은 예전 그대로)
  const chrome = kind === "omnis" || kind === "company" || kind === "people"
  const loading = cached ? "새 글을 받는 중" : "대화를 불러오는 중"
  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", chrome && "relative")} data-room-entry data-chat-room-chrome={chrome ? "" : undefined}>
      <RoomHeader
        roomKey={roomKey}
        capsule={chrome}
        title={
          room ? (
            <>
              {room.kind === "TASK" && <span className="mr-0.5 text-muted-foreground">#</span>}
              {room.name}
            </>
          ) : (
            <Skeleton className="h-5 w-44" />
          )
        }
      />
      <div className="relative flex min-h-0 flex-1 flex-col" aria-busy aria-label={loading}>
        {/* 불러오는 동안에도 배치 · 글은 평소와 같다. 표시는 머리 아래 2px 띠뿐 — 글을 덮지 않는다 */}
        <RoomLoadingBar label={`${loading}…`} />
        {cached ? (
          kind === "omnis" ? <CachedOmnis messages={cached} roomKey={roomKey} /> : <CachedMessages messages={cached} chrome={chrome} />
        ) : (
          <MessageSkeleton chrome={chrome} />
        )}
        {queued && (
          <div className="mx-auto flex w-full max-w-[760px] shrink-0 justify-end px-4 pb-3 sm:px-6" data-queued-message>
            <div className="max-w-[85%] whitespace-pre-wrap break-keep rounded-[24px] rounded-br-lg bg-primary/10 px-[18px] py-3 text-[17px] leading-[1.6] opacity-60 [overflow-wrap:anywhere]">
              {queued}
            </div>
          </div>
        )}
      </div>
      <div
        data-room-composer-chrome
        className={cn(
          "shrink-0",
          chrome &&
            "max-md:in-data-[messenger]:room-edge-bottom max-md:in-data-[messenger]:absolute max-md:in-data-[messenger]:inset-x-0 max-md:in-data-[messenger]:bottom-0 max-md:in-data-[messenger]:z-[2] max-md:in-data-[messenger]:pb-[var(--nav-offset-bottom)] max-md:in-data-[messenger]:[&_[data-composer]]:bg-transparent max-md:in-data-[messenger]:[&_[data-composer]]:border-t-0",
        )}
      >
        <EntryComposer roomKey={roomKey} kind={kind} queued={queued} onQueue={setQueued} />
      </div>
    </div>
  )
}

/**
 * 옴니스 방의 저장본 — 방 화면(omnis-room.tsx)과 같은 부품 · 같은 여백으로 그린다. 글을 접거나(예전 6줄) 흐리게 하지 않는다.
 * 각주 · 파일은 저장본에 함께 둔 것(omnis-room 의 writeSnapshot)으로, 옛 저장본에는 없어 번호만 보인다
 */
function CachedOmnis({ messages, roomKey }: { messages: SnapshotLine[]; roomKey: string }) {
  const userId = useChatUserId()
  const roomId = roomKey.startsWith("room:") ? roomKey.slice(5) : null
  const ref = useRef<HTMLDivElement>(null)
  // 방 화면처럼 맨 아래(최근 글)부터 보인다
  useLayoutEffect(() => {
    const el = ref.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages])
  return (
    <div
      ref={ref}
      data-cached-preview
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none] max-md:in-data-[messenger]:scroll-pt-[56px]"
    >
      <div className="mx-auto flex w-full max-w-[760px] flex-col px-3 py-4 sm:px-6 in-data-[messenger]:px-4 in-data-[messenger]:py-5 max-md:in-data-[messenger]:pt-[calc(56px+8px)] max-md:in-data-[messenger]:pb-[calc(var(--room-bottom-h,150px)+12px)]">
        <div role="log" aria-label="옴니스와의 대화" className="flex flex-col">
          {messages.map((m) => {
            const message: OmnisRoomMessage = {
              id: m.id,
              content: m.content,
              createdAt: m.createdAt,
              fromOmnis: !!m.fromOmnis,
              sources: (m.sources ?? []) as OmnisRoomMessage["sources"],
              files: (m.files ?? undefined) as OmnisRoomMessage["files"],
              author: m.author,
            }
            if (m.fromOmnis) return <OmnisMessage key={m.id} message={message} fresh={false} tools={[]} actions={{ roomId, anchor: false }} />
            if (!m.mine && m.author.id !== "me" && m.author.id !== userId)
              return <PeerMessage key={m.id} name={m.author.name} content={m.content} iso={m.createdAt} files={message.files} />
            return <MyMessage key={m.id} content={m.content} iso={m.createdAt} files={message.files} />
          })}
        </div>
      </div>
    </div>
  )
}

function CachedMessages({ messages, chrome }: { messages: SnapshotLine[]; chrome: boolean }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-end overflow-hidden" data-cached-preview>
      <div
        className={cn(
          "mx-auto flex w-full max-w-[760px] flex-col gap-3 px-4 py-4 sm:px-6",
          chrome && "max-md:in-data-[messenger]:pt-[calc(56px+8px)] max-md:in-data-[messenger]:pb-[calc(var(--room-bottom-h,90px)+8px)]",
        )}
      >
        {messages.slice(-12).map((m) => {
          const missing = kakaoMissingAttachment(m)
          return (
          <div key={m.id} className={cn("flex flex-col gap-0.5", m.mine ? "items-end" : "items-start")}>
            {!m.mine && <span className="px-1 text-[13.5px] text-muted-foreground">{m.author.name}</span>}
            <div
              className={cn(
                "max-w-[85%] whitespace-pre-wrap break-keep rounded-[24px] px-[18px] py-3 text-[17px] leading-[1.6] [overflow-wrap:anywhere]",
                m.mine ? "rounded-br-lg bg-primary/10" : m.fromOmnis ? "px-0" : "rounded-bl-lg border bg-card",
              )}
            >
              {missing ? (
                <>
                  {missingAttachmentRest(missing) && <span className="block">{missingAttachmentRest(missing)}</span>}
                  <MissingAttachmentInline attachment={missing} />
                </>
              ) : (
                // 옴니스 시스템 글의 🤖 표식은 아이콘으로(lib/robot-mark.ts)
                <RobotText text={tidyBody(m.content)} />
              )}
            </div>
          </div>
          )
        })}
      </div>
    </div>
  )
}

/** 저장분이 없을 때 — RoomSkeleton 의 글 칸과 같은 모양 */
function MessageSkeleton({ chrome }: { chrome: boolean }) {
  return (
    <div className={cn("mx-auto flex w-full max-w-[760px] flex-1 flex-col gap-6 px-4 py-4 sm:px-6", chrome && "max-md:in-data-[messenger]:pt-[calc(56px+8px)]")} aria-hidden>
      <Skeleton className="ml-auto h-12 w-1/2 rounded-3xl" />
      <div className="flex gap-3">
        <Skeleton className="size-9 shrink-0 rounded-full" />
        <div className="flex flex-1 flex-col gap-2.5">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-32 w-full rounded-xl" />
        </div>
      </div>
      <Skeleton className="ml-auto h-12 w-1/3 rounded-3xl" />
    </div>
  )
}

/**
 * 방이 오기 전의 입력창 — 방 화면과 같은 공통 입력창(room-composer.tsx)이라 갈아 끼워도 칸이 밀리지 않는다.
 * + 메뉴(첨부 · 명령)는 방 화면에서 연다 — 여기서는 자리만 그린다.
 */
function EntryComposer({
  roomKey,
  kind,
  queued,
  onQueue,
}: {
  roomKey: string
  kind: ComposerKind
  queued: string | null
  onQueue: (text: string) => void
}) {
  // 셸이 먼저 그린 입장 화면 → loading.tsx 로 갈아 끼울 때 쓰던 글 · 포커스를 잇는다(같은 맡김 칸을 쓴다)
  const [value, setValue] = useState(() => peekHandoff(roomKey)?.text ?? "")
  const ref = useRef<HTMLTextAreaElement>(null)
  // 방이 오기 전에도 저장해 둔 글을 보인다(lib/chat-draft.ts) — 방 화면 입력창도 같은 초안을 되살린다
  useChatDraft(roomKey, value, setValue)
  useLayoutEffect(() => {
    const h = peekHandoff(roomKey)
    if (!h?.focused) return
    ref.current?.focus({ preventScroll: true })
    ref.current?.setSelectionRange(h.caret, h.caret)
  }, [roomKey])
  /** 갈아 끼우는 중 — 입력칸이 빠지며 나는 blur 를 「포커스를 놓았다」 로 적지 않는다 */
  const leaving = useRef(false)
  useLayoutEffect(
    () => () => {
      leaving.current = true
    },
    [],
  )

  const omnis = kind === "omnis"
  // 옴니스는 2자 이상(omnis-room send 와 같은 규칙) — 그보다 짧으면 보내기 단추가 꺼진다
  const minLength = omnis ? 2 : 1
  const canSend = queued === null && value.trim().length >= minLength

  function change(next: string, caret: number) {
    setValue(next)
    writeHandoff(roomKey, { text: next, caret })
  }

  function send() {
    const text = value.trim()
    if (!canSend) {
      if (queued !== null) toast("방을 여는 중이에요 — 열리면 먼저 쓴 글부터 보냅니다")
      return
    }
    setValue("")
    writeHandoff(roomKey, { text: "", caret: 0, queued: text, queuedAt: Date.now() })
    onQueue(text)
  }

  return (
    <RoomComposer
      textareaRef={ref}
      value={value}
      onChange={change}
      onSend={send}
      // 눌러 둔 글이 있거나 짧아도 Enter 는 send 까지 간다 — 거기서 「방을 여는 중」 을 알린다
      canSend={canSend || queued !== null}
      busy={queued !== null}
      accent={omnis}
      longPlaceholder={!omnis}
      ariaLabel={omnis ? "옴니스에게 보낼 글" : "메시지 입력"}
      placeholder={PLACEHOLDER[kind]}
      // 방 화면 입력창의 자리와 같게 — 메뉴는 방 화면에서 연다(옴니스는 데모에 ＋ 가 없다)
      plus={
        omnis && IS_DEMO && !E2E_ATTACH ? undefined : (
          <span aria-hidden className="flex size-[48px] max-md:size-[44px] shrink-0 items-center justify-center rounded-full text-muted-foreground/50">
            <HugeiconsIcon icon={PlusSignIcon} size={26} />
          </span>
        )
      }
      // 옴니스 방은 보내기 앞에 모델 · 컨텍스트 원(32px) 자리 — 방 화면과 같은 입력칸 폭이라 갈아 끼울 때 글자가 밀리지 않는다
      beforeSend={omnis ? <span aria-hidden className="mr-1 size-8 shrink-0 self-center" /> : undefined}
      hint={omnis ? "Enter 보내기 · Shift+Enter 줄바꿈 · 쓰기는 확인 카드를 거칩니다" : "Enter 보내기 · Shift+Enter 줄바꿈"}
      textareaProps={{
        onSelect: (e) => writeHandoff(roomKey, { caret: e.currentTarget.selectionStart }),
        onFocus: () => writeHandoff(roomKey, { focused: true }),
        onBlur: (e) => {
          // 다음 화면 입력칸으로 포커스를 넘긴 것(relatedTarget 이 입력칸)은 놓은 것이 아니다
          if (!leaving.current && !(e.relatedTarget instanceof HTMLTextAreaElement)) writeHandoff(roomKey, { focused: false })
        },
        "data-entry-composer": true,
      }}
    />
  )
}
