"use client"

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { usePathname, useRouter } from "next/navigation"
import { HugeiconsIcon } from "@hugeicons/react"
import { BubbleChatIcon, Mail01Icon, Tick02Icon } from "@hugeicons/core-free-icons"
import { apiUrl } from "@/lib/base-path"
import { cn } from "@/lib/utils"
import { useVisibleInterval } from "@/hooks/use-visible-interval"
import {
  MAIL_SEEN_EVENT,
  chatUnread,
  mailSeenKey,
  mailUnread,
  readStore,
  sideFor,
  sideKey,
  writeStore,
  type Side,
} from "@/lib/chat-mail-side"
import { useCurrentUser } from "./current-user"

export const SIDE_ICON = { chat: BubbleChatIcon, mail: Mail01Icon } as const
export const SIDE_LABEL = { chat: "채팅", mail: "메일" } as const
export const SIDE_HREF = { chat: "/chat", mail: "/mail" } as const

/** 안 보이는 쪽의 새 소식을 보는 간격 — 메일은 서버가 2분이 지났을 때만 웍스에서 더 가져온다 */
const POLL_MS = 60_000

export interface ChatMailSide {
  /** 메일을 쓸 수 있는 사람(직원)인가 — 아니면 칸은 늘 「채팅」 이다 */
  enabled: boolean
  side: Side
  /** 쪽마다 안 읽은 것이 있는가. 보고 있는 쪽은 늘 false */
  unread: Record<Side, boolean>
  /** 고른 쪽을 기억한다(이동은 부른 쪽이 한다) */
  remember: (side: Side) => void
}

/**
 * nav 「채팅」 칸의 쪽. 채팅 · 메일 화면에서는 주소가 정하고(화면 안 전환 단추와 늘 같다), 다른 화면에서는 마지막으로 고른 쪽.
 * 안 보이는 쪽만 1분마다 새 소식을 본다 — 채팅은 방 목록의 안 읽은 수, 메일은 받은편지함 최근 날짜 > 이 기기에서 본 날짜.
 */
export function useChatMailSide(): ChatMailSide {
  const pathname = usePathname()
  const { intern, userId, mail } = useCurrentUser()
  const enabled = mail && !intern && !!userId
  const [stored, setStored] = useState<string | null>(null)
  useEffect(() => {
    if (enabled) setStored(readStore(sideKey(userId!)))
  }, [enabled, userId])
  const side: Side = enabled ? sideFor(pathname, stored) : "chat"

  // 채팅 · 메일 화면에 들어가면(화면 안 전환 단추로 가도) 그쪽을 기억한다
  const routeSide = pathname === "/mail" || pathname.startsWith("/mail/") ? "mail" : pathname === "/chat" || pathname.startsWith("/chat/") ? "chat" : null
  useEffect(() => {
    if (!enabled || !routeSide) return
    writeStore(sideKey(userId!), routeSide)
    setStored(routeSide)
  }, [enabled, userId, routeSide])

  const remember = useCallback(
    (s: Side) => {
      if (!enabled) return
      writeStore(sideKey(userId!), s)
      setStored(s)
    },
    [enabled, userId],
  )

  const [chatDot, setChatDot] = useState(false)
  const [mailLatest, setMailLatest] = useState<string | null>(null)
  const [mailSeen, setMailSeen] = useState<string | null>(null)
  const hidden: Side = side === "chat" ? "mail" : "chat"

  const poll = useCallback(async () => {
    if (!enabled) return
    try {
      if (hidden === "chat") {
        const res = await fetch(apiUrl("/api/chat/rooms"), { cache: "no-store" })
        if (!res.ok) return
        type R = { unread: number; muted?: boolean }
        const body = (await res.json()) as { omnis?: R[]; company?: R[]; tasks?: R[]; groups?: R[] }
        setChatDot(chatUnread([...(body.omnis ?? []), ...(body.company ?? []), ...(body.tasks ?? []), ...(body.groups ?? [])]))
      } else {
        const res = await fetch(apiUrl("/api/mail/unread"), { cache: "no-store" })
        if (!res.ok) return
        const { latestAt } = (await res.json()) as { latestAt: string | null }
        const key = mailSeenKey(userId!)
        // 처음 보는 기기 — 지금까지 온 것은 본 것으로 둔다(점이 처음부터 켜져 있지 않게)
        if (latestAt && !readStore(key)) writeStore(key, latestAt)
        setMailSeen(readStore(key))
        setMailLatest(latestAt)
      }
    } catch {
      // 오프라인 등 — 다음 차례에 다시 본다
    }
  }, [enabled, hidden, userId])

  useEffect(() => {
    void poll()
  }, [poll])
  useVisibleInterval(() => void poll(), POLL_MS, enabled)

  useEffect(() => {
    if (!enabled) return
    const onSeen = () => setMailSeen(readStore(mailSeenKey(userId!)))
    window.addEventListener(MAIL_SEEN_EVENT, onSeen)
    return () => window.removeEventListener(MAIL_SEEN_EVENT, onSeen)
  }, [enabled, userId])

  return {
    enabled,
    side,
    unread: {
      chat: hidden === "chat" && chatDot,
      mail: hidden === "mail" && mailUnread(mailLatest, mailSeen),
    },
    remember,
  }
}

