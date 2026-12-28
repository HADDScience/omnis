"use client"

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Archive02Icon,
  ArrowLeft01Icon,
  ArrowDown01Icon,
  ArrowLeftDoubleIcon,
  ArrowRightDoubleIcon,
  BubbleChatIcon,
  Calendar03Icon,
  Task01Icon,
} from "@hugeicons/core-free-icons"
import { AnimatePresence, LayoutGroup, MotionConfig, motion } from "motion/react"
import { LinkPendingMark } from "@/components/ui/pending-link"
import { PRESS_SCALE, SPRING, SWAP } from "@/lib/motion-springs"
import { tapHaptic } from "@/lib/haptics"
import { cn } from "@/lib/utils"
import { useKeyboardOpen } from "@/hooks/use-keyboard-open"
import { useMediaQuery } from "@/hooks/use-media-query"
import { MeAvatarLink, useCurrentUser } from "./current-user"
import { INTERN_NAV_TABS } from "@/lib/access/intern-policy"
import { useRightPanel } from "./right-panel-context"
import { NotificationBell } from "./notification-bell"
import { chatTabHref } from "@/lib/panel-chat-rules"
import { apiUrl } from "@/lib/base-path"
import { PENDING_HIGHLIGHT_MS, STUCK_RESCUE_MS, rescueAction, rscFailureMessage } from "@/lib/nav-rescue"
import { flushQueuedReports, reportNavFailure } from "@/lib/report-client-error"
import { markStalled, noteRscFailure, resetStall, routerStalled, setNavStatus } from "@/lib/nav-status"
import { activeArchiveKey } from "@/lib/archive-tabs"
import { useArchiveEntry, useArchiveSlots } from "@/hooks/use-archive-slots"
import { ArchiveTabs, NavPill } from "./archive-tab-bar"
import { useNavCollapse } from "./nav-collapse"
import { ChatMailMenu, SIDE_HREF, SIDE_ICON, SIDE_LABEL, UnreadDot, useChatMailSide, type ChatMailSide } from "./chat-mail-nav"
import { atSideRoot } from "@/lib/chat-mail-side"
import { taskDetailId } from "@/lib/task-back"
import { markTaskBack, useTaskBackHref, useTaskOriginTracker } from "@/hooks/use-task-back"

/** 폰에서 이만큼 누르고 있으면 채팅 · 메일 메뉴 */
const LONG_PRESS_MS = 450

/**
 * 채팅 화면(홈)이 들어오기 전에는 채팅 탭이 오른쪽 채팅 패널을 열었다 — 「전체」 팀 채팅이 거기 있다.
 * 메신저(/chat, mydocs/plans/2026-10-28-omnis-messenger-agent.md 2단계)가 들어와 이제 탭은 그 화면으로 간다.
 */
const CHAT_HOME_READY = true

/** nav 가 상단으로 올라가는 폭. Tailwind md 와 globals.css 의 --nav-offset-* 기준과 같다 */
export const NAV_DESKTOP_QUERY = "(min-width: 768px)"

type Tab = {
  key: string
  href: string
  label: string
  /** 이 경로들 아래에 있으면 이 탭이 켜진다 */
  match: readonly string[]
  /** 탭 안내(온보딩 투어)가 찾는 표식 */
  onboarding?: string
}

/** 탭 정의는 여기 한 곳 — 사이드바의 메뉴 목록을 대신한다. 마이(계정·설정)는 탭이 아니라 아바타(MeAvatarLink)다. */
const TABS: readonly Tab[] = [
  // `/` 는 /chat 으로 보내기만 한다(app/page.tsx 는 셸 밖 랜딩) — 누를 때마다 한 번 더 돌지 않게 /chat 으로 바로 간다.
  // 방 주소(/chat/[roomId] · /chat/task/[taskId] · /chat/new)는 접두사 /chat 이 켠다
  { key: "chat", href: "/chat", label: "채팅", match: ["/chat", "/mail"], onboarding: "ai" },
  { key: "tasks", href: "/tasks", label: "업무", match: ["/tasks"], onboarding: "tasks" },
  { key: "calendar", href: "/calendar", label: "캘린더", match: ["/calendar"], onboarding: "calendar" },
  // 아카이브 = 회사가 가진 것: 지식 카드 · 국가과제 · 인증 · 시놀로지 NAS · 지식재산권 · 고객·견적 · 회의록(lib/archive-tabs.ts)
  { key: "archive", href: "/omnis", label: "아카이브", match: ["/omnis", "/nas", "/crm", "/ip"], onboarding: "resources" },
]

