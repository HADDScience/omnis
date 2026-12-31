"use client"

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback } from "react"
import Link from "next/link"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { Spinner } from "@/components/ui/spinner"
import { BrandLoader } from "@/components/brand/brand-loader"
import { format } from "date-fns"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowTurnBackwardIcon,
  ArrowTurnForwardIcon,
  Cancel01Icon,
  Delete02Icon,
  Download04Icon,
  PencilEdit01Icon,
  Task01Icon,
} from "@hugeicons/core-free-icons"
import { TASK_STATUS_LABELS, TASK_STATUS_COLORS, PRIORITY_LABELS } from "@/lib/constants"
import { layoutMessages, tidyBody } from "@/lib/chat-layout"
import { albumRows, albumTiles, isChatAlbumImage, mergeAlbumRuns } from "@/lib/photo-album"
import { cancelAllUploads, useUploadsSummary } from "@/lib/upload-progress"
import { arrivals, followOnAppend } from "@/lib/chat-follow"
import { ScrollToBottom } from "./scroll-to-bottom"
import { isStuckToBottom } from "@/lib/agent/scroll-follow"
import { AuthorAvatar, DayDivider, EditedMark, MessageTime } from "@/components/chat/message-parts"
import { useLongPressMenu } from "@/components/chat/use-long-press"
import { useIsMobile } from "@/hooks/use-mobile"
import { isKakaoMessage } from "@/lib/message-edit"
import { SystemPill } from "@/components/chat/system-pill"
import { OmnisInlineIcon } from "@/components/chat/robot-text"
import { stripRobotMark } from "@/lib/robot-mark"

import { apiUrl } from "@/lib/base-path"
import { thumbSrcSet, thumbUrl } from "@/lib/thumb"
import { usePhotoViewer } from "@/components/photo-viewer/context"
import { useRoomDownload } from "@/components/messenger/room-download-context"
import { startRoomDownload } from "@/lib/room-download/client"
import { ARRIVAL_FADE_MS, ARRIVAL_FLASH_MS, arrivalEffects, playArrival } from "@/lib/chat-arrival"
import { SwipeReply } from "./swipe-reply"
import { kakaoMissingAttachment, missingAttachmentRest } from "@/lib/kakao-placeholder"
import { MissingAttachmentTile } from "@/components/chat/missing-attachment"
import { FileCard } from "@/components/chat/file-card"
import { attachAwareText, visibleBody } from "@/lib/attachment-text"
import type { MeetingCard } from "@/lib/meeting-card"
import { MeetingNoteCard } from "@/components/chat/meeting-card"
import { isWeeklyMessage, type WeeklyCard } from "@/lib/weekly-report-format"
import { WeeklyReportCard } from "@/components/chat/weekly-report-card"
import { riseFromComposer } from "@/components/chat/rise-from-composer"
import type { ForwardView } from "@/lib/chat-forward-rules"
import { ForwardedBody } from "@/components/chat/forwarded"
import { trimUrlTail } from "@/lib/url-tail"
export interface FileInfo {
  id: string
  name: string
  path: string
  size: number
  mimeType: string
  _uploading?: boolean
  /** 사진 묶음(lib/photo-album.ts albumRuns)으로 합쳐 그릴 때 이 사진이 실린 글 — 뷰어 · 삭제가 본다 */
  _messageId?: string
}

interface Message {
  id: string
  /** 들여온 원본 식별자 — 카톡은 `kakao:…`. 첨부를 못 받은 카톡 글을 흐린 칸으로 그릴 때 본다 */
  sourceId?: string | null
  content: string
  createdAt: string
  isTaskInstruction: boolean
  _isSystem?: boolean
  /** 보내는 중 말풍선을 서버 응답으로 바꾼 것 — 이미 한 번 떠올랐으니 다시 움직이지 않는다 */
  _settled?: boolean
  /** 보내지 못한 글 — 까닭. 「다시 보내기 · 지우기」 를 띄운다 */
  _failed?: string
  /** test: 시험 계정(lib/test-accounts.ts)의 글 — 이름 옆에 「시험」 */
  author: { id: string; name: string; test?: true }
  task?: {
    id: string
    name: string
    slug: string
    status?: string
    priority?: string
    deadline?: string | null
    assignees?: { user: { id: string; name: string } }[]
    _count?: { checklists: number }
  } | null
  files?: FileInfo[]
  /** 고친 글은 시간 옆에 「수정됨」 을 단다 */
  editedAt?: string | null
  /** 지운 글은 자리만 남는다 — 본문은 서버가 내려보내지 않는다 */
  deletedAt?: string | null
  replyTo?: { id: string; authorName: string; content: string; deleted?: boolean } | null
  /** 사람 방의 @옴니스 안내(시작 · 끝 줄)가 가리키는 옴니스 세션 — 알약에 「열기」 를 붙인다 */
  sessionRoomId?: string | null
  /** 회의록 글 — 말풍선 대신 회의록 카드로 그린다(components/chat/meeting-card.tsx). 본문은 검색 · 알림 · AI 용으로 그대로 있다 */
  meeting?: MeetingCard | null
  /** 주간보고 글이면 카드로 그린다(components/chat/weekly-report-card.tsx) */
  weekly?: WeeklyCard | null
  /** 전달한 글이면 원래 쓴 사람 · 시각 · 한마디 · 원문(components/chat/forwarded.tsx) */
  forward?: ForwardView | null
}

/** 말풍선 안에서 검색어가 걸린 자리들. 링크 · 칩 경계를 넘는 일치는 잡지 않는다 */
function findTextRanges(body: HTMLElement, query: string): Range[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const ranges: Range[] = []
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const lower = (node.textContent ?? "").toLowerCase()
    for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + needle.length)) {
      const range = new Range()
      range.setStart(node, at)
      range.setEnd(node, at + needle.length)
      ranges.push(range)
    }
  }
  return ranges
}

/** 새 메시지가 아래에서 살짝 떠오른다. 움직임 줄이기 설정이면 멈춘다 */
/** 보내는 중인 내 글의 투명도 — 세 방(전사 · 업무 · 옴니스)이 같은 값 */
export const SENDING_DIM = "opacity-70"

export const MESSAGE_ENTER = "animate-in fade-in-0 slide-in-from-bottom-2 duration-(--dur-base) ease-chat motion-reduce:animate-none"

interface TaskRef {
  id: string
  name: string
  slug: string
}

interface MessageListProps {
  messages: Message[]
  currentUserId: string
  selectionMode?: boolean
  selectedIds?: Set<string>
  onToggleSelect?: (id: string) => void
  tasks?: TaskRef[]
  processingSlug?: string | null
  /** 위로 스크롤 시 이전 메시지 로드 요청 */
  onLoadOlder?: () => void
  /** 더 불러올 이전 메시지가 있는지 */
  hasMoreOlder?: boolean
  /** 이전 메시지 로딩 중 */
  loadingOlder?: boolean
  /** 답장 — 입력창이 대상 글을 물고 있게 한다 */
  onReply?: (message: { id: string; authorName: string; content: string }) => void
  /** 답장 인용을 눌렀다 — 원글로 간다(불러오기 · 강조 · 못 찾음 안내는 부모가 한다) */
  onGoToReply?: (replyTo: { id: string; deleted?: boolean }) => void
  /** 내 글 고치기. 저장이 끝나면 목록을 다시 읽는 것은 부모가 한다 */
  onEdit?: (id: string, content: string) => Promise<void>
  onDelete?: (id: string) => Promise<void>
  /** 다른 방으로 전달 — 사진 묶음이면 묶인 글 id 전부 */
  onForward?: (ids: string[]) => void
  /** 보내지 못한 글 다시 보내기 · 거두기 (보내는 중 말풍선 id) */
  onResend?: (tempId: string) => void
  onDiscardFailed?: (tempId: string) => void
  /** 검색 결과로 갈 때 — 이 글을 가운데로 가져와 잠깐 강조한다. n 은 같은 글을 다시 눌렀을 때 다시 움직이게 */
  highlight?: { id: string; n: number; typing?: boolean } | null
  /** 검색 결과 보기 중 — 최신이 아닌 자리를 보고 있다. 뒤를 붙여도 맨 아래로 끌어내리지 않는다 */
  jumped?: boolean
  /** 아래로 스크롤 시 뒤 메시지 로드 요청 (검색 결과 보기 중에만) */
  onLoadNewer?: () => void
  hasMoreNewer?: boolean
  loadingNewer?: boolean
  /** 검색어 — 말풍선 안 걸린 글자에 표시한다(CSS Custom Highlight). 지금 결과(highlight)는 더 진하게 */
  searchText?: string
  /** 옴니스 코어 수집 표시(C3) — 시간 옆 점. 없으면 그리지 않는다(지금과 같은 모양) */
  collectMark?: (messageId: string) => React.ReactNode
  /** 옴니스 코어 수집 표시(C3) — 말이 바뀐 줄. 없으면 그리지 않는다 */
  collectLine?: (messageId: string) => React.ReactNode
  /** 스켈레톤 자리에서 처음 그린다 — 같은 자리에서 120ms 에 걸쳐 나타난다(틀은 그대로, 글 칸만 바뀐다) */
  fadeIn?: boolean
  /** 「오늘」 날짜 줄 바로 아래에 끼울 것(메신저 방의 오늘 아침 입구). 없으면 날짜 줄만 */
  afterToday?: React.ReactNode
}