/** 칸 아이콘 오른쪽 위의 작은 점 — 안 보이는 쪽에 안 읽은 것이 있을 때 */
export function UnreadDot({ className }: { className?: string }) {
  return <span data-nav-unread-dot aria-hidden className={cn("absolute -top-0.5 -right-1 size-2 rounded-full bg-primary ring-2 ring-background", className)} />
}

/**
 * 채팅 ↔ 메일 고르기 — nav 칸 위(폰) · 아래(PC)에 뜨는 작은 유리 메뉴. 바깥을 누르거나 Esc 면 닫힌다.
 * 메일을 연결하지 않았어도 고를 수 있다 — /mail 이 연결 화면을 연다.
 */
export function ChatMailMenu({
  anchor,
  placement,
  state,
  onClose,
  onPick,
}: {
  anchor: HTMLElement
  placement: "above" | "below"
  state: ChatMailSide
  onClose: () => void
  /** 고른 쪽과 갈 주소 — nav 의 누른 표시(pending)를 켜는 데 쓴다 */
  onPick: (side: Side, href: string) => void
}) {
  const router = useRouter()
  const pathname = usePathname()
  const menu = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number } | null>(null)

  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect()
    const width = 168
    const left = Math.min(Math.max(8, r.left + r.width / 2 - width / 2), window.innerWidth - width - 8)
    setPos(placement === "above" ? { left, bottom: window.innerHeight - r.top + 8 } : { left, top: r.bottom + 8 })
  }, [anchor, placement])

  useEffect(() => {
    menu.current?.querySelector<HTMLElement>("[aria-checked='true']")?.focus()
    const down = (e: PointerEvent) => {
      if (menu.current?.contains(e.target as Node) || anchor.contains(e.target as Node)) return
      onClose()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose()
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault()
        const items = Array.from(menu.current?.querySelectorAll<HTMLElement>("[role=menuitemradio]") ?? [])
        const i = items.indexOf(document.activeElement as HTMLElement)
        items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus()
      }
    }
    document.addEventListener("pointerdown", down, true)
    document.addEventListener("keydown", key)
    return () => {
      document.removeEventListener("pointerdown", down, true)
      document.removeEventListener("keydown", key)
    }
  }, [anchor, onClose])

  const pick = (s: Side) => {
    state.remember(s)
    onClose()
    const href = SIDE_HREF[s]
    if (pathname === href) return
    onPick(s, href)
    router.push(href)
  }

  if (!pos) return null
  return createPortal(
    <div
      ref={menu}
      role="menu"
      aria-label="채팅 · 메일"
      data-chat-mail-menu
      style={{ left: pos.left, top: pos.top, bottom: pos.bottom, zIndex: "calc(var(--z-nav) + 1)" }}
      className="glass fixed flex w-[168px] flex-col gap-0.5 rounded-2xl p-1 shadow-lg"
    >
      {(["chat", "mail"] as const).map((s) => (
        <button
          key={s}
          type="button"
          role="menuitemradio"
          aria-checked={state.side === s}
          data-chat-mail-pick={s}
          onClick={() => pick(s)}
          className={cn(
            "flex h-11 items-center gap-2.5 rounded-xl px-3 text-[14px] outline-none transition-colors hover:bg-foreground/[0.06] focus-visible:bg-foreground/[0.06]",
            state.side === s && "font-semibold",
          )}
        >
          <span className="relative flex">
            <HugeiconsIcon icon={SIDE_ICON[s]} size={18} aria-hidden />
            {state.unread[s] && <UnreadDot />}
          </span>
          <span className="flex-1 text-left">{SIDE_LABEL[s]}</span>
          {state.side === s && <HugeiconsIcon icon={Tick02Icon} size={16} aria-hidden className="text-primary" />}
        </button>
      ))}
    </div>,
    document.body,
  )
}