const ICONS = {
  chat: BubbleChatIcon,
  tasks: Task01Icon,
  calendar: Calendar03Icon,
  archive: Archive02Icon,
} as const

function isActive(tab: Tab, pathname: string) {
  if (tab.key === "chat" && pathname === "/") return true
  return tab.match.some((p) => pathname === p || pathname.startsWith(p + "/"))
}

/**
 * PC 에서는 페이지가 스크롤돼 내용이 nav 밑으로 들어갈 때만, 폰에서는 늘 — 바 가장자리에 가변 블러 띠를 깐다.
 * 글자가 유리 바로 밑에서 또렷하게 겹치지 않고 서서히 흐려지며 들어간다(Linear 의 스크롤 끝 가변 블러).
 */
function useMainScrolled() {
  const [scrolled, setScrolled] = useState(false)
  const pathname = usePathname()
  useEffect(() => {
    const el = document.querySelector<HTMLElement>("[data-main-scroll]")
    if (!el) return
    const check = () => setScrolled(el.scrollTop > 4)
    check()
    el.addEventListener("scroll", check, { passive: true })
    return () => el.removeEventListener("scroll", check)
  }, [pathname])
  return scrolled
}

/**
 * 사이드바 대신 화면 위에 떠 있는 유리 nav. PC 는 페이지 제목줄 가운데에 겹쳐 뜨고, 폰은 하단에 뜬다.
 * 두 모양은 CSS 로만 갈라 서버·클라이언트 첫 화면이 같다.
 *
 * 생김새는 Linear 의 리퀴드 글래스를 따른다(linear.app/now/linear-liquid-glass):
 * 탭은 캡슐 하나, 알림·마이는 옆의 따로 뜬 원. 현재 탭은 캡슐 안에서 미끄러지는 한 겹 더 진한 유리.
 * 누르면 살짝 눌렸다 돌아온다. 굴절은 넣지 않는다.
 */