export function MessageList({
  messages,
  currentUserId,
  selectionMode = false,
  selectedIds,
  onToggleSelect,
  tasks = [],
  processingSlug,
  onLoadOlder,
  hasMoreOlder = false,
  loadingOlder = false,
  onReply,
  onGoToReply,
  onEdit,
  onDelete,
  onForward,
  onResend,
  onDiscardFailed,
  highlight = null,
  jumped = false,
  onLoadNewer,
  hasMoreNewer = false,
  loadingNewer = false,
  searchText = "",
  collectMark,
  collectLine,
  fadeIn = false,
  afterToday,
}: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  // 수집 점은 한 자리에만 그린다 — 폰 메신저는 말풍선 옆 칸, 그 밖은 시각 줄. 두 곳에 그리면 카드가 둘 열린다
  const isMobile = useIsMobile()
  const [inMessenger, setInMessenger] = useState(false)
  useEffect(() => setInMessenger(!!scrollRef.current?.closest("[data-messenger]")), [])
  const markBeside = isMobile && inMessenger
  // 고치는 중인 글은 한 번에 하나다 — 여러 줄을 동시에 열면 무엇을 저장하는지 흐려진다
  const [editingId, setEditingId] = useState<string | null>(null)
  // 폰 — 글을 길게 누르면 그 글의 메뉴(답장 · 수정 · 삭제)를 붙잡아 연다
  const longPress = useLongPressMenu()
  const [editDraft, setEditDraft] = useState("")
  const [busyId, setBusyId] = useState<string | null>(null)
  // 이 시각 뒤에 생긴 메시지만 떠오르게 한다 — 처음 불러온 목록 · 이전 메시지는 가만히 둔다
  const [mountedAt] = useState(() => Date.now())
  const prevFirstIdRef = useRef<string | null>(null)
  // 직전에 그린 글 id — 새로 붙은 글을 가린다(lib/chat-follow.ts)
  const prevIdsRef = useRef<Set<string> | null>(null)
  // 맨 아래에 붙어 있는가. 스크롤할 때마다 갱신한다 — 새 글이 붙은 뒤에는 높이가 바뀌어 다시 잴 수 없다
  const stuckRef = useRef(true)
  // 따라 내려가는 부드러운 스크롤 중 — 그사이 scroll 이벤트는 아직 바닥이 아니어도 붙어 있는 것으로 본다
  const followingRef = useRef(false)
  const lastScrollTopRef = useRef(0)
  // 위로 올려 읽는 동안 붙은 남의 글 수 — 「새 메시지 N개 ↓」
  const [unseen, setUnseen] = useState(0)
  // 맨 아래에서 떨어져 있다 — 「맨 아래로」 단추(새 글이 없어도 뜬다)
  const [away, setAway] = useState(false)
  const anchorRef = useRef<{ height: number; top: number } | null>(null)
  // 아래 레이아웃 효과는 messages 가 바뀔 때만 돈다 — jumped · highlight 는 ref 로 읽어 deps 에 넣지 않는다
  const jumpedRef = useRef(jumped)
  const highlightRef = useRef(highlight)
  // 아래 효과보다 먼저 선언해 같은 커밋에서 먼저 돈다
  useLayoutEffect(() => {
    jumpedRef.current = jumped
    highlightRef.current = highlight
  })
  const scrolledHighlightRef = useRef<number | null>(null)
  const arrivedIdRef = useRef<string | null>(null)
  const arrivalFrameRef = useRef(0)
  useEffect(() => () => cancelAnimationFrame(arrivalFrameRef.current), [])
  const [flashId, setFlashId] = useState<string | null>(null)
  // 강조가 사라지는 중 — 색을 걷되 transition 으로 천천히
  const [flashFading, setFlashFading] = useState(false)

  // 이전 메시지(prepend)면 스크롤 위치 유지, 그 외(새 메시지·초기 로드)는 맨 아래로
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) {
      // 빈 목록 화면이라 스크롤 칸이 없다. 다음에 그려질 칸은 새 칸(scrollTop 0)이다 — 처음 그리는 것으로 되돌린다.
      // 이게 없으면 방을 열 때(ChatPanel 이 목록을 비웠다 다시 채운다) 같은 글이 「새 글 없음」 으로 보여 맨 위에 머문다
      prevFirstIdRef.current = null
      prevIdsRef.current = null
      stuckRef.current = true
      return
    }
    const firstId = messages[0]?.id ?? null
    const prevFirstId = prevFirstIdRef.current
    const isPrepend =
      prevFirstId != null &&
      firstId !== prevFirstId &&
      messages.some((m) => m.id === prevFirstId)

    if (isPrepend && anchorRef.current) {
      // prepend된 높이만큼 스크롤을 내려 시야를 그대로 유지
      el.scrollTop =
        el.scrollHeight - anchorRef.current.height + anchorRef.current.top
      anchorRef.current = null
    } else if (jumpedRef.current || (highlightRef.current && highlightRef.current.n !== scrolledHighlightRef.current)) {
      // 검색 결과 보기 — 자리는 아래 강조 효과가 잡는다. 뒤를 붙일 때도 보던 자리에 둔다
    } else if (prevFirstId != null) {
      const added = arrivals(prevIdsRef.current, messages)
      if (added === null) {
        // 목록을 갈아 끼웠다(최신으로 · 업무 필터) — 맨 아래부터
        el.scrollTop = el.scrollHeight
        stuckRef.current = true
        setUnseen(0)
        setAway(false)
      } else {
        // 새 글 — 맨 아래에 있었거나 내가 보낸 글이면 따라 내려간다. 위로 올려 읽는 중이면 자리를 지키고 센다
        const { follow, unseen: more } = followOnAppend(added, stuckRef.current, (m) => m.author.id === currentUserId || m.author.id === "me")
        if (follow) {
          followingRef.current = true
          el.scrollTo({ top: el.scrollHeight, behavior: "smooth" })
          setUnseen(0)
          setAway(false)
        } else if (more > 0) {
          setUnseen((n) => n + more)
        }
      }
    } else {
      el.scrollTop = el.scrollHeight
    }
    prevFirstIdRef.current = firstId
    prevIdsRef.current = new Set(messages.map((m) => m.id))
  }, [messages, currentUserId])

  /** 맨 아래로 단추 — 부드럽게 내려가고 단추 · 배지를 걷는다 */
  function jumpToLatest() {
    const el = scrollRef.current
    if (!el) return
    followingRef.current = true
    stuckRef.current = true
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" })
    setUnseen(0)
    setAway(false)
  }

  /** 사용자가 직접 굴렸다 — 따라 내려가던 스크롤은 거기서 끝난 것으로 본다 */
  function userScrolled() {
    followingRef.current = false
  }

  // 검색 결과로 온 글을 가운데로 — 위 효과 뒤에 돈다(선언 순서)
  useLayoutEffect(() => {
    if (!highlight || highlight.n === scrolledHighlightRef.current) return
    const target = scrollRef.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(highlight.id)}"]`)
    if (!target) return
    scrolledHighlightRef.current = highlight.n
    // 검색어가 있으면 말풍선이 아니라 걸린 글자를 가운데로 — 긴 글에서 말풍선 가운데는 걸린 자리가 아닐 수 있다.
    // 글자 표시가 되는 브라우저면 말풍선 전체를 번쩍이지 않는다(카톡처럼 글자만 진하게)
    const body = target.querySelector<HTMLElement>("[data-message-body]")
    const first = body ? findTextRanges(body, searchText)[0] : undefined
    const el = scrollRef.current
    if (first && el) {
      const r = first.getBoundingClientRect()
      const box = el.getBoundingClientRect()
      // 머리 · 입력창이 글 위에 떠 있으면 그 사이의 가운데로 — 글 칸 여백이 위아래 같으면(PC) 칸 가운데와 같다
      const inner = el.firstElementChild ? getComputedStyle(el.firstElementChild) : null
      const offset = inner ? (parseFloat(inner.paddingTop) - parseFloat(inner.paddingBottom)) / 2 : 0
      el.scrollTop += r.top - box.top - box.height / 2 - offset + r.height / 2
    } else {
      target.scrollIntoView({ block: "center" })
    }
    const { bounce, flash } = arrivalEffects({
      typing: !!highlight.typing,
      sameTarget: arrivedIdRef.current === highlight.id,
      reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      textMarked: !!first && typeof CSS !== "undefined" && !!CSS.highlights,
    })
    arrivedIdRef.current = highlight.id
    if (flash) setFlashId(highlight.id)
    // 스크롤은 위에서 끝났다 — 그 자리가 그려지는 다음 프레임에 튕긴다
    if (bounce) {
      cancelAnimationFrame(arrivalFrameRef.current)
      arrivalFrameRef.current = requestAnimationFrame(() => playArrival(target))
    }
  }, [highlight, messages, searchText])

  // 걸린 글자 표시. DOM 위에 범위만 거는 방식이라 링크 · 칩으로 쪼갠 렌더를 건드리지 않는다.
  // 지원하지 않는 브라우저(Firefox 140 미만)는 표시 없이 지금 결과 말풍선 강조만 남는다
  useEffect(() => {
    const registry = typeof CSS !== "undefined" ? CSS.highlights : undefined
    if (!registry || typeof Highlight === "undefined") return
    const root = scrollRef.current
    const needle = searchText.trim().toLowerCase()
    if (!root || !needle) return
    const hits: Range[] = []
    const current: Range[] = []
    root.querySelectorAll<HTMLElement>("[data-message-body]").forEach((body) => {
      const isCurrent = body.closest("[data-message-id]")?.getAttribute("data-message-id") === highlight?.id
      ;(isCurrent ? current : hits).push(...findTextRanges(body, needle))
    })
    registry.set("chat-search-hit", new Highlight(...hits))
    const now = new Highlight(...current)
    now.priority = 1
    registry.set("chat-search-current", now)
    return () => {
      registry.delete("chat-search-hit")
      registry.delete("chat-search-current")
    }
  }, [messages, searchText, highlight, editingId])

  useEffect(() => {
    if (!flashId) return
    setFlashFading(false)
    const fade = setTimeout(() => setFlashFading(true), ARRIVAL_FLASH_MS)
    const done = setTimeout(() => {
      setFlashId(null)
      setFlashFading(false)
    }, ARRIVAL_FLASH_MS + ARRIVAL_FADE_MS)
    return () => {
      clearTimeout(fade)
      clearTimeout(done)
    }
  }, [flashId, highlight])

  // 사진은 받은 뒤에야 높이가 정해진다 — 맨 아래에 있었으면 늘어난 만큼 따라간다.
  // 부드럽게 따라가는 중이거나 검색으로 간 자리는 건드리지 않는다
  const hasRows = messages.length > 0
  useEffect(() => {
    const el = scrollRef.current
    const content = el?.firstElementChild
    if (!el || !content) return
    const observer = new ResizeObserver(() => {
      if (stuckRef.current && !followingRef.current && !highlightRef.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [hasRows])

  function handleScroll() {
    const el = scrollRef.current
    if (!el) return
    const atBottom = isStuckToBottom(el)
    if (atBottom) {
      followingRef.current = false
      if (unseen > 0) setUnseen(0)
    }
    // 사진이 늘어나면 스크롤 없이도 맨 아래에서 멀어진다 — 위로 올린 때에만 떨어진 것으로 본다
    const movedUp = el.scrollTop < lastScrollTopRef.current - 1
    lastScrollTopRef.current = el.scrollTop
    stuckRef.current = atBottom || followingRef.current || (stuckRef.current && !movedUp)
    // 따라 내려가는 중에는 단추를 다시 띄우지 않는다 — 도착하면 위에서 걷힌다
    setAway(!stuckRef.current)
    if (onLoadNewer && hasMoreNewer && !loadingNewer && el.scrollHeight - el.scrollTop - el.clientHeight < 80) {
      onLoadNewer()
    }
    if (!onLoadOlder) return
    if (el.scrollTop < 80 && hasMoreOlder && !loadingOlder) {
      // prepend 직전 스크롤 상태를 기록 → useLayoutEffect에서 위치 복원
      anchorRef.current = { height: el.scrollHeight, top: el.scrollTop }
      onLoadOlder()
    }
  }

  if (messages.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
        아직 메시지가 없습니다
      </div>
    )
  }

  return (
    <div className={`relative flex min-h-0 flex-1 flex-col ${fadeIn ? "animate-in fade-in-0 duration-[120ms] ease-chat motion-reduce:animate-none" : ""}`}>
      {/* 위로 올려 읽는 중 — 끌어내리지 않고 단추로 알린다. 붙은 글이 있으면 배지에 수 */}
      <ScrollToBottom show={away || unseen > 0} count={unseen} onClick={jumpToLatest} />
      <div
        ref={scrollRef}
        data-keep-bottom
        onScroll={handleScroll}
        onWheel={userScrolled}
        onTouchMove={userScrolled}
        onKeyDown={userScrolled}
        className="min-h-0 flex-1 overflow-y-auto px-4 in-data-[messenger]:px-[16px] max-md:in-data-[messenger]:px-[10px] max-md:in-data-[messenger]:scroll-pt-[calc(56px+var(--room-search-h,0px))] max-md:in-data-[messenger]:scroll-pb-[var(--room-bottom-h,0px)]"
      >
        <div role="log" aria-label="채팅 메시지" className="flex flex-col py-3 in-data-[messenger]:py-4 max-md:in-data-[messenger]:pt-[calc(56px+var(--room-search-h,0px)+6px)] max-md:in-data-[messenger]:pb-[calc(var(--room-bottom-h,0px)+8px+var(--notice-reserve,0px))]">
          {loadingOlder && (
            <div className="flex justify-center py-1">
              <BrandLoader className="h-4 w-4" size={20} />
            </div>
          )}
          {!hasMoreOlder && !loadingOlder && (
            <div className="py-1 text-center text-[11px] text-muted-foreground in-data-[messenger]:text-[13px]">
              대화의 시작
            </div>
          )}
          {layoutMessages(
            mergeAlbumRuns(messages, currentUserId).map((m, i, all) => ({
              ...m,
              isEvent:
                m.content.startsWith("__TASK_CREATED__:") ||
                !!m._isSystem ||
                !!m.deletedAt ||
                m.author.id === "system" ||
                m.content.startsWith("🤖"),
              // 같은 업무 태그가 묶음 안 말풍선마다 반복되지 않게 — 다음 메시지가 다른 업무일 때만 붙인다
              nextTaskId: all[i + 1]?.task?.id ?? null,
            })),
          ).map((row) => {
            if (row.type === "day") {
              if (afterToday && row.label === "오늘")
                return (
                  <div key={row.key}>
                    <DayDivider label={row.label} pillOnPhone />
                    {afterToday}
                  </div>
                )
              return <DayDivider key={row.key} label={row.label} pillOnPhone />
            }
            const msg = row.message
            const isMe = msg.author.id === currentUserId || msg.author.id === "me"
            // 사진 묶음 — 연달아 보낸 사진 글 여럿을 한 말풍선으로(lib/photo-album.ts). 고르기 · 지우기 · 찾아가기는 묶인 글 전부
            const albumIds = msg._album ?? [msg.id]
            const isSelected = selectedIds?.has(msg.id) ?? false

            // 업무 생성 카드 — content가 `__TASK_CREATED__:<taskId>` 형태
            if (msg.content.startsWith("__TASK_CREATED__:")) {
              return (
                <TaskCreatedCard
                  key={msg.id}
                  task={msg.task ?? null}
                  fallbackId={msg.content.slice("__TASK_CREATED__:".length)}
                  createdAt={msg.createdAt}
                />
              )
            }

            // 지운 글 — 자리만 남는다. 검색 · 답장이 가리키는 자리라 글 id 를 지킨다
            if (msg.deletedAt) return <SystemPill key={msg.id} messageId={msg.id}>{msg.content}</SystemPill>

            // 시스템 메시지. 재구성 요약은 한 줄을 넘어 알약 안에서 줄을 바꾼다
            if (msg._isSystem || msg.author.id === "system" || msg.content.startsWith("🤖")) {
              return (
                <SystemPill key={msg.id} messageId={msg.sessionRoomId ? msg.id : undefined}>
                  {/* 저장된 🤖 표식은 화면에서 옴니스 아이콘으로(lib/robot-mark.ts) — 판별은 위처럼 표식 그대로 */}
                  <span>
                    <OmnisInlineIcon />
                    {stripRobotMark(msg.content)}
                  </span>
                  {msg.sessionRoomId && (
                    // 옴니스 세션으로 — 알약 높이는 그대로 두고 누르는 자리만 44px 로 넓힌다
                    <Link
                      href={`/chat/${msg.sessionRoomId}`}
                      data-omnis-session-link
                      className="-my-3 ml-1 inline-flex min-h-11 shrink-0 items-center px-2 font-semibold text-primary underline-offset-2 hover:underline"
                    >
                      열기
                    </Link>
                  )}
                </SystemPill>
              )
            }

            const mine = isMe && !selectionMode
            // 카톡에서 옮겼지만 첨부 실물이 없는 글 — 자리표시 글 대신 흐린 첨부 칸(lib/kakao-placeholder.ts)
            const missing = kakaoMissingAttachment(msg)
            const split = !msg.deletedAt && (!!msg.files?.length || !!missing)
            // 옴니스 코어 수집 표시(C3) — 지운 글에는 없다. 점이 없는 글은 아래 모양이 지금과 같다
            const mark = !msg.deletedAt ? collectMark?.(msg.id) : null
            const sideMark = markBeside ? mark : null
            const rowMark = markBeside ? null : mark
            const changeLine = !msg.deletedAt ? collectLine?.(msg.id) : null
            // 회의록 글은 카드 — 말풍선 바탕 · 여백을 걷고 카드만 놓는다. 고치는 중에는 글 칸이 나온다
            const meetingCard = !msg.deletedAt && editingId !== msg.id && msg.meeting ? msg.meeting : null
            const weeklyCard = !msg.deletedAt && msg.weekly ? msg.weekly : null
            const flashing = !!flashId && albumIds.includes(flashId)
            const pending = msg.id.startsWith("temp-")
            const fresh = !msg._settled && new Date(msg.createdAt).getTime() > mountedAt
            // 첨부만 보낸 글은 「파일 N개」 로 인용한다
            const reply = () => onReply?.({ id: msg.id, authorName: msg.author.name, content: attachAwareText(msg.content, msg.files?.length ?? 0).slice(0, 80) })
            // 인용 탭 → 원글로. 고르는 중이면 줄 고르기가 먼저다. 민 뒤의 클릭은 SwipeReply 가 먹어 여기 오지 않는다
            const quote = msg.replyTo
            const goToReply =
              quote && onGoToReply && !selectionMode
                ? (e: React.MouseEvent) => {
                    e.stopPropagation()
                    onGoToReply({ id: quote.id, deleted: quote.deleted })
                  }
                : undefined
            return (
              // 폰 — 오른쪽으로 밀면 답장(components/chat/swipe-reply.tsx). 고르기 · 보내는 중 · 고치는 중에는 끈다
              <SwipeReply key={msg.id} enabled={!!onReply && !selectionMode && !pending && editingId !== msg.id} onReply={reply}>
              <div
                data-message-id={msg.id}
                // 막 보낸 내 글은 입력창에서 떠오른다(rise-from-composer.ts) — 아래에서 미끄러지는 MESSAGE_ENTER 대신
                ref={mine && pending ? riseFromComposer : undefined}
                {...(msg._album ? { "data-photo-album": msg._album.length } : {})}
                className={`group/msg relative flex gap-2.5 rounded-lg transition-colors duration-(--dur-slow) in-data-[messenger]:gap-3 max-md:in-data-[messenger]:gap-[8px] motion-reduce:transition-none ${mine ? "flex-row-reverse" : ""} ${
                  row.groupStart ? "mt-3 in-data-[messenger]:mt-5 max-md:in-data-[messenger]:mt-[12px]" : "mt-0.5 in-data-[messenger]:mt-1 max-md:in-data-[messenger]:mt-[6px]"
                } ${fresh && !(mine && pending) ? MESSAGE_ENTER : ""} ${selectionMode ? "cursor-pointer" : ""} ${isSelected ? "bg-primary/5 ring-1 ring-primary/20 p-1" : ""} ${flashing ? (flashFading ? "transition-[background-color,box-shadow] duration-[1200ms] ease-out" : "bg-amber-200/50 ring-2 ring-amber-400/60 dark:bg-amber-400/15") : ""}`}
                onClick={selectionMode ? () => albumIds.forEach((id) => onToggleSelect?.(id)) : undefined}
                {...longPress.bind(msg.id, !selectionMode && !pending && !msg.deletedAt && editingId !== msg.id)}
              >
                {/* 묶음에 든 나머지 글의 자리 — 검색 · 답장 인용 · 알림이 그 글로 찾아온다 */}
                {albumIds.slice(1).map((id) => <span key={id} data-message-id={id} aria-hidden className="pointer-events-none absolute size-0" />)}
                {selectionMode && (
                  <div className="flex items-start pt-1 shrink-0">
                    <Checkbox checked={isSelected} />
                  </div>
                )}
                {!mine && !selectionMode && (
                  // 묶음 안 줄은 아바타 자리를 비워 본문 줄을 맞춘다
                  row.groupStart ? <AuthorAvatar name={msg.author.name} size={30} lgSize={38} className="mt-5 in-data-[messenger]:mt-[27px] max-md:in-data-[messenger]:mt-0 max-md:in-data-[messenger]:size-[34px] max-md:in-data-[messenger]:rounded-[13px] max-md:in-data-[messenger]:text-[12px]" /> : <span className="w-[30px] shrink-0 in-data-[messenger]:w-[38px] max-md:in-data-[messenger]:w-[34px]" />
                )}
                <div
                  className={`flex min-w-0 max-w-[78%] flex-col gap-1 max-md:in-data-[messenger]:gap-[4px] ${mine ? "items-end in-data-[messenger]:max-w-[85%] max-md:in-data-[messenger]:max-w-full" : "in-data-[messenger]:max-w-[calc(100%-50px)] max-md:in-data-[messenger]:max-w-[calc(100%-42px)]"}`}
                >
                  {!isMe && row.groupStart && (
                    <span className="px-0.5 text-[12px] font-semibold text-foreground/80 in-data-[messenger]:text-[15.5px] in-data-[messenger]:text-foreground max-md:in-data-[messenger]:px-0 max-md:in-data-[messenger]:text-[12px] max-md:in-data-[messenger]:leading-[15px] max-md:in-data-[messenger]:font-normal">
                      {msg.author.name}
                      {msg.author.test && (
                        <span data-test-account className="ml-1.5 rounded-full border px-1.5 py-px align-[1px] text-[10.5px] font-medium text-muted-foreground">
                          시험
                        </span>
                      )}
                    </span>
                  )}
                  {/* 답장 인용 — 어떤 글에 답하는지 한 줄로만 보인다 */}
                  {msg.replyTo && (
                    <button
                      type="button"
                      data-reply-quote
                      onClick={goToReply}
                      disabled={!goToReply}
                      aria-label={`${msg.replyTo.authorName}의 원래 메시지로 이동: ${msg.replyTo.content}`}
                      className={`block max-w-full truncate rounded-md border-l-2 border-primary/40 bg-muted/60 px-2 py-1 text-[11px] text-muted-foreground transition-colors enabled:cursor-pointer enabled:hover:bg-muted max-md:in-data-[messenger]:hidden in-data-[messenger]:px-3 in-data-[messenger]:py-1.5 in-data-[messenger]:text-[13.5px] ${
                        mine ? "text-right" : "text-left"
                      }`}
                      title={msg.replyTo.content}
                    >
                      <span className="font-medium">{msg.replyTo.authorName}</span> · {msg.replyTo.content}
                    </button>
                  )}
                  {/* min-w-0 · max-w-full — 말풍선 줄이 글 칸(78~85%)보다 넓어지지 않게. 없으면 파일 카드(340px)와 답장 · 반응 단추 자리가 줄의 최소 폭이 되어,
                      좁은 사이드 패널(400px)에서 내 글이 왼쪽 밖으로 밀려 잘렸다(2026-12-28 — tests/feature/side-panel-bubble-overflow.spec.ts) */}
                  <div className={`relative flex min-w-0 max-w-full items-end gap-1 max-md:in-data-[messenger]:gap-[4px] ${mine ? "flex-row-reverse" : ""}`}>
                    <div
                      data-message-body
                      className={`min-w-0 rounded-2xl px-3 py-2 text-[13.5px] leading-[1.6] in-data-[messenger]:rounded-[24px] in-data-[messenger]:px-[18px] in-data-[messenger]:py-[12px] in-data-[messenger]:text-[17px] max-md:in-data-[messenger]:flex max-md:in-data-[messenger]:flex-col max-md:in-data-[messenger]:gap-[6px] max-md:in-data-[messenger]:bg-transparent! max-md:in-data-[messenger]:p-0 max-md:in-data-[messenger]:text-[15px] max-md:in-data-[messenger]:leading-[22px] ${mine ? "max-md:in-data-[messenger]:items-end" : "max-md:in-data-[messenger]:items-start"} ${
                        mine ? "bg-primary text-primary-foreground in-data-[messenger]:rounded-br-lg in-data-[messenger]:bg-primary/10 dark:in-data-[messenger]:bg-(--bubble-mine) in-data-[messenger]:text-foreground max-md:in-data-[messenger]:max-w-[calc(var(--app-vw)*0.7)]" : "bg-muted max-md:in-data-[messenger]:max-w-[calc(var(--app-vw)*0.7)]"
                      } ${mine && !row.groupStart ? "rounded-tr-md" : ""} ${!mine && !row.groupStart ? "rounded-tl-md in-data-[messenger]:rounded-tl-lg" : ""} max-md:in-data-[messenger]:rounded-[13px] max-md:in-data-[messenger]:[&_a]:max-w-full max-md:in-data-[messenger]:[&_a:not([data-album-tile])]:rounded-[13px] ${
                        msg.isTaskInstruction ? "ring-2 ring-primary/30" : ""
                      } ${pending && !split ? SENDING_DIM : ""} ${msg.deletedAt ? "bg-muted/50 italic text-muted-foreground" : ""} ${
                        // 첨부가 든 글 — PC 도 폰처럼 글 말풍선과 카드를 따로 놓는다(한 말풍선에 글 + 파일 목록을 넣지 않는다)
                        split ? `max-md:in-data-[messenger]:max-w-none! md:in-data-[chat-room-chrome]:flex md:in-data-[chat-room-chrome]:flex-col md:in-data-[chat-room-chrome]:gap-[6px] md:in-data-[chat-room-chrome]:bg-transparent! md:in-data-[chat-room-chrome]:p-0 md:in-data-[chat-room-chrome]:ring-0 ${mine ? "md:in-data-[chat-room-chrome]:items-end" : "md:in-data-[chat-room-chrome]:items-start"}` : ""
                      } ${meetingCard || weeklyCard ? "max-w-none! bg-transparent! p-0! ring-0!" : ""} transition-opacity duration-(--dur-base)`}
                    >
                      {editingId === msg.id ? (
                        // 고치기는 말풍선 자리에서 한다 — 창을 띄우면 앞뒤 대화가 가려진다
                        <div className="flex flex-col gap-1">
                          <textarea
                            autoFocus
                            value={editDraft}
                            onChange={(e) => setEditDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Escape") setEditingId(null)
                              if (e.key === "Enter" && !e.shiftKey) {
                                e.preventDefault()
                                const next = editDraft.trim()
                                if (!next || next === msg.content) return setEditingId(null)
                                setBusyId(msg.id)
                                void onEdit?.(msg.id, next).finally(() => {
                                  setBusyId(null)
                                  setEditingId(null)
                                })
                              }
                            }}
                            rows={Math.min(6, editDraft.split("\n").length + 1)}
                            className="w-[min(60vw,340px)] resize-none rounded-md bg-background p-1.5 text-[13.5px] text-foreground outline-none ring-1 ring-primary/40 in-data-[messenger]:w-[min(66vw,420px)] in-data-[messenger]:p-2 in-data-[messenger]:text-[16px]"
                          />
                          <span className="text-[10.5px] opacity-70 in-data-[messenger]:text-[12.5px]">Enter 저장 · Esc 취소</span>
                        </div>
                      ) : meetingCard ? (
                        <div className="flex flex-col gap-1.5">
                          {msg.forward && (
                            <div data-forward-head className="max-w-[380px] whitespace-pre-wrap break-keep px-1 text-left text-foreground [overflow-wrap:anywhere]">
                              <ForwardedBody forward={{ ...msg.forward, body: "" }} comment={<MessageContent content={msg.forward.comment ?? ""} tasks={tasks} isMe={false} />} body={null} />
                            </div>
                          )}
                          <MeetingNoteCard meeting={meetingCard} files={msg.files ?? []} messageId={msg.id} forwarded={!!msg.forward} />
                        </div>
                      ) : weeklyCard ? (
                        <WeeklyReportCard weekly={weeklyCard} files={msg.files ?? []} messageId={msg.id} mine={isMe && !selectionMode} />
                      ) : (
                        <>
                          {/* 폰 메신저는 글 칸이 말풍선이고 사진 · 파일은 그 아래 따로 놓는다. 글 없는 첨부면 말풍선이 없다 */}
                          {/* 꼬리는 묶음 첫 말풍선에만(globals.css). 사진 · 파일이 든 글에는 없다 */}
                          <p
                            data-bubble
                            data-tail={row.groupStart && !msg.files?.length && !missing ? (mine ? "mine" : "other") : undefined}
                            className={`whitespace-pre-wrap break-keep [overflow-wrap:anywhere] ${
                              split
                                ? `max-md:in-data-[messenger]:max-w-[calc(var(--app-vw)*0.7)] md:in-data-[chat-room-chrome]:max-w-full md:in-data-[chat-room-chrome]:rounded-[24px] md:in-data-[chat-room-chrome]:px-[18px] md:in-data-[chat-room-chrome]:py-[12px] md:in-data-[chat-room-chrome]:empty:hidden ${mine ? "md:in-data-[chat-room-chrome]:rounded-br-lg md:in-data-[chat-room-chrome]:bg-(--bubble-mine)" : "md:in-data-[chat-room-chrome]:rounded-tl-lg md:in-data-[chat-room-chrome]:bg-muted"}`
                                : ""
                            } ${msg.replyTo ? "max-md:in-data-[messenger]:min-w-[min(calc(var(--app-vw,100vw)*0.5),100%)]" : ""} max-md:in-data-[messenger]:rounded-[13px] max-md:in-data-[messenger]:px-[10px] max-md:in-data-[messenger]:py-[6px] max-md:in-data-[messenger]:empty:hidden ${msg.deletedAt ? "max-md:in-data-[messenger]:bg-muted/50" : mine ? "max-md:in-data-[messenger]:bg-(--bubble-mine)" : "max-md:in-data-[messenger]:bg-muted"}`}
                          >
                            {msg.replyTo && (
                              <button
                                type="button"
                                data-reply-in-bubble
                                onClick={goToReply}
                                disabled={!goToReply}
                                aria-label={`${msg.replyTo.authorName}의 원래 메시지로 이동: ${msg.replyTo.content}`}
                                // w-0 + min-w-full — 한 줄 말줄임 인용이 말풍선 폭을 밀지 않는다. 폭은 본문이 정하고 인용은 그 안에서 줄인다
                                // (2026-12-09 기능 요청: 긴 글에 답장한 말풍선이 인용 길이만큼 넓어져 화면 왼쪽이 잘렸다 — tests/feature/mobile-bubble-overflow.spec.ts)
                                className="hidden w-0 min-w-full text-left max-md:in-data-[messenger]:mb-[6px] max-md:in-data-[messenger]:block max-md:in-data-[messenger]:border-b max-md:in-data-[messenger]:border-foreground/10 max-md:in-data-[messenger]:pb-[6px] max-md:in-data-[messenger]:text-[13px] max-md:in-data-[messenger]:leading-[18px] max-md:in-data-[messenger]:whitespace-normal enabled:cursor-pointer enabled:active:opacity-60"
                              >
                                <span className="block truncate font-semibold">{msg.replyTo.authorName}에게 답장</span>
                                <span className="block truncate text-muted-foreground">{msg.replyTo.content}</span>
                              </button>
                            )}
                            {msg.deletedAt ? (
                              msg.content
                            ) : msg.forward ? (
                              <ForwardedBody
                                forward={msg.forward}
                                comment={<MessageContent content={tidyBody(msg.forward.comment ?? "")} tasks={tasks} isMe={mine} />}
                                body={<MessageContent content={tidyBody(msg.forward.body)} tasks={tasks} isMe={mine} />}
                              />
                            ) : (
                              <MessageContent content={tidyBody(missing ? missingAttachmentRest(missing) : msg.files?.length ? visibleBody(msg.content) : msg.content)} tasks={tasks} isMe={mine} />
                            )}
                          </p>
                          {!msg.deletedAt && msg.files && msg.files.length > 0 && (
                            <MessageFiles files={msg.files} onPrimary={mine} messageId={msg.id} failed={pending && !!msg._failed} onRetry={onResend ? () => onResend(msg.id) : undefined} />
                          )}
                          {missing && <MissingAttachmentTile attachment={missing} onPrimary={mine} />}
                        </>
                      )}
                    </div>
                    {/* 폰 메신저는 시각을 말풍선 옆 아래에 둔다 */}
                    {(row.groupEnd || sideMark) && !pending && (
                      <span data-bubble-time className="hidden shrink-0 flex-col max-md:in-data-[messenger]:flex max-md:in-data-[messenger]:items-start">
                        {msg.editedAt && !msg.deletedAt && row.groupEnd && <EditedMark createdAt={msg.createdAt} editedAt={msg.editedAt} className="text-[10.5px]! leading-[13px]" />}
                        {sideMark ? (
                          <span className={`flex items-center gap-[5px] ${mine ? "flex-row-reverse" : ""}`}>
                            {row.groupEnd && <MessageTime iso={msg.createdAt} className="max-md:in-data-[messenger]:text-[10.5px] max-md:in-data-[messenger]:leading-[13px]" />}
                            {sideMark}
                          </span>
                        ) : (
                          <MessageTime iso={msg.createdAt} className="max-md:in-data-[messenger]:text-[10.5px] max-md:in-data-[messenger]:leading-[13px]" />
                        )}
                      </span>
                    )}
                    {/* 말풍선에 겹치지 않게 옆에 둔다. 손이 닿는 화면에서는 늘 보인다 */}
                    {!selectionMode && !pending && !msg.deletedAt && editingId !== msg.id && (
                      // 폰 메신저에서는 자리를 차지하면 말풍선 폭이 줄어 위에 겹쳐 띄운다. 안 보일 때는 눌리지 않게 한다
                      // 길게 눌러 연 메뉴는 붙잡아 둔다(글래스 판) — 밖을 누르거나 하나를 고르면 닫힌다
                      <div
                        data-message-actions={msg.id}
                        data-open={longPress.menuId === msg.id ? "" : undefined}
                        className={`flex shrink-0 gap-0.5 transition-opacity focus-within:opacity-100 group-hover/msg:opacity-100 max-md:in-data-[messenger]:absolute max-md:in-data-[messenger]:bottom-full max-md:in-data-[messenger]:z-10 max-md:in-data-[messenger]:rounded-lg max-md:in-data-[messenger]:group-hover/msg:pointer-events-auto max-md:in-data-[messenger]:focus-within:pointer-events-auto ${
                          longPress.menuId === msg.id
                            ? "glass rounded-lg opacity-100"
                            : "opacity-0 max-md:in-data-[messenger]:pointer-events-none max-md:in-data-[messenger]:bg-background max-md:in-data-[messenger]:shadow-sm"
                        } ${mine ? "max-md:in-data-[messenger]:right-0" : "max-md:in-data-[messenger]:left-0"}`}
                      >
                        {onReply && (
                          <button
                            type="button"
                            aria-label="답장"
                            title="답장"
                            onClick={() => {
                              longPress.closeMenu()
                              reply()
                            }}
                            className="rounded p-1 text-muted-foreground in-data-[messenger]:p-2 in-data-[messenger]:[&_svg]:size-[18px] hover:bg-muted"
                          >
                            <HugeiconsIcon icon={ArrowTurnBackwardIcon} size={13} />
                          </button>
                        )}
                        {/* 남의 주간보고 · 첨부 원본이 없는 글은 서버도 받지 않는다(lib/chat-forward-rules.ts) */}
                        {onForward && !missing && (isMe || !isWeeklyMessage(msg)) && (
                          <button
                            type="button"
                            aria-label="전달"
                            title="전달"
                            onClick={() => {
                              longPress.closeMenu()
                              onForward(albumIds)
                            }}
                            className="rounded p-1 text-muted-foreground in-data-[messenger]:p-2 in-data-[messenger]:[&_svg]:size-[18px] hover:bg-muted"
                          >
                            <HugeiconsIcon icon={ArrowTurnForwardIcon} size={13} />
                          </button>
                        )}
                        {/* 카톡에서 옮겨 온 글은 카톡 원문과 같아야 해 고치지 않는다(lib/message-edit.ts) */}
                        {/* 회의록 글은 글을 고치면 카드(회의록 행)와 어긋나 고치지 않는다 */}
                        {isMe && onEdit && !isKakaoMessage(msg) && !msg.meeting && !msg.forward && !isWeeklyMessage(msg) && (
                          <button
                            type="button"
                            aria-label="수정"
                            title="수정"
                            onClick={() => {
                              longPress.closeMenu()
                              setEditDraft(msg.content)
                              setEditingId(msg.id)
                            }}
                            className="rounded p-1 text-muted-foreground in-data-[messenger]:p-2 in-data-[messenger]:[&_svg]:size-[18px] hover:bg-muted"
                          >
                            <HugeiconsIcon icon={PencilEdit01Icon} size={13} />
                          </button>
                        )}
                        {isMe && onDelete && (
                          <button
                            type="button"
                            aria-label="삭제"
                            title="삭제"
                            disabled={busyId === msg.id}
                            onClick={() => {
                              longPress.closeMenu()
                              if (!window.confirm(albumIds.length > 1 ? `사진 ${msg.files?.length ?? albumIds.length}장을 지울까요? 자리는 남고 내용만 사라집니다.` : "이 메시지를 지울까요? 자리는 남고 내용만 사라집니다.")) return
                              setBusyId(msg.id)
                              void (async () => {
                                for (const id of albumIds) await onDelete(id)
                              })().finally(() => setBusyId(null))
                            }}
                            className="rounded p-1 text-muted-foreground in-data-[messenger]:p-2 in-data-[messenger]:[&_svg]:size-[18px] hover:bg-muted hover:text-destructive"
                          >
                            <HugeiconsIcon icon={Delete02Icon} size={13} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  {/* 묶음 중간 글에는 시각이 없어 점만 따로 단다(폰은 말풍선 옆 칸에 있다) */}
                  {!row.groupEnd && !pending && rowMark && <span className="flex px-0.5">{rowMark}</span>}
                  {changeLine}
                  {/* 시각은 묶음 끝 줄에만 있다 — 묶음 중간에서 고친 글도 고쳤음을 알 수 있게 따로 단다 */}
                  {!row.groupEnd && !pending && msg.editedAt && !msg.deletedAt && (
                    <EditedMark createdAt={msg.createdAt} editedAt={msg.editedAt} className="px-0.5" />
                  )}
                  {(row.groupEnd || (msg.task && msg.nextTaskId !== msg.task.id)) && (
                    <div className={`flex items-center gap-2 px-0.5 ${!pending && !msg.task ? "max-md:in-data-[messenger]:hidden" : ""}`}>
                      {row.groupEnd &&
                        (pending && msg._failed ? (
                          // 보내지 못했다 — 예전에는 「보내는 중」 으로 영원히 남아 다시 보낼 길이 없었다
                          <span className="flex flex-wrap items-center gap-x-1 text-[10.5px] text-destructive in-data-[messenger]:text-[12.5px]" role="alert">
                            <span>{msg._failed}</span>
                            {onResend && (
                              <button
                                type="button"
                                onClick={() => onResend(msg.id)}
                                className="inline-flex min-h-11 items-center rounded px-2 font-medium underline underline-offset-2 hover:bg-destructive/10"
                              >
                                다시 보내기
                              </button>
                            )}
                            {onDiscardFailed && (
                              <button
                                type="button"
                                onClick={() => onDiscardFailed(msg.id)}
                                className="inline-flex min-h-11 items-center rounded px-2 text-muted-foreground hover:bg-muted"
                              >
                                지우기
                              </button>
                            )}
                          </span>
                        ) : pending ? (
                          <span className="flex items-center gap-1 text-[10.5px] text-muted-foreground in-data-[messenger]:text-[12.5px]" aria-live="polite">
                            <Spinner className="h-2.5 w-2.5" />
                            보내는 중…
                          </span>
                        ) : (
                          <span className={`flex items-center ${rowMark ? "gap-1.5" : "gap-1"} max-md:in-data-[messenger]:hidden`}>
                            <MessageTime iso={msg.createdAt} className="text-[10.5px]" />
                            {rowMark}
                            {/* 고친 글임을 알린다 — 나중에 읽는 사람이 원문과 다름을 알아야 한다 */}
                            {msg.editedAt && !msg.deletedAt && <EditedMark createdAt={msg.createdAt} editedAt={msg.editedAt} />}
                          </span>
                        ))}
                      {msg.task && (row.groupEnd || msg.nextTaskId !== msg.task.id) && (
                        <Link href={`/tasks/${msg.task.id}`} onClick={(e) => e.stopPropagation()} title={msg.task.name}>
                          <Badge variant="outline" className="max-w-[180px] cursor-pointer truncate text-[10px] in-data-[messenger]:h-6 in-data-[messenger]:px-2.5 in-data-[messenger]:text-[12.5px] transition-colors hover:bg-primary/10">
                            #{msg.task.slug}
                          </Badge>
                        </Link>
                      )}
                    </div>
                  )}
                </div>
              </div>
              </SwipeReply>
            )
          })}
          {loadingNewer && (
            <div className="flex justify-center py-1">
              <BrandLoader className="h-4 w-4" size={20} />
            </div>
          )}
          {processingSlug && (
            <div className="flex items-center gap-2 rounded-lg bg-primary/5 border border-primary/10 px-3 py-2 animate-pulse">
              <div className="h-2 w-2 rounded-full bg-primary animate-bounce" />
              <span className="text-xs text-muted-foreground in-data-[messenger]:text-[14px]">
                <span className="font-medium text-primary">#{processingSlug}</span> 업무를 분석하고 있습니다...
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * 본문에서 링크로 만들 것들.
 *
 * 실제 대화를 보면 사람들이 URL(148건)과 `Z:\HADD Science\...` 같은 NAS 경로(27건)를
 * 그대로 붙여넣는다. 평문으로 두면 매번 복사해서 탐색기에 붙여야 한다.
 *
 * 순서가 중요하다 — URL 을 먼저 잡아야 주소 안의 `#`·`@` 가 멘션으로 오인되지 않는다.
 */
const TOKEN_RE = new RegExp(
  [
    "(https?://[^\\s<>\"']+)",                        // URL
    "([A-Za-z]:\\\\HADD Science\\\\[^\\n]*)",         // Z:\HADD Science\...
    "(\\\\\\\\[\\w.-]+\\\\HADD Science\\\\[^\\n]*)",   // \\서버\HADD Science\...
    // 멘션. 앞 글자가 영숫자·점이면 이메일 지역부라 사람 멘션이 아니다(a@b.com).
    "(#[a-z0-9가-힣-]+|(?<![A-Za-z0-9._%+-])@[a-z0-9가-힣]+)",
  ].join("|"),
  "gi",
)

/** 경로 끝에 붙은 문장부호는 경로가 아니다. */
function trimPathTail(p: string): string {
  return p.replace(/[\s.,!?)\]}"']+$/, "")
}

/**
 * NAS 경로가 어디서 끝나는지 정한다.
 *
 * 폴더 이름에 공백이 흔해서("62. HADD 홈페이지") 공백만으로는 끊을 수 없다.
 * 대신 **마지막 구분자 뒤 조각**에서 한국어 조사가 시작되면 거기서 자른다 —
 * "…\00. 회의록 에 넣어놨어요" 처럼 경로 뒤에 말이 이어지는 경우다.
 */
function cutPathTail(raw: string): string {
  const p = trimPathTail(raw)
  const sep = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"))
  if (sep < 0) return p
  const last = p.slice(sep + 1)
  // 조사·서술어가 공백 뒤에 붙은 자리를 찾는다
  const m = last.match(/\s(?:에|에서|에다|로|으로|을|를|은|는|이|가|와|과|의|도|만|까지|부터|한테|께)(?:\s|$)/)
  return m ? p.slice(0, sep + 1 + m.index!) : p
}

/** 메시지에 붙은 파일 — 이미지는 미리보기, 나머지는 형식 아이콘 · 이름 · 크기 카드. 채팅과 업무 스레드가 같이 쓴다. */
/** 받은 사진의 세로/가로 — 다시 그릴 때 받기 전부터 자리를 맞춘다. 파일 표에 크기가 없어 첫 표시는 4:3 으로 시작한다 */
const imageRatios = new Map<string, number>()
/** 사진 한 장이 그려지는 가장 넓은 폭(css px) — 말풍선 260, 폰 카드는 화면 폭 70%(390 폭에서 273) */
const IMAGE_CSS_WIDTH = 280

/**
 * 메시지에 붙은 사진 한 장. 폰의 전사 · 사람 방은 말풍선 없는 카드(화면 폭 70% · 모서리 13)이고 이름을 감춘다.
 * 비율은 받은 뒤 맞추고 높이 상한을 넘으면 잘라 보인다(찌그러지지 않는다). 묶음(tile)은 어느 화면에서나 정사각 칸이다.
 */
function ImageAttachment({ file: f, tile, onOpen, more = 0 }: { file: FileInfo; tile: boolean; onOpen?: () => void; more?: number }) {
  const uploading = f._uploading
  const [ratio, setRatio] = useState(() => imageRatios.get(f.id) ?? 0.75)
  // WebP 미리보기 → 못 받으면 원본 → 그것도 안 되면 「불러오지 못했어요」. 올리는 중에는 아직 미리보기가 없다
  const [stage, setStage] = useState<"thumb" | "original" | "failed">(uploading ? "original" : "thumb")
  const failed = stage === "failed"
  const fail = useCallback(() => setStage((s) => (s === "thumb" ? "original" : "failed")), [])
  const img = useRef<HTMLImageElement>(null)
  const measure = useCallback((el: HTMLImageElement) => {
    if (!el.naturalWidth) return
    const next = el.naturalHeight / el.naturalWidth
    imageRatios.set(f.id, next)
    setRatio(next)
  }, [f.id])
  // 서버가 그린 사진은 React 가 붙기 전에 이미 받았을 수 있다
  // naturalWidth 로 실패를 가르지 않는다 — srcset(480w)이면 아주 작은 그림은 잘 받아도 0 이다. 깨진 그림만 decode 가 거절한다
  useEffect(() => {
    const el = img.current
    if (!el?.complete || !el.currentSrc) return
    if (el.naturalWidth) measure(el)
    else el.decode().catch(fail)
  }, [measure, fail])
  return (
    <a
      href={uploading ? undefined : apiUrl(f.path)}
      target="_blank"
      rel="noopener noreferrer"
      data-attachment-image
      style={{ "--img-ratio": 1 / ratio } as React.CSSProperties}
      data-album-tile={tile || undefined}
      className={`${
        tile
          ? // 묶음 칸 — 줄(flex) 안에서 같은 폭 · 정사각. 모서리는 묶음 바깥 틀이 둥글린다
            "relative block aspect-square min-w-0 flex-1 overflow-hidden bg-muted"
          : `relative block rounded-md overflow-hidden max-w-[200px] in-data-[messenger]:max-w-[260px] border max-md:in-data-[chat-room-chrome]:rounded-[13px] max-md:in-data-[chat-room-chrome]:border-0 max-md:in-data-[chat-room-chrome]:bg-muted max-md:in-data-[chat-room-chrome]:aspect-(--img-ratio) max-md:in-data-[chat-room-chrome]:max-h-[420px] max-md:in-data-[chat-room-chrome]:min-h-[90px] max-md:in-data-[chat-room-chrome]:w-[calc(var(--app-vw)*0.7)] max-md:in-data-[chat-room-chrome]:max-w-none`
      } ${uploading ? (tile ? "" : "opacity-60") : "hover:opacity-90"} transition-opacity`}
      onClick={(e) => {
        e.stopPropagation()
        // 채팅방은 뷰어로 연다. ⌘ · Ctrl · 가운데 단추는 예전처럼 새 탭
        if (uploading || (onOpen && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0)) e.preventDefault()
        if (!uploading && onOpen && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) onOpen()
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- 인증이 필요한 첨부 라우트 */}
      <img
        ref={img}
        src={stage === "thumb" ? thumbUrl(f.id, IMAGE_CSS_WIDTH) : apiUrl(f.path)}
        srcSet={stage === "thumb" ? thumbSrcSet(f.id, IMAGE_CSS_WIDTH) : undefined}
        sizes={stage === "thumb" ? `${IMAGE_CSS_WIDTH}px` : undefined}
        alt={f.name}
        className={
          tile
            ? `absolute inset-0 size-full object-cover ${ratio > 1.5 ? "object-top" : ""} ${failed ? "hidden" : ""}`
            : `w-full h-auto max-md:in-data-[chat-room-chrome]:size-full max-md:in-data-[chat-room-chrome]:object-cover ${ratio > 1.5 ? "max-md:in-data-[chat-room-chrome]:object-top" : ""} ${failed ? "max-md:in-data-[chat-room-chrome]:hidden" : ""}`
        }
        loading="lazy"
        onLoad={(e) => measure(e.currentTarget)}
        onError={fail}
      />
      {failed && (
        <span data-attachment-failed className={`items-center justify-center p-2 text-center text-[13px] leading-[18px] text-muted-foreground ${tile ? "absolute inset-0 flex text-[11px] leading-[15px]" : "hidden max-md:in-data-[chat-room-chrome]:flex max-md:in-data-[chat-room-chrome]:absolute max-md:in-data-[chat-room-chrome]:inset-0"}`}>
          사진을 불러오지 못했어요
        </span>
      )}
      {more > 0 && (
        <span data-album-more className="absolute inset-0 flex items-center justify-center bg-black/45 text-[20px] font-semibold text-white">
          +{more}
        </span>
      )}
      {/* 이름 줄 — 묶음 칸은 이름을 감추고, 올리는 중에만 칸 아래에 「업로드 중」 을 겹쳐 둔다 */}
      <div
        className={`relative px-1.5 py-0.5 text-[10px] in-data-[messenger]:text-[12.5px] text-muted-foreground bg-background/80 truncate overflow-hidden ${
          tile
            ? "hidden"
            : uploading ? "max-md:in-data-[chat-room-chrome]:absolute max-md:in-data-[chat-room-chrome]:inset-x-0 max-md:in-data-[chat-room-chrome]:bottom-0" : "max-md:in-data-[chat-room-chrome]:hidden"
        }`}
      >
        {uploading && (
          <div className="absolute inset-0 bg-primary/20 animate-[gauge_1.5s_ease-in-out_infinite]" />
        )}
        <span className="relative">{uploading ? "업로드 중..." : f.name}</span>
      </div>
    </a>
  )
}

/**
 * 연달아 붙은 사진 묶음 — 카톡 「묶어 보내기」 처럼 정사각 칸 한 덩어리. 줄 나누기는 옴니스 답의 사진 묶음과 같다(lib/photo-album.ts albumRows: 3장 줄 기본, 1장만 남는 줄 없음).
 * 폭은 사진 한 장과 맞춘다 — 폰 전사 · 사람 방은 화면 폭 70%, 메신저 말풍선 260, 그 밖(업무 스레드 옆 칸 등) 240.
 */
function PhotoAlbumGrid({ files, openOf }: { files: FileInfo[]; openOf: (f: FileInfo) => (() => void) | undefined }) {
  const { shown, more } = albumTiles(files.length)
  const visible = files.slice(0, shown)
  const sizes = albumRows(visible.length)
  const rows = sizes.map((n, r) => {
    const start = sizes.slice(0, r).reduce((a, b) => a + b, 0)
    return visible.slice(start, start + n)
  })
  const sending = files.some((f) => f._uploading)
  return (
    <div
      data-attachment-grid
      data-album-uploading={sending || undefined}
      aria-label={`사진 ${files.length}장`}
      className="relative flex w-[240px] max-w-full flex-col gap-[2px] overflow-hidden rounded-lg in-data-[messenger]:w-[260px] max-md:in-data-[chat-room-chrome]:w-[calc(var(--app-vw)*0.7)] max-md:in-data-[chat-room-chrome]:rounded-[13px]"
    >
      {rows.map((row) => (
        <div key={row[0].id} className="flex gap-[2px]">
          {row.map((g) => (
            <ImageAttachment key={g.id} file={g} tile onOpen={openOf(g)} more={more > 0 && g === visible.at(-1) ? more : 0} />
          ))}
        </div>
      ))}
      {sending && <AlbumUploading files={files} />}
    </div>
  )
}

/**
 * 묶음을 올리는 동안 — 격자 위에 옅은 막과 가운데 원(진행 테두리 · X), 그 아래 「1 / 6」(다 올라간 장 / 전체).
 * X 는 남은 장을 모두 멈추고 말풍선을 거둔다(components/chat/chat-panel.tsx runAlbumUpload)
 */
function AlbumUploading({ files }: { files: FileInfo[] }) {
  const keys = useMemo(() => files.map((f) => f.id), [files])
  const sizes = useMemo(() => files.map((f) => f.size), [files])
  const { done, ratio } = useUploadsSummary(keys, sizes)
  const r = 26
  const c = 2 * Math.PI * r
  return (
    <div data-album-progress className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-black/35">
      <button
        type="button"
        data-album-cancel
        aria-label="사진 보내기 취소"
        onClick={(e) => {
          e.stopPropagation()
          cancelAllUploads(files.filter((f) => f._uploading).map((f) => f.id))
        }}
        className="relative flex size-[60px] items-center justify-center rounded-full bg-black/30 text-white backdrop-blur-md transition-transform active:scale-95"
      >
        <svg viewBox="0 0 60 60" aria-hidden className="absolute inset-0 size-full -rotate-90">
          <circle cx="30" cy="30" r={r} fill="none" strokeWidth="2.5" className="stroke-white/30" />
          <circle cx="30" cy="30" r={r} fill="none" strokeWidth="2.5" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - ratio)} className="stroke-white transition-[stroke-dashoffset] duration-200 motion-reduce:transition-none" />
        </svg>
        <HugeiconsIcon icon={Cancel01Icon} size={22} aria-hidden />
      </button>
      <span data-album-count className="text-[13px] font-semibold tabular-nums text-white [text-shadow:0_1px_3px_rgb(0_0_0/0.5)]">
        {done} / {files.length}
      </span>
    </div>
  )
}

/** 메시지에 붙은 파일 — 이미지는 미리보기, 나머지는 형식 아이콘 · 이름 · 크기 카드. 채팅과 업무 스레드가 같이 쓴다. */
export function MessageFiles({
  files,
  onPrimary = false,
  messageId,
  failed = false,
  onRetry,
}: {
  files: FileInfo[]
  onPrimary?: boolean
  messageId?: string
  /** 보내는 카드가 올리기 · 보내기에 실패했다 — 카드에 「다시 보내기」 */
  failed?: boolean
  onRetry?: () => void
}) {
  const viewer = usePhotoViewer()
  const download = useRoomDownload()
  // 한 글에 여러 사진 · 파일 — 「모두 저장」(서랍이 있는 방만). 폰의 사진은 공유 시트, 나머지는 zip(lib/room-download/client.ts)
  const saveAll = download && files.length >= 2 && !files.some((f) => f._uploading)
  // 묶음으로 합친 사진은 실린 글로 연다 — 뷰어는 묶음 전체를 넘겨 본다(chat-photo-viewer)
  const openOf = (f: FileInfo) => {
    const id = f._messageId ?? messageId
    return viewer && id ? () => viewer.open(id, f.id) : undefined
  }
  // 그 자리에서 열리는 형식만 미리보기를 그린다 — 나머지(SVG 등)는 내려받기로 나가 이미지가 깨진다
  // 큰 첨부 사진은 카드로 — 말풍선이 원본 수백 MB 를 부르지 않게
  const isImage = isChatAlbumImage
  // 연달아 붙은 사진은 한 묶음 — PC · 폰, 모든 방에서 정사각 격자 한 덩어리(2026-12-14). 올리는 중인 칸도 격자 안에 있다
  const groups: FileInfo[][] = []
  for (const f of files) {
    const last = groups.at(-1)
    if (last && isImage(f) && isImage(last[0])) last.push(f)
    else groups.push([f])
  }
  return (
    <div className="mt-1.5 flex max-w-full flex-col gap-1.5 max-md:in-data-[chat-room-chrome]:mt-0 max-md:in-data-[chat-room-chrome]:gap-[6px]">
      {groups.map((group) => {
        const f = group[0]
        if (isImage(f)) {
          if (group.length === 1) return <ImageAttachment key={f.id} file={f} tile={false} onOpen={openOf(f)} />
          return <PhotoAlbumGrid key={f.id} files={group} openOf={openOf} />
        }
        // 파일은 카톡처럼 한 장씩 — 받기 · 진행률 · 열기 · 공유(components/chat/file-card.tsx). 폰 · PC 가 같은 카드다
        return <FileCard key={f.id} file={f} uploading={f._uploading} mine={onPrimary} failed={failed} onRetry={onRetry} />
      })}
      {saveAll && (
        // 숨김(2026-11-13) — 여러 개 받기는 방 서랍에서 골라 받는다. 코드는 남겨 둔다
        <button
          type="button"
          hidden
          data-save-all
          onClick={(e) => {
            e.stopPropagation()
            void startRoomDownload({ roomId: download.roomId, roomName: download.roomName, fileIds: files.map((f) => f.id) })
          }}
          className="touch-target glass inline-flex h-8 w-fit items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium text-foreground"
        >
          <HugeiconsIcon icon={Download04Icon} size={14} aria-hidden />
          모두 저장 · {files.length}개
        </button>
      )}
    </div>
  )
}

export function MessageContent({ content, tasks, isMe = false }: { content: string; tasks: TaskRef[]; isMe?: boolean }) {
  // 링크 · 경로는 밑줄 글자, @사람 · #업무는 옅은 칩 — 본문과 한눈에 구분된다
  const mentionClass = isMe
    ? "font-medium text-white/90 underline decoration-white/40 hover:decoration-white in-data-[messenger]:text-blue-700 in-data-[messenger]:decoration-blue-700/40 dark:in-data-[messenger]:text-blue-300 dark:in-data-[messenger]:decoration-blue-300/40"
    : "font-medium text-blue-700 dark:text-blue-300 hover:underline"
  const chipClass = isMe
    ? "rounded bg-white/20 px-1 py-px font-medium text-white hover:bg-white/30 in-data-[messenger]:bg-blue-50 in-data-[messenger]:text-blue-700 dark:in-data-[messenger]:bg-blue-950/50 dark:in-data-[messenger]:text-blue-300"
    : "rounded bg-blue-50 px-1 py-px font-medium text-blue-700 hover:bg-blue-100 dark:bg-blue-950/50 dark:text-blue-300 dark:hover:bg-blue-900/60"

  const parts: React.ReactNode[] = []
  const regex = TOKEN_RE
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = regex.exec(content)) !== null) {
    if (match.index > lastIndex) {
      parts.push(content.slice(lastIndex, match.index))
    }

    const token = match[0]

    // 바깥 링크 — 새 탭에서 연다
    if (/^https?:\/\//i.test(token)) {
      const url = trimUrlTail(token)
      parts.push(
        <a
          key={match.index}
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className={mentionClass}
          onClick={(e) => e.stopPropagation()}
        >
          {url}
        </a>,
      )
      if (token.length > url.length) parts.push(token.slice(url.length))
      lastIndex = match.index + match[0].length
      continue
    }

    // NAS 경로 — 옴니스가 중계해 연다. 브라우저는 NAS 에 직접 붙지 못한다.
    if (/HADD Science/i.test(token) && /[\\/]/.test(token)) {
      const raw = cutPathTail(token)
      parts.push(
        <Link
          key={match.index}
          href={`/omnis/nas?path=${encodeURIComponent(raw)}`}
          className={mentionClass}
          title="사내 시놀로지에서 열기"
          onClick={(e) => e.stopPropagation()}
        >
          {raw}
        </Link>,
      )
      if (token.length > raw.length) parts.push(token.slice(raw.length))
      lastIndex = match.index + match[0].length
      continue
    }

    if (token.startsWith("#")) {
      const slug = token.slice(1)
      const task = tasks.find((t) => t.slug === slug)
      if (task) {
        parts.push(
          <Link
            key={match.index}
            href={`/tasks/${task.id}`}
            className={chipClass}
            title={task.name}
            onClick={(e) => e.stopPropagation()}
          >
            {token}
          </Link>
        )
      } else {
        parts.push(<span key={match.index} className={chipClass}>{token}</span>)
      }
    } else {
      parts.push(<span key={match.index} className={chipClass}>{token}</span>)
    }
    lastIndex = match.index + match[0].length
  }

  if (lastIndex < content.length) {
    parts.push(content.slice(lastIndex))
  }

  return <>{parts}</>
}

/** 업무 생성 시 채팅에 표시되는 프리뷰 카드 */
function TaskCreatedCard({
  task,
  fallbackId,
  createdAt,
}: {
  task: Message["task"]
  fallbackId: string
  createdAt: string
}) {
  const href = `/tasks/${task?.id ?? fallbackId}`
  const statusLabel = task?.status ? TASK_STATUS_LABELS[task.status] ?? task.status : null
  const deadlineLabel = task?.deadline ? format(new Date(task.deadline), "M월 d일") : null
  const checklistCount = task?._count?.checklists ?? 0
  const owners = (task?.assignees ?? []).map((a) => a.user.name).join(", ")

  return (
    <div className="flex flex-col items-center gap-1 py-1">
      <Link
        href={href}
        onClick={(e) => e.stopPropagation()}
        className="group flex w-full max-w-[88%] flex-col gap-2 rounded-xl border border-primary/25 bg-primary/[0.04] px-3.5 py-3 in-data-[messenger]:gap-2.5 in-data-[messenger]:rounded-2xl in-data-[messenger]:px-[18px] in-data-[messenger]:py-[14px] transition-colors hover:border-primary/45 hover:bg-primary/[0.07]"
      >
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-primary in-data-[messenger]:text-[13.5px]">
          <HugeiconsIcon icon={Task01Icon} size={13} className="in-data-[messenger]:size-[17px]" />
          새 업무가 생성되었습니다
        </div>

        <div className="text-[13px] font-semibold leading-snug text-foreground in-data-[messenger]:text-[16.5px]">
          {task?.name ?? "업무"}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {task?.slug && (
            <Badge variant="outline" className="text-[10px] in-data-[messenger]:h-6 in-data-[messenger]:text-[12.5px]">
              #{task.slug}
            </Badge>
          )}
          {statusLabel && (
            <span
              className={`rounded px-1.5 py-0.5 text-[10px] font-medium in-data-[messenger]:text-[12.5px] ${
                (task?.status && TASK_STATUS_COLORS[task.status]) ||
                "bg-muted text-muted-foreground"
              }`}
            >
              {statusLabel}
            </span>
          )}
          {task?.priority && (
            <span className="text-[10px] text-muted-foreground in-data-[messenger]:text-[12.5px]">
              {PRIORITY_LABELS[task.priority] ?? task.priority}
            </span>
          )}
        </div>

        {(owners || deadlineLabel || checklistCount > 0) && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10.5px] text-muted-foreground in-data-[messenger]:text-[13px]">
            {owners && <span>담당 {owners}</span>}
            {deadlineLabel && <span>마감 {deadlineLabel}</span>}
            {checklistCount > 0 && <span>체크리스트 {checklistCount}개</span>}
          </div>
        )}

        <span className="text-[10.5px] font-medium text-primary opacity-70 in-data-[messenger]:text-[13px] transition-opacity group-hover:opacity-100">
          업무 상세 보기 →
        </span>
      </Link>
      <span className="text-[10px] text-muted-foreground in-data-[messenger]:text-[12.5px]">
        {format(new Date(createdAt), "HH:mm")}
      </span>
    </div>
  )
}