export function FloatingNav() {
  const pathname = usePathname()
  const rightPanel = useRightPanel()
  // 폰에서 키보드가 올라오면 하단 nav 가 글 쓰는 자리를 가린다 — 그동안은 내린다
  const keyboardOpen = useKeyboardOpen()
  const scrolled = useMainScrolled()
  // 알림 종은 PC 에서는 nav, 폰에서는 페이지 헤더에 하나만 둔다 — 둘 다 그리면 알림을 두 번씩 불러온다
  const isMdUp = useMediaQuery(NAV_DESKTOP_QUERY)
  // 「채팅」 칸이 채팅 · 메일 중 어느 쪽인가 — 두 막대(PC · 폰)가 같은 값을 쓴다(점 확인도 한 번만)
  const chatSide = useChatMailSide()

  // 누른 탭을 바로 켠다. 주소(pathname)는 새 화면이 다 그려진 뒤에야 바뀌어서, 그것만 보면 업무 보드처럼
  // 무거운 화면으로 갈 때 알약이 옛 탭에 한참 머물렀다. 주소가 바뀌면(도착하면) 누른 표시는 내려놓는다
  const [pending, setPending] = useState<{ key: string; from: string } | null>(null)
  // 이동이 멈췄는지 보는 감시 — 누른 표시를 되돌린 뒤에도(8초) 새로 열기(10초)까지 남는다
  const [watch, setWatch] = useState<{ href: string; from: string; id: number } | null>(null)
  const [seenPath, setSeenPath] = useState(pathname)
  if (seenPath !== pathname) {
    // 도착했다 — 누른 표시 · 감시를 내려놓는다(「연결이 느립니다」 는 아래 effect 가 내린다)
    setSeenPath(pathname)
    setPending(null)
    setWatch(null)
  }
  useEffect(() => {
    setNavStatus("slow", false)
    resetStall()
  }, [pathname])
  const online = useOnline()
  const routeKey =
    TABS.find((tab) =>
      tab.key === "chat" && !CHAT_HOME_READY ? rightPanel.open : isActive(tab, pathname)
    )?.key ?? null
  const activeKey = pending?.key ?? routeKey
  const select = (key: string, href: string) => {
    if (key === routeKey) {
      // 지금 탭을 다시 누르면 바로 원래대로. 라우터가 멈췄으면(RSC 실패 뒤 문서 이동이 안 끝남) React 가
      // 다시 그리지 못하니 지금 화면을 새로 연다
      if (routerStalled()) {
        window.location.reload()
        return
      }
      setPending(null)
      setWatch(null)
      setNavStatus("slow", false)
      resetStall()
      return
    }
    resetStall()
    setPending({ key, from: pathname })
    setWatch({ href, from: pathname, id: Date.now() })
    setNavStatus("slow", false)
  }

  // 오프라인이 되면 누른 표시를 거둔다(오프라인 띠가 대신 보인다)
  const [wasOnline, setWasOnline] = useState(online)
  if (wasOnline !== online) {
    setWasOnline(online)
    if (!online) setPending(null)
  }

  const rescue = useCallback((href: string) => {
    const act = rescueAction({
      target: apiUrl(href),
      current: window.location.pathname,
      online: navigator.onLine,
      now: Date.now(),
      store: safeSession(),
    })
    if (act === "reload") window.location.reload()
    else if (act === "assign") window.location.assign(apiUrl(href))
  }, [])

  useEffect(() => {
    if (!watch) return
    const highlight = setTimeout(() => {
      // React 가 멈췄을 수 있어 표시는 DOM · CSS 로도 거둔다
      setPending(null)
      markStalled()
      setNavStatus("slow", true, watch.href)
    }, PENDING_HIGHLIGHT_MS)
    // 라우터가 멈췄으면(Next 의 문서 이동이 안 끝남) 브라우저 수준에서 그 화면을 새로 연다 — 한 번만
    const stuck = setTimeout(() => rescue(watch.href), STUCK_RESCUE_MS)
    return () => {
      clearTimeout(highlight)
      clearTimeout(stuck)
    }
  }, [watch, rescue])

  // 다시 연결되면: 멈춘 이동이 있으면 새로 열고, 오프라인 동안 쌓인 오류 보고를 보낸다
  useEffect(() => {
    setNavStatus("offline", !online)
    if (!online) return
    flushQueuedReports()
    if (watch) rescue(watch.href)
    // watch 가 바뀔 때마다 새로 열지 않게 online 으로만 건다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online])

  useRscFailureReport()
  useTaskOriginTracker()

  // ─── 폰 아카이브 막대(토스 증권 탭처럼) — 아카이브에 들어가면 같은 막대가 하위 탭 막대로 모양을 바꾼다 ───
  // 누른 순간(pending)부터 바꾼다 — 화면 도착을 기다리지 않는다. ← 는 들어오기 전의 탭으로 돌아간다
  const archiveMode = activeKey === "archive"
  const { slots: archiveSlots, keys: archiveKeys, save: saveArchiveSlots } = useArchiveSlots(!isMdUp)
  // 아카이브 탭이 갈 곳 — 마지막으로 본 하위 탭(고정에 없으면 고정한 탭의 첫 칸). 지식 카드(/omnis)로 고정하지 않는다(2026-12-02 운영 버그)
  const archiveHref = useArchiveEntry(activeArchiveKey(pathname))
  const [backTab, setBackTab] = useState<{ key: string; href: string }>({ key: "chat", href: "/chat" })
  useEffect(() => {
    if (routeKey && routeKey !== "archive") {
      const tab = TABS.find((t) => t.key === routeKey)!
      setBackTab({ key: tab.key, href: tab.href })
    }
  }, [routeKey])

  // 업무 상세도 같은 ← 원 — 들어온 곳으로(hooks/use-task-back.ts). 홈 화면 앱은 밀어서 뒤로 가기가 없다.
  // 다른 탭을 누른 순간(pending)부터는 거둔다
  const taskId = pending ? null : taskDetailId(pathname)
  const taskBack = useTaskBackHref(taskId)
  const back = archiveMode
    ? {
        href: backTab.href,
        key: backTab.key,
        label: `아카이브에서 나가기 — ${TABS.find((t) => t.key === backTab.key)?.label ?? "채팅"}`,
      }
    : taskId
      ? { href: taskBack, key: TABS.find((t) => isActive(t, taskBack.split(/[?#]/)[0]))?.key ?? "tasks", label: "뒤로" }
      : null

  return (
    <>
      {/* PC: 내용이 nav 밑으로 들어가면 위쪽 가장자리를 서서히 흐린다 */}
      <div
        aria-hidden
        className={cn(
          "nav-edge-top pointer-events-none fixed inset-x-0 top-[var(--demo-banner-height,0px)] z-[44] hidden h-14 transition-opacity duration-200 motion-reduce:transition-none md:block",
          scrolled ? "opacity-100" : "opacity-0"
        )}
      />
      {/* PC: 제목줄 가운데. 캡슐(탭) + 원(알림) + 원(마이) — 폭은 --nav-w 로 정해져 있고 제목줄이 그만큼 비워 둔다 */}
      <nav
        aria-label="주 메뉴"
        className="fixed left-1/2 top-[calc(var(--demo-banner-height,0px)+0.25rem)] z-[var(--z-nav)] hidden w-[var(--nav-w)] -translate-x-1/2 items-center gap-1.5 md:flex"
      >
        <TabCapsule variant="top" activeKey={activeKey} onSelect={select} archiveHref={archiveHref} chatSide={chatSide} />
        <div className={cn(CIRCLE, "[&_button]:size-10 [&_button]:rounded-full")}>
          {isMdUp && <NotificationBell />}
        </div>
        <MeAvatarLink className={CIRCLE} />
      </nav>

      {/* 폰: 하단 가장자리 가변 블러 — 목록 끝이 nav 밑으로 서서히 사라진다 */}
      <div
        aria-hidden
        data-phone-bottom-nav
        className={cn(
          "nav-edge-bottom pointer-events-none fixed inset-x-0 bottom-0 z-[44] h-[calc(var(--nav-offset-bottom)+12px)] md:hidden",
          // 채팅 목록은 방이 유리 너머로 보여야 한다 — 가장자리 띠를 옅게 둔다
          pathname === "/chat" && "nav-edge-clear",
          keyboardOpen && "hidden"
        )}
      />
      {/* 폰: 하단 가운데. 홈 인디케이터 위로 띄운다. 캡슐(탭 넷) + 원(마이) — PC 와 같은 「캡슐 + 내 원」 짜임이다.
          마이를 다섯째 탭으로 넣지 않는다: 자주 쓰지 않는 계정 화면이 일하는 곳과 같은 무게를 갖게 된다(2026-10-29 작업지시자).
          터치 기기에서 칸은 44px 이상 — 200px 폭에서 네 칸(176px)은 들어가지만, 넘치면 캡슐 안에서 민다 */}
      {/* 말랑한 움직임(Motion 스프링, 값은 lib/motion-springs.ts). 움직임 줄이기에서는 위치 · 크기 움직임을 끈다 */}
      <MotionConfig reducedMotion="user" transition={SPRING}>
      <LayoutGroup id="phone-nav">
      <nav
        aria-label="주 메뉴"
        data-phone-bottom-nav
        className={cn(
          "fixed inset-x-3 bottom-[calc(var(--safe-bottom)+8px)] z-[var(--z-nav)] flex h-[54px] items-stretch transition-transform duration-200 motion-reduce:transition-none md:hidden",
          keyboardOpen && "pointer-events-none translate-y-[calc(100%+24px)]"
        )}
        data-archive-mode={archiveMode ? "" : undefined}
      >
        {/* ← 원 — 아카이브 · 업무 상세에서만. 캡슐 왼쪽 끝(아래 TabCapsule 의 nav-back 자리)과 layoutId 를 나눠 써서
            막대에서 떨어져 나오듯 왼쪽으로 빠져나온다. 캡슐은 layout 으로 그만큼 좁아진다 */}
        <AnimatePresence initial={false} mode="popLayout">
          {back && (
            <motion.div
              key="back"
              layoutId="nav-back"
              className="mr-2 flex h-full shrink-0 aspect-square"
              style={{ borderRadius: 999 }}
              exit={{ opacity: 0, scale: 0.7 }}
            >
              <MotionLink
                href={back.href}
                data-archive-back={archiveMode ? "" : undefined}
                data-task-back={archiveMode ? undefined : ""}
                aria-label={back.label}
                whileTap={{ scale: PRESS_SCALE }}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
                  tapHaptic()
                  if (!archiveMode) markTaskBack(back.href)
                  select(back.key, back.href)
                }}
                className={cn(CIRCLE_BASE, "size-auto h-full aspect-square")}
              >
                <motion.span {...SWAP} className="flex">
                  <HugeiconsIcon icon={ArrowLeft01Icon} size={24} aria-hidden />
                </motion.span>
              </MotionLink>
            </motion.div>
          )}
        </AnimatePresence>
        <TabCapsule
          variant="bottom"
          activeKey={activeKey}
          onSelect={select}
          archiveHref={archiveHref}
          chatSide={chatSide}
          backOut={!!back}
          archive={
            archiveMode ? (
              <ArchiveTabs slots={archiveSlots} keys={archiveKeys} active={activeArchiveKey(pathname)} onSave={(next) => void saveArchiveSlots(next)} />
            ) : null
          }
        />
        {/* 원의 지름 = 캡슐 높이. nav 높이를 54px 로 고정해야 정사각이 된다 — 높이가 내용으로 정해지면
            aspect-square 가 폭을 못 잡아 26px 막대가 됐다(2026-10-29 실측). ← 원이 나오면 자리를 내준다 */}
        <AnimatePresence initial={false} mode="popLayout">
          {!back && (
            <motion.div
              key="me"
              layout
              className="ml-2 flex h-full shrink-0 aspect-square"
              initial={{ opacity: 0, scale: 0.7 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.7 }}
              whileTap={{ scale: PRESS_SCALE }}
            >
              <MeAvatarLink className={cn(CIRCLE_BASE, "size-auto h-full aspect-square [&>span]:size-8 [&>span]:text-[12px]")} />
            </motion.div>
          )}
        </AnimatePresence>
      </nav>
      </LayoutGroup>
      </MotionConfig>
    </>
  )
}

const subscribeOnline = (cb: () => void) => {
  window.addEventListener("online", cb)
  window.addEventListener("offline", cb)
  return () => {
    window.removeEventListener("online", cb)
    window.removeEventListener("offline", cb)
  }
}
/** navigator.onLine — 서버 · 첫 화면은 온라인으로 본다 */
function useOnline() {
  return useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true)
}

function safeSession() {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

/**
 * Next 의 RSC 요청 실패(「Failed to fetch RSC payload … Falling back to browser navigation.」)는 console.error 로만 남는다.
 * 그 줄을 오류 보고로 옮긴다(오프라인이면 줄에 쌓았다가 online 때 보낸다). console 은 한 번만 감싼다.
 */
function useRscFailureReport() {
  useEffect(() => {
    flushQueuedReports()
    const w = window as typeof window & { __omnisRscWatch?: boolean }
    if (w.__omnisRscWatch) return
    w.__omnisRscWatch = true
    const original = console.error.bind(console)
    console.error = (...args: unknown[]) => {
      const msg = rscFailureMessage(args)
      if (msg) {
        noteRscFailure()
        reportNavFailure(msg)
      }
      original(...args)
    }
  }, [])
}

/** 따로 뜬 동작 원. 탭 캡슐과 같은 높이(2.5rem) */
const CIRCLE =
  "glass flex size-10 shrink-0 items-center justify-center rounded-full transition-transform duration-150 active:scale-[0.94] motion-reduce:transition-none motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
/** 폰 막대의 원 — 눌림은 Motion(whileTap, 스프링)이 맡아 CSS 눌림을 뺀다 */
const CIRCLE_BASE =
  "glass flex size-10 shrink-0 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"

const MotionLink = motion.create(Link)

/**
 * 탭 캡슐. 현재 탭 표시는 탭마다 칠하지 않고 캡슐 안의 알약 하나가 그 탭 밑으로 미끄러진다 —
 * 탭을 옮겨 다닐 때 「같은 유리가 움직인다」 는 연속성을 준다. 재기 전(첫 화면)에는 현재 탭이 직접 알약을 입는다.
 */
function TabCapsule({
  variant,
  activeKey,
  onSelect,
  archive = null,
  archiveHref,
  chatSide,
  backOut = false,
}: {
  variant: "top" | "bottom"
  activeKey: string | null
  /** 탭을 누른 순간 — 도착을 기다리지 않고 알약을 옮긴다 */
  onSelect: (key: string, href: string) => void
  /**
   * 폰 아카이브 막대의 칸(archive-tab-bar.tsx) — 주면 같은 캡슐 안에서 주 탭 대신 그린다. 캡슐(유리)은 그대로 있고
   * 안의 칸만 바뀌어, 새 막대를 덮어씌우지 않고 같은 막대가 모양을 바꾼다
   */
  archive?: React.ReactNode
  /** 아카이브 탭이 갈 곳(useArchiveEntry) — TABS 의 /omnis 대신 */
  archiveHref?: string
  /** 「채팅」 칸이 가리키는 쪽(채팅 · 메일) */
  chatSide: ChatMailSide
  /** ← 원이 막대 밖에 나와 있다 — 같은 layoutId 의 자리 표시를 그리지 않는다 */
  backOut?: boolean
}) {
  const rightPanel = useRightPanel()
  const { intern } = useCurrentUser()
  // PC 위 nav 를 접으면 lg 에서도 아이콘만(md 는 원래 아이콘만이다). 폰 막대와는 상관없다
  const { collapsed: navCollapsed, toggle: toggleNav } = useNavCollapse()
  const folded = variant === "top" && navCollapsed
  const capsule = useRef<HTMLDivElement>(null)
  const tabs = useRef(new Map<string, HTMLElement>())
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null)

  // 채팅 · 메일 메뉴. 열기: 폰은 길게 누르기 · 목록 맨 위에서 한 번 더 누르기, PC 는 ▾ · 우클릭(길게 누르기도)
  // 메뉴가 붙을 자리(누른 칸 · ▾). null 이면 닫힘
  const [menuAt, setMenuAt] = useState<HTMLElement | null>(null)
  const menuOpen = !!menuAt
  const closeMenu = useCallback(() => setMenuAt(null), [])
  const longPress = useRef<{ timer: ReturnType<typeof setTimeout> | null; x: number; y: number; fired: boolean }>({ timer: null, x: 0, y: 0, fired: false })
  const pathnameNow = usePathname()
  useEffect(() => setMenuAt(null), [pathnameNow])
  const cancelPress = () => {
    if (longPress.current.timer) clearTimeout(longPress.current.timer)
    longPress.current.timer = null
  }
  const sideHandlers = chatSide.enabled
    ? {
        onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
          e.preventDefault()
          cancelPress()
          setMenuAt(e.currentTarget)
        },
        onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
          if (e.button !== 0) return
          const el = e.currentTarget
          longPress.current = { timer: null, x: e.clientX, y: e.clientY, fired: false }
          longPress.current.timer = setTimeout(() => {
            longPress.current.fired = true
            longPress.current.timer = null
            tapHaptic()
            setMenuAt(el)
          }, LONG_PRESS_MS)
        },
        onPointerMove: (e: React.PointerEvent) => {
          if (Math.abs(e.clientX - longPress.current.x) + Math.abs(e.clientY - longPress.current.y) > 10) cancelPress()
        },
        onPointerUp: cancelPress,
        onPointerCancel: cancelPress,
        onPointerLeave: cancelPress,
      }
    : null

  const archiveOn = !!archive
  // 폰 막대는 재지 않는다 — 알약이 Motion layoutId(nav-pill)로 탭 사이를 스프링으로 옮겨 간다
  const bottom = variant === "bottom"
  const measure = useCallback(() => {
    const el = activeKey && !archiveOn && !bottom ? tabs.current.get(activeKey) : undefined
    if (!el || !capsule.current || el.offsetWidth === 0) {
      setPill(null)
      return
    }
    setPill({ x: el.offsetLeft, w: el.offsetWidth })
  }, [activeKey, archiveOn, bottom])

  useLayoutEffect(() => {
    measure()
  }, [measure, folded])
  useEffect(() => {
    if (!capsule.current) return
    const ro = new ResizeObserver(measure)
    ro.observe(capsule.current)
    return () => ro.disconnect()
  }, [measure])

  const mainTabs = TABS.filter((tab) => !intern || INTERN_NAV_TABS.includes(tab.key)).map((tab) => {
        const active = tab.key === activeKey
        // 채팅 화면이 없는 동안의 채팅 탭은 이동이 아니라 패널 여닫기다
        const panelTab = tab.key === "chat" && !CHAT_HOME_READY
        const sideTab = tab.key === "chat" && chatSide.enabled
        const other = chatSide.side === "chat" ? "mail" : "chat"
        const icon = (
          <span className="relative flex">
            <HugeiconsIcon icon={sideTab ? SIDE_ICON[chatSide.side] : ICONS[tab.key as keyof typeof ICONS]} size={variant === "top" ? 16 : 20} aria-hidden />
            {sideTab && chatSide.unread[other] && <UnreadDot />}
          </span>
        )
        const tabLabel = sideTab ? SIDE_LABEL[chatSide.side] : tab.label
        const className = cn(
          "relative z-[1] flex items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          // PC 는 CSS 눌림, 폰은 Motion 눌림(whileTap · 스프링)
          !bottom && "transition-[color,transform] duration-150 active:scale-[0.94] motion-reduce:transition-none motion-reduce:active:scale-100",
          bottom && "transition-colors duration-150",
          variant === "top"
            ? // md 는 아이콘만(폭 2.5rem), lg 부터 글자까지(5.75rem) — 이 폭이 globals.css 의 --nav-w 를 만든다
              cn("h-8 w-10 shrink-0 gap-1.5 text-[12.5px]", !folded && "lg:w-[5.75rem]")
            : "touch-target min-w-0 flex-1 flex-col gap-0.5 rounded-[20px] py-1.5 text-[10.5px]",
          active ? "font-semibold text-foreground" : "text-muted-foreground hover:text-foreground",
          // 길게 누르기가 iOS 링크 미리보기 · 글자 선택으로 새지 않게
          sideTab && "select-none [-webkit-touch-callout:none]",
          // 재기 전에는 현재 탭이 직접 알약을 입는다
          !bottom && active && !pill && "glass-pill"
        )
        const label = (
          <span
            className={cn(
              "whitespace-nowrap",
              variant === "top" ? (folded ? "sr-only" : "sr-only lg:not-sr-only") : "max-[319px]:sr-only"
            )}
          >
            {tabLabel}
          </span>
        )
        const tabHref = sideTab
          ? chatSide.side === "mail"
            ? SIDE_HREF.mail
            : variant === "top"
              ? chatTabHref(rightPanel.open, rightPanel.lastRoom)
              : SIDE_HREF.chat
          : tab.key === "chat" && variant === "top"
            ? chatTabHref(rightPanel.open, rightPanel.lastRoom)
            : tab.key === "archive" && archiveHref
              ? archiveHref
              : tab.href
        const ref = (el: HTMLElement | null) => {
          if (el) tabs.current.set(tab.key, el)
          else tabs.current.delete(tab.key)
        }

        if (panelTab) {
          return (
            <motion.button
              key={tab.key}
              ref={ref}
              type="button"
              whileTap={bottom ? { scale: PRESS_SCALE } : undefined}
              data-onboarding={tab.onboarding}
              aria-pressed={active}
              title={variant === "top" ? tab.label : undefined}
              onClick={() => (rightPanel.open ? rightPanel.setOpen(false) : rightPanel.openWith("chat"))}
              className={className}
            >
              {bottom && active && <NavPill />}
              {icon}
              {label}
            </motion.button>
          )
        }
        const link = (
          <MotionLink
            key={tab.key}
            ref={ref}
            whileTap={bottom ? { scale: PRESS_SCALE } : undefined}
            // PC 에서 오른쪽 패널을 연 채 「채팅」 을 누르면 패널에서 보던 방을 본문에 연다 — 패널은 채팅 화면에 들어가며 닫힌다(right-panel.tsx).
            // 아래 nav(폰)에는 패널이 없다
            href={tabHref}
            data-onboarding={tab.onboarding}
            data-nav-side={sideTab ? chatSide.side : undefined}
            aria-current={active ? "page" : undefined}
            aria-haspopup={sideTab ? "menu" : undefined}
            aria-expanded={sideTab ? menuOpen : undefined}
            {...(sideTab ? sideHandlers : {})}
            onClick={(e) => {
              // 길게 눌러 메뉴를 띄운 손가락이 떨어질 때의 클릭은 이동이 아니다
              if (sideTab && longPress.current.fired) {
                longPress.current.fired = false
                e.preventDefault()
                return
              }
              // 새 탭·새 창으로 여는 클릭은 이 화면을 떠나지 않는다
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
              // 폰: 목록 맨 위에서 이 칸을 다시 누르면 — 지금은 아무 일도 없는 자리다 — 채팅 · 메일 메뉴.
              // 방 · 스레드 안에서 다시 누르면 지금처럼 목록으로 돌아간다
              if (sideTab && bottom && active && atSideRoot(pathnameNow, window.location.search)) {
                e.preventDefault()
                setMenuAt(menuAt ? null : e.currentTarget)
                return
              }
              // 탭을 옮길 때만 — 켜진 탭을 다시 누르는 것은 전환이 아니다
              if (variant === "bottom" && !active) tapHaptic()
              onSelect(tab.key, tabHref)
            }}
            title={variant === "top" ? tabLabel : undefined}
            className={className}
          >
            {bottom && active && <NavPill />}
            {icon}
            {label}
            <LinkPendingMark />
          </MotionLink>
        )
        if (!sideTab || bottom) return link
        // PC: 칸 옆의 작은 ▾ — 칸은 이동, ▾ 는 채팅 · 메일 고르기
        return (
          <span key={tab.key} className="contents">
            {link}
            <button
              type="button"
              data-nav-side-menu
              aria-label="채팅 · 메일 고르기"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={(e) => setMenuAt(menuAt ? null : e.currentTarget)}
              className="relative z-[1] -ml-1 flex h-8 w-4 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <HugeiconsIcon icon={ArrowDown01Icon} size={12} aria-hidden />
            </button>
          </span>
        )
      })

  if (!bottom) {
    return (
      <div ref={capsule} className="glass flex flex-1 items-stretch rounded-full p-1">
        {pill && (
          <span
            aria-hidden
            className="glass-pill pointer-events-none absolute left-0 top-1 bottom-1 rounded-full transition-[transform,width] duration-300 ease-[cubic-bezier(0.3,1.3,0.5,1)] motion-reduce:transition-none"
            style={{ transform: `translateX(${pill.x}px)`, width: pill.w }}
          />
        )}
        {mainTabs}
        {menuAt && <ChatMailMenu anchor={menuAt} placement="below" state={chatSide} onClose={closeMenu} onPick={(_, href) => onSelect("chat", href)} />}
        {/* 접기 · 펼치기 — lg 부터(그 아래는 원래 아이콘만이라 접을 것이 없다). 캡슐 안 끝의 작은 칸이라 유리는 그대로다 */}
        <button
          type="button"
          data-nav-collapse
          aria-label={navCollapsed ? "메뉴 펼치기" : "메뉴 접기"}
          aria-expanded={!navCollapsed}
          title={navCollapsed ? "메뉴 펼치기" : "메뉴 접기"}
          onClick={toggleNav}
          className="relative z-[1] ml-auto hidden h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-[color,transform] duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-[0.94] motion-reduce:transition-none motion-reduce:active:scale-100 lg:flex"
        >
          <HugeiconsIcon icon={navCollapsed ? ArrowRightDoubleIcon : ArrowLeftDoubleIcon} size={14} aria-hidden />
        </button>
      </div>
    )
  }

  // 폰: 캡슐(유리)은 그대로 두고 폭 · 모서리를 layout 스프링으로 이어서 바꾼다. 안의 칸은 흐려졌다 맑아지며 바뀐다
  return (
    <motion.div
      ref={capsule}
      layout
      data-onboarding={archive ? "resources" : undefined}
      style={{ borderRadius: 24 }}
      className="glass relative flex min-w-0 flex-1 items-stretch overflow-x-auto p-1 [scrollbar-width:none]"
    >
      {/* ← 원이 떨어져 나오는 자리 — 막대 왼쪽 끝. 보이지 않고, 아카이브에 들어가면 ← 원이 여기서 왼쪽으로 빠져나온다 */}
      {!archive && !backOut && (
        <motion.span
          layoutId="nav-back"
          aria-hidden
          style={{ borderRadius: 999 }}
          className="pointer-events-none absolute bottom-1 left-1 top-1 aspect-square opacity-0"
        />
      )}
      <AnimatePresence initial={false} mode="popLayout">
        {archive ? (
          <motion.div key="archive" data-archive-tabs {...SWAP} className="flex min-w-0 flex-1 items-stretch gap-0.5">
            {archive}
          </motion.div>
        ) : (
          <motion.div key="main" {...SWAP} className="flex min-w-0 flex-1 items-stretch gap-0.5">
            {mainTabs}
          </motion.div>
        )}
      </AnimatePresence>
      {menuAt && !archive && <ChatMailMenu anchor={menuAt} placement="above" state={chatSide} onClose={closeMenu} onPick={(_, href) => onSelect("chat", href)} />}
    </motion.div>
  )
}
