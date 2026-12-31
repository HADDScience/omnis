"use client"

import { useState, useCallback, useEffect, useMemo, useRef, useLayoutEffect } from "react"
import { toast } from "sonner"
import { MessageList } from "@/components/chat/message-list"
import { TodayEntry } from "@/components/today-sheet/today-entry"
import type { MeetingNoteTarget } from "@/components/chat/meeting-note-sheet"
import { useCollectMarks } from "@/components/collect/use-collect-marks"
import type { TaskPlan } from "@/lib/task-series"
import { MessageInput } from "@/components/chat/message-input"
import { CHAT_DELETED_TEXT, CHAT_PAGE_SIZE } from "@/lib/constants"
import { apiUrl, BASE_PATH } from "@/lib/base-path"
import { RoomLoadingBar } from "@/components/messenger/room-loading-bar"
import { MessageSkeleton } from "@/components/messenger/room-skeleton"
import { useVisibleInterval } from "@/hooks/use-visible-interval"
import { useRoomListNudge } from "@/hooks/use-room-list-nudge"
import { createSerialQueue } from "@/lib/serial-queue"
import { reportIncident } from "@/lib/report-client-error"
import { UploadCancelled, cancelLargeUpload, largeUploadId, largeUploadSnapshot, startLargeUpload, subscribeLargeUploads, type UploadedFile } from "@/lib/large-upload/client"
import { UploadAborted, cancelAllUploads, clearUpload, onCancelUpload, setUploadProgress as setCardProgress, uploadSmallFile } from "@/lib/upload-progress"
import { isLargeUpload, largeUploadClientEnabled } from "@/lib/large-upload/rules"
import { isChatAlbumImage } from "@/lib/photo-album"
import { ALBUM_MAX } from "@/lib/file-access"
import { noteRoomFirstMessage, noteAttachAttempt, noteUiSend, trackUi } from "@/lib/ui-metrics/client"
import { useForwardSheet } from "@/components/chat/forward-sheet"
import { ChatSearch } from "@/components/chat/chat-search"
import { ChatPhotoViewer, type DrawerControl } from "@/components/photo-viewer/chat-photo-viewer"
import { serverTimeOf, writeSnapshot } from "@/lib/room-snapshot"
import { applyChanges, encodeCursor, mergeIncoming } from "@/lib/chat-cursor"
import { afterNewer, afterPoll, beginJump, isJumped, landJump, newerCursor, pollAccepted, restart, sameGen, startCursors, type FeedCursors } from "@/lib/chat-jump"
import { anchoredMessageId } from "@/lib/answer-actions"
import { REPLY_TARGET_MISSING, aroundFailureMessage, replyJump } from "@/lib/reply-jump"

const noop = () => {}

interface Message {
  id: string
  content: string
  createdAt: string
  isTaskInstruction: boolean
  author: { id: string; name: string }
  task?: { id: string; name: string; slug: string } | null
  /** 고친 시각 · 지운 시각 · 답장 대상 (2026-09-16) */
  editedAt?: string | null
  /** 화면에 보이는 것이 바뀐 시각 — 폴링이 같은 변경을 두 번 끼우지 않게 비교한다(2026-10-30) */
  changedAt?: string | null
  deletedAt?: string | null
  replyTo?: { id: string; authorName: string; content: string; deleted?: boolean } | null
  files?: { id: string; name: string; path: string; size: number; mimeType: string }[]
  _settled?: boolean
  /** 서버가 돌려준 화면 id — 응답이 끊긴 말풍선과 폴링으로 들어온 진짜 글을 잇는다 */
  clientId?: string | null
  /** 보내는 중 말풍선의 화면 id */
  _clientId?: string
  /** 보내지 못한 말풍선 — 까닭. 다시 보내기 · 지우기를 띄운다 */
  _failed?: string
}

interface User {
  id: string
  name: string
}

interface ChatPanelProps {
  roomId: string
  initialMessages: Message[]
  currentUserId: string
  onTaskUpdated?: () => void
  /** `/업무` — plan 은 「업무 지시」 폼에서 온 것만 있다 */
  onSlashTaskCommand?: (raw: string, plan?: TaskPlan) => void
  /** ?taskId= URL 필터 — 해당 업무 관련 메시지만 노출 */
  filterTaskId?: string | null
  /** 검색창 — 여는 버튼은 패널 머리(right-panel)에 있다 */
  searchOpen?: boolean
  onSearchOpenChange?: (open: boolean) => void
  /** 단축키(⌘⇧F)를 누를 때마다 오른다 — 검색칸을 다시 고른다 */
  searchFocus?: number
  /**
   * 사람끼리 방(1:1 · 단톡) — @ 후보는 그 방 참여자만, # 업무 · 파일 후보는 끈다.
   * 이 방 글은 업무에 붙지 않고(서버가 업무 연결을 하지 않는다) 파일 목록은 방을 가리지 않아서다.
   * `/업무` · 「업무 지시」 는 onSlashTaskCommand 를 준 방에서만 켠다(2026-12-30)
   */
  people?: { members: User[] }
  /** 메신저 방 키 — loading 입력창에 쓴 글을 이어받는다(lib/chat-entry.ts). 오른쪽 패널은 비운다 */
  handoffKey?: string
  /**
   * initialMessages 가 이 서버 시각까지의 글이다. 비우지 않고 그대로 그린 채 새 글 · 고친 글만 받는다.
   * 없으면(오른쪽 패널 — 레이아웃이 오래전에 준 글) 처음 읽기에서 최신 한 페이지로 갈아 끼운다
   */
  resume?: { checkedAt: string; fromSnapshot?: boolean }
  /** 서버 페이지 없이 그린 방 — 권한이 빠졌으면 onRoomGone. 세션이 끝났으면 로그인으로 보낸다 */
  live?: { onRoomGone: () => void; snapshotKey: string }
  /** 방 서랍(사진 · 파일 · 링크 · 참여자) — 전사 · 사람 방이 머리의 ≡ 로 연다. 서랍은 사진 뷰어 곁에 그린다 */
  drawer?: DrawerControl
}

// 사람끼리 방은 업무 · 파일 후보가 없다. MessageInput 의 기본값([])은 그릴 때마다 새 배열이라
// 후보 계산 effect 가 setState 를 되풀이해 무한 갱신이 났다(대화상자를 열면 터졌다) — 같은 배열을 넘긴다
const NO_TASKS: { id: string; name: string; slug: string; status?: string }[] = []
const NO_FILES: { id: string; name: string; path: string; mimeType: string }[] = []

/** 커서로 쓰는 두 칸 — 시각만 들고 있으면 같은 시각의 글이 빠진다(lib/chat-cursor.ts) */
type CursorEdge = { createdAt: string; id: string }
const edgeOf = (m: { createdAt: string; id: string }): CursorEdge => ({ createdAt: m.createdAt, id: m.id })
/** 아직 서버 id 가 없는 보내는 중 말풍선 */
const isLocal = (m: { id: string }) => m.id.startsWith("temp-")

/** 다시 보내기에 쓰는 요청 본문 — 같은 clientId 로 보내야 서버가 두 번 저장하지 않는다 */
type SendPayload = {
  roomId: string
  content: string
  taskId?: string
  fileIds: string[]
  fileNames: string[]
  replyToId?: string
  clientId: string
}

/** 첨부 단계에서 멈췄다는 표시 — 이 오류는 MessageInput 까지 그대로 던진다(쓴 글 · 첨부를 남긴다) */
class SendStopped extends Error {}

let tempSeq = 0
/** 고른 파일 중 사진 묶음에 들어갈 것 — 말풍선이 사진으로 그리는 것과 같은 규칙(lib/photo-album.ts) */
const isAlbumPick = (f: File) => isChatAlbumImage({ mimeType: f.type, size: f.size })

/** 글 API 폴링 한 번의 상한(app/api/chat/messages/route.ts) */
const POLL_LIMIT = 200

/**
 * 폴링으로 진짜 글이 들어왔으면 그 글의 보내는 중 · 실패 말풍선을 걷는다.
 * 응답만 끊긴 글은 서버에 저장돼 있어서, 이것이 없으면 실패 말풍선과 진짜 글이 둘 다 보인다
 */
function dropEchoed(list: Message[]): Message[] {
  const echoed = new Set(list.flatMap((m) => (!isLocal(m) && m.clientId ? [m.clientId] : [])))
  if (echoed.size === 0) return list
  const next = list.filter((m) => !(isLocal(m) && m._clientId && echoed.has(m._clientId)))
  return next.length === list.length ? list : next
}

export function ChatPanel({
  roomId,
  initialMessages,
  currentUserId,
  onTaskUpdated,
  onSlashTaskCommand,
  filterTaskId,
  searchOpen = false,
  onSearchOpenChange,
  searchFocus = 0,
  people,
  handoffKey,
  resume,
  live,
  drawer,
}: ChatPanelProps) {
  const [messages, setMessages] = useState<Message[]>(initialMessages)
  const [hasMoreOlder, setHasMoreOlder] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [users, setUsers] = useState<User[]>([])
  // status 는 # 자동완성이 진행 중 · 완료를 나눠 보여 주는 데 쓴다 (/api/tasks 가 이미 준다)
  const [tasks, setTasks] = useState<{ id: string; name: string; slug: string; status?: string }[]>([])
  const [uploadedFiles, setUploadedFiles] = useState<{ id: string; name: string; path: string; mimeType: string }[]>([])
  const [processing, setProcessing] = useState<string | null>(null)
  const [uploadProgress, setUploadProgress] = useState<Map<string, number>>(new Map()) // msgId → 0~100
  // 답장 대상 — 입력창 위에 한 줄로 물고 있다가 보낼 때 함께 넘긴다
  const [replyTo, setReplyTo] = useState<{ id: string; authorName: string; content: string } | null>(null)
  /** 보내는 중인 글 수 — 하나라도 있으면 폴링을 쉰다(줄에서 기다리는 글까지) */
  const sendsInFlight = useRef(0)
  /** 사진을 올리는 동안 다음 글을 보내도 쓴 순서대로 서버에 닿는다 */
  const sendQueue = useRef(createSerialQueue())
  // 검색 결과 보기 — 최신이 아닌 자리를 보고 있다. 폴링을 멈추고, 아래로 스크롤하면 뒤를 이어 붙인다
  // 점프 중인지는 커서(feed.jumpEnd)가 정한다 — 이 상태는 화면 표시용
  const [jumped, setJumped] = useState(false)
  const [hasMoreNewer, setHasMoreNewer] = useState(false)
  const [loadingNewer, setLoadingNewer] = useState(false)
  const [highlight, setHighlight] = useState<{ id: string; n: number; typing?: boolean } | null>(null)

  const resumeRef = useRef(resume)
  // 이어 받기의 첫 응답을 봤는가 — 그 응답이 한도(200건)에 걸렸으면 뒤의 글을 놓친다
  const resumeChecked = useRef(false)
  const fetchRef = useRef<(() => Promise<void>) | null>(null)
  // 처음 읽기를 기다리는 동안 — 빈 방이라고 말하지 않는다
  const [waitingFirst, setWaitingFirst] = useState(initialMessages.length === 0)
  // 스켈레톤을 한 번이라도 그렸다 — 글이 오면 같은 자리에서 흐리게 나타나게(목업 b-3). 저장본 · 서버 글로 바로 열면 그대로
  const [sawSkeleton, setSawSkeleton] = useState(false)
  // 저장본을 보여 주는 동안 — 새 글을 받는 중임을 알린다
  const [syncing, setSyncing] = useState(!!resume?.fromSnapshot && initialMessages.length > 0)
  const liveRef = useRef(live)
  // 저장본이 반영한 서버 시각. 서버에서 한 번 확인하기 전에는 저장하지 않는다.
  // 글이 바뀔 때만 쓴다 — 폴링마다 쓰면 3초마다 IndexedDB 에 글 30개를 다시 적는다
  const snapshotAt = useRef<string | null>(null)
  const [confirmed, setConfirmed] = useState(false)

  // 기기에 저장 — 다음에 이 방을 열 때 서버를 기다리지 않고 바로 그린다(lib/room-snapshot.ts).
  // 업무로 거른 목록 · 검색 점프 중의 목록은 「이 방의 최근 글」 이 아니라 저장하지 않는다
  useEffect(() => {
    if (filterTaskId || jumped || !confirmed || !snapshotAt.current || messages.length === 0) return
    writeSnapshot(currentUserId, liveRef.current?.snapshotKey ?? `room:${roomId}`, {
      messages: messages.filter((m) => !isLocal(m)),
      checkedAt: snapshotAt.current,
      membersOnly: !!people,
    })
  }, [messages, confirmed, roomId, currentUserId, filterTaskId, jumped, people])

  // 폰 메신저는 머리 · 입력창이 글 위에 뜬다 — 검색 줄 · 입력창 높이를 재서 글 칸 위아래 여백(CSS 변수)으로 넘긴다.
  // 높이가 바뀌어도 보던 자리를 지킨다(맨 아래였으면 맨 아래). 넓은 화면은 이 변수를 쓰지 않는다
  const chromeRoot = useRef<HTMLDivElement>(null)
  const composerBox = useRef<HTMLDivElement>(null)
  /** 답장 — 답장 단추 · 폰에서 글을 오른쪽으로 민 것(swipe-reply.tsx) 모두. 그 글을 물고 입력창에 포커스 —
   *  손가락을 뗀 그 자리(사용자 몸짓 안)에서 바로 focus() 해야 폰 키보드가 뜬다 */
  const replyAndFocus = useCallback((m: { id: string; authorName: string; content: string }) => {
    setReplyTo(m)
    composerBox.current?.querySelector<HTMLTextAreaElement>("textarea")?.focus({ preventScroll: true })
  }, [])
  const searchBox = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const root = chromeRoot.current
    const composer = composerBox.current
    if (!root || !composer || !root.closest("[data-messenger]")) return
    const measure = () => {
      const list = root.querySelector<HTMLElement>("[data-keep-bottom]")
      const fromBottom = list ? list.scrollHeight - list.clientHeight - list.scrollTop : 0
      root.style.setProperty("--room-bottom-h", `${composer.offsetHeight}px`)
      root.style.setProperty("--room-search-h", `${searchBox.current?.offsetHeight ?? 0}px`)
      if (list) list.scrollTop = list.scrollHeight - list.clientHeight - fromBottom
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(composer)
    if (searchBox.current) observer.observe(searchBox.current)
    return () => observer.disconnect()
  }, [searchOpen])

  // 방을 누른 뒤 첫 글이 그려질 때까지 — 사용 기록(lib/ui-metrics). 숫자만 남는다
  const hasMessages = messages.length > 0
  useEffect(() => {
    if (!hasMessages) return
    const frame = requestAnimationFrame(() => noteRoomFirstMessage(!!resumeRef.current?.fromSnapshot))
    return () => cancelAnimationFrame(frame)
  }, [hasMessages])

  // 폴링 커서 · 점프 목록의 끝 · 세대(lib/chat-jump.ts). 폴링 커서가 비어 있으면 다음 읽기가 최신 한 페이지로 갈아 끼운다.
  // 목록을 갈아 끼울 때마다 세대를 올린다 — 그 전에 떠난 요청의 응답은 버린다(점프 뒤에 온 폴링이 구멍을 냈다, 2026-12-08)
  const feed = useRef<FeedCursors>(
    startCursors(initialMessages.length > 0 ? edgeOf(initialMessages[initialMessages.length - 1]) : null)
  )

  // 남이 고치거나 지운 글을 마지막으로 물어본 서버 시각 — 화면 시계가 아니라 서버가 돌려준 값을 쓴다
  const changesCheckedAt = useRef<string | null>(null)

  // 이 방에서 본 글 — 폴링은 커서보다 조금 앞부터 겹쳐 읽으므로 응답에 글이 있어도 새 글이 아닐 수 있다.
  // 진짜 새 글일 때만 왼쪽 목록을 다시 읽는다
  const nudgeRoomList = useRoomListNudge()
  const [seenIds] = useState(() => new Set(initialMessages.map((m) => m.id)))

  const fetchMessages = useCallback(async () => {
    if (sendsInFlight.current > 0 || isJumped(feed.current)) return
    const gen = feed.current.gen
    const cursor = feed.current.poll
    try {
      const params = new URLSearchParams({ roomId })
      if (cursor) {
        params.set("after", encodeCursor(cursor))
        params.set("changes", "1")
        if (changesCheckedAt.current) params.set("changesSince", changesCheckedAt.current)
      }
      if (filterTaskId) params.set("taskId", filterTaskId)

      const res = await fetch(apiUrl(`/api/chat/messages?${params.toString()}`))
      if (liveRef.current) {
        if (res.status === 401) {
          window.location.assign(`${BASE_PATH}/login`)
          return
        }
        if (res.status === 403 || res.status === 404) {
          liveRef.current.onRoomGone()
          return
        }
      }
      if (!res.ok) return
      const body = await res.json()
      // 떠난 뒤에 목록이 바뀌었다(점프 · 최신으로 · 업무 바꿈) — 이 응답은 지금 목록의 것이 아니다
      if (!pollAccepted(feed.current, gen)) return
      // 폴링(changes=1)은 { messages, changed, checkedAt }, 첫 읽기는 배열
      const newMsgs: Message[] = Array.isArray(body) ? body : body.messages
      // 저장 시각 뒤로 글이나 고친 글이 응답 한도만큼 쌓였으면 이어 붙이지 않고 최신 한 페이지로 갈아 끼운다
      if (resumeRef.current && !resumeChecked.current && !Array.isArray(body) && (newMsgs.length >= POLL_LIMIT || body.changed.length >= POLL_LIMIT)) {
        resumeChecked.current = true
        feed.current = restart(feed.current)
        void fetchRef.current?.()
        return
      }
      resumeChecked.current = true
      snapshotAt.current = Array.isArray(body) ? serverTimeOf(res) : body.checkedAt
      setConfirmed(true)
      const unseen = newMsgs.filter((m) => !seenIds.has(m.id))
      if (unseen.length > 0) {
        for (const m of unseen) seenIds.add(m.id)
        nudgeRoomList()
      }
      if (!Array.isArray(body)) {
        changesCheckedAt.current = body.checkedAt
        if (body.changed.length > 0) setMessages((prev) => applyChanges(prev, body.changed as Message[]))
      }

      if (!cursor) {
        // 초기 로드: 최신 페이지로 교체. 보내는 중 · 보내지 못한 말풍선은 남긴다 — 빈 방에서 보낸 글은 커서가 없어
        // 다음 폴링이 이 길로 와서, 예전에는 실패 말풍선까지 지워 다시 보낼 길이 사라졌다
        setMessages((prev) => dropEchoed([...newMsgs, ...prev.filter(isLocal)]))
        feed.current = afterPoll(feed.current, newMsgs.map(edgeOf))
        setHasMoreOlder(newMsgs.length >= CHAT_PAGE_SIZE)
      } else if (newMsgs.length > 0) {
        // 이후: 새 메시지만 추가. 서버는 커서보다 조금 앞부터 겹쳐 준다 — 늦게 커밋된 글은 제자리에 끼운다
        setMessages((prev) => dropEchoed(mergeIncoming(prev, newMsgs, isLocal)))
        feed.current = afterPoll(feed.current, newMsgs.map(edgeOf))
      }
    } catch {
      /* ignore */
    } finally {
      setWaitingFirst(false)
      setSyncing(false)
    }
  }, [roomId, filterTaskId, seenIds, nudgeRoomList])

  // 무한 스크롤 — 현재 가장 오래된 메시지보다 이전 메시지 한 페이지를 앞에 붙임
  const loadOlder = useCallback(async () => {
    if (loadingOlder || !hasMoreOlder) return
    const oldest = messages.find((m) => !isLocal(m))
    if (!oldest) return
    setLoadingOlder(true)
    const gen = feed.current.gen
    try {
      const params = new URLSearchParams({ roomId, before: encodeCursor(oldest) })
      if (filterTaskId) params.set("taskId", filterTaskId)
      const res = await fetch(apiUrl(`/api/chat/messages?${params.toString()}`))
      if (!res.ok) return
      const older: Message[] = await res.json()
      // 그 사이 목록을 갈아 끼웠다 — 옛 목록 앞의 글을 새 목록에 붙이면 사이가 빈다
      if (!sameGen(feed.current, gen)) return
      if (older.length < CHAT_PAGE_SIZE) setHasMoreOlder(false)
      if (older.length > 0) {
        setMessages((prev) => {
          const ids = new Set(prev.map((m) => m.id))
          const fresh = older.filter((m) => !ids.has(m.id))
          return fresh.length > 0 ? [...fresh, ...prev] : prev
        })
      }
    } catch {
      /* ignore */
    } finally {
      setLoadingOlder(false)
    }
  }, [loadingOlder, hasMoreOlder, messages, roomId, filterTaskId])

  // 안 보이는 탭은 멈추고, 돌아오면 바로 한 번 읽는다 — 켜 둔 탭의 폴링이 요청 한도를 채웠다(2026-09-15)
  useVisibleInterval(fetchMessages, 3000)

  const endJump = useCallback(() => {
    feed.current = { ...feed.current, jumpEnd: null }
    setJumped(false)
    setHasMoreNewer(false)
  }, [])

  useEffect(() => {
    fetchRef.current = fetchMessages
  }, [fetchMessages])

  const resumedOnce = useRef(false)
  useEffect(() => {
    // 받은 글이 있으면 비우지 않는다 — 비우면 첫 글이 페이지 + 글 API 를 둘 다 기다리고, 그 사이 빈 칸이 보인다
    if (resumeRef.current && !resumedOnce.current && initialMessages.length > 0) {
      resumedOnce.current = true
      changesCheckedAt.current = resumeRef.current.checkedAt
      fetchMessages()
      return
    }
    endJump()
    feed.current = restart(feed.current)
    setMessages([])
    setWaitingFirst(true)
    setHasMoreOlder(true)
    fetchMessages()
    // initialMessages 는 처음 값만 본다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterTaskId, fetchMessages, endJump])

  /** 「최신으로」 — 검색 결과 보기를 끝내고 최신 한 페이지부터 다시 */
  const backToLatest = useCallback(() => {
    endJump()
    setHighlight(null)
    feed.current = restart(feed.current)
    setMessages([])
    setWaitingFirst(true)
    setHasMoreOlder(true)
    fetchMessages()
  }, [endJump, fetchMessages])

  /** 검색 결과로 간다 — 그 글 앞뒤만 불러와 목록을 갈아 끼운다(방 전체는 1만 건이 넘는다) */
  // 이미 불러온 자리 안이면 다시 받지 않는다 — ▲▼ 로 이웃한 결과를 넘길 때 목록이 출렁이지 않게
  const messagesRef = useRef(messages)
  useEffect(() => {
    messagesRef.current = messages
  }, [messages])

  /** 주변 불러오기(around=id 또는 at=시각)로 목록을 갈아 끼우고 대상을 강조한다 */
  const loadAround = useCallback(
    async (
      query: { around: string } | { at: string },
      typing = false,
      failMessage: (status: number | null) => string = () => "그 메시지를 불러오지 못했습니다",
    ) => {
      // 보내는 순간 세대를 올린다 — 이미 떠난 폴링이 점프 목록에 최신 글을 끼우지 못하게
      feed.current = beginJump(feed.current)
      const gen = feed.current.gen
      const params = new URLSearchParams({ roomId, ...query })
      if (filterTaskId) params.set("taskId", filterTaskId)
      const res = await fetch(apiUrl(`/api/chat/messages?${params.toString()}`)).catch(() => null)
      // 그 사이 다른 점프 · 최신으로 돌아가기가 있었다 — 늦게 온 이 응답으로 목록을 덮지 않는다
      if (!sameGen(feed.current, gen)) return
      if (!res?.ok) {
        toast.error(failMessage(res?.status ?? null))
        return
      }
      const data: { targetId: string; messages: Message[]; hasMoreOlder: boolean; hasMoreNewer: boolean } =
        await res.json()
      if (!sameGen(feed.current, gen)) return
      // 뒤가 더 없으면 최신까지 다 받은 것이다 — 평소 목록과 같으니 폴링이 그 끝에서 잇는다.
      // 뒤가 있으면 점프 중 — 폴링은 쉬고, 아래로 굴리면 loadNewer 가 이 목록의 끝에서 잇는다
      const last = data.messages.at(-1)
      feed.current = landJump(feed.current, last ? edgeOf(last) : null, data.hasMoreNewer)
      setJumped(data.hasMoreNewer)
      setHasMoreNewer(data.hasMoreNewer)
      setHasMoreOlder(data.hasMoreOlder)
      setMessages(data.messages)
      setHighlight((prev) => ({ id: data.targetId, n: (prev?.n ?? 0) + 1, typing }))
    },
    [roomId, filterTaskId],
  )

  const jumpTo = useCallback(
    async (messageId: string, typing = false) => {
      if (messagesRef.current.some((m) => m.id === messageId)) {
        setHighlight((prev) => ({ id: messageId, n: (prev?.n ?? 0) + 1, typing }))
        return
      }
      await loadAround({ around: messageId }, typing)
    },
    [loadAround],
  )

  // 답장 인용을 누르면 원글로 — 범위 밖이면 그 앞뒤를 불러온다(jumpTo 와 같은 길). 지웠거나 못 보는 글이면 안내만
  const goToReply = useCallback(
    (replyTo: { id: string; deleted?: boolean }) => {
      const where = replyJump(replyTo, messagesRef.current)
      if (where === "missing") return void toast(REPLY_TARGET_MISSING)
      if (where === "here") return void setHighlight((prev) => ({ id: replyTo.id, n: (prev?.n ?? 0) + 1 }))
      void loadAround({ around: replyTo.id }, false, aroundFailureMessage)
    },
    [loadAround],
  )

  // 주소가 글 하나를 가리키면(#m-<id>) 그 글로 — 옴니스 답의 각주 · 파일 카드 「원문 글로」(lib/source-facts.ts sourceHref).
  // 검색 결과로 갈 때와 같은 길(jumpTo: 주변 글을 받아 가운데 두고 강조)이다. 방에 처음 들어올 때 한 번만 본다
  const arrivedFromHash = useRef(false)
  useEffect(() => {
    if (arrivedFromHash.current) return
    arrivedFromHash.current = true
    const id = anchoredMessageId(window.location.hash)
    if (id) void jumpTo(id)
  }, [jumpTo])

  // 검색 줄을 닫으면 최신 목록으로 돌아간다. 옛 자리에 머물면 새 글이 안 들어온다(폴링이 멈춰 있다)
  const [searchText, setSearchText] = useState("")
  const wasSearchOpen = useRef(searchOpen)
  useEffect(() => {
    if (wasSearchOpen.current && !searchOpen) {
      setSearchText("")
      setHighlight(null)
      if (isJumped(feed.current)) backToLatest()
    }
    wasSearchOpen.current = searchOpen
  }, [searchOpen, backToLatest])

  // 검색 결과 보기에서 아래로 — 점프 목록의 끝에서 한 페이지씩 붙이고, 최신까지 이었을 때만 평소 목록(폴링)으로 돌아간다.
  // 폴링 커서를 쓰지 않는다 — 폴링 커서가 앞서 있으면 그 사이를 건너뛴다(2026-12-08 전사방 233건)
  const loadNewer = useCallback(async () => {
    const from = newerCursor(feed.current)
    if (loadingNewer || !hasMoreNewer || !from) return
    setLoadingNewer(true)
    const gen = feed.current.gen
    try {
      const params = new URLSearchParams({ roomId, after: encodeCursor(from), take: String(CHAT_PAGE_SIZE) })
      if (filterTaskId) params.set("taskId", filterTaskId)
      const res = await fetch(apiUrl(`/api/chat/messages?${params.toString()}`))
      if (!res.ok) return
      const newer: Message[] = await res.json()
      if (!sameGen(feed.current, gen)) return
      if (newer.length > 0) {
        setMessages((prev) => {
          const ids = new Set(prev.map((m) => m.id))
          const fresh = newer.filter((m) => !ids.has(m.id))
          return fresh.length > 0 ? [...prev, ...fresh] : prev
        })
      }
      const next = afterNewer(feed.current, newer.map(edgeOf), CHAT_PAGE_SIZE)
      feed.current = next.cursors
      if (next.ended) endJump()
    } catch {
      /* ignore */
    } finally {
      setLoadingNewer(false)
    }
  }, [loadingNewer, hasMoreNewer, roomId, filterTaskId, endJump])

  const peopleMembers = people?.members
  useEffect(() => {
    if (peopleMembers) {
      setUsers(peopleMembers)
      return
    }
    fetch(apiUrl("/api/users"))
      .then((r) => r.json())
      .then(setUsers)
      .catch(() => {})
    fetchTasks()
    fetch(apiUrl("/api/files"))
      .then((r) => r.json())
      .then(setUploadedFiles)
      .catch(() => {})
  }, [peopleMembers])

  // 사람끼리 방의 「업무 지시」 폼 — 참여자는 바로 보이고, 방 밖 사람과 관련 업무는 폼을 열 때 받는다
  const [formExtra, setFormExtra] = useState<{ users: User[]; tasks: typeof NO_TASKS } | null>(null)
  const [formLoading, setFormLoading] = useState(false)
  const loadFormExtra = useCallback(async () => {
    setFormLoading(true)
    const list = <T,>(url: string) => fetch(apiUrl(url)).then((r) => (r.ok ? (r.json() as Promise<T[]>) : [])).catch(() => [] as T[])
    const [everyone, openTasks] = await Promise.all([list<User>("/api/users"), list<(typeof NO_TASKS)[number]>("/api/tasks")])
    setFormExtra({ users: everyone, tasks: openTasks })
    setFormLoading(false)
  }, [])
  const taskForm = useMemo(() => {
    if (!peopleMembers) return undefined
    // @ 후보에 끼운 옴니스는 담당이 될 수 없다
    const members = peopleMembers.filter((m) => m.id !== "omnis")
    const ids = new Set(members.map((m) => m.id))
    return {
      users: [...members, ...(formExtra?.users ?? []).filter((u) => !ids.has(u.id))],
      tasks: formExtra?.tasks ?? NO_TASKS,
      memberIds: [...ids],
      loading: formLoading,
      onOpen: () => void loadFormExtra(),
    }
  }, [peopleMembers, formExtra, formLoading, loadFormExtra])

  function fetchTasks() {
    fetch(apiUrl("/api/tasks"))
      .then((r) => r.json())
      .then((data: { id: string; name: string; slug: string; status?: string }[]) => setTasks(data))
      .catch(() => {})
  }

  // AI 재구성은 응답 뒤에 돈다(2026-09-15). 끝날 때까지 「분석하고 있습니다」 를 두고,
  // 끝나면 메시지 · 업무 목록을 다시 읽는다. 90초가 지나면 거둔다 — 결과는 폴링으로 들어온다.
  const waitForRebuild = useCallback(
    async (taskId: string, messageId: string) => {
      const startedAt = Date.now()
      while (Date.now() - startedAt < 90_000) {
        await new Promise((r) => setTimeout(r, 2000))
        const res = await fetch(apiUrl(`/api/tasks/${taskId}/rebuild-status?messageId=${messageId}`)).catch(() => null)
        const data = res?.ok ? ((await res.json().catch(() => null)) as { done?: boolean } | null) : null
        if (data?.done) break
      }
      setProcessing(null)
      fetchMessages()
      fetchTasks()
      onTaskUpdated?.()
    },
    [fetchMessages, onTaskUpdated],
  )

  /** 첨부가 막혀 보내기를 멈춘다 — 임시 말풍선을 거두고 알린 뒤 던진다. 던지면 MessageInput 이 글과 첨부를 남긴다 */
  const stopSending = useCallback((tempId: string, message: string): never => {
    setMessages((prev) => prev.filter((m) => m.id !== tempId))
    toast.error(message)
    throw new SendStopped(message)
  }, [])

  // 보내지 못한 글의 요청 본문 — 다시 보내기가 같은 clientId 로 보낸다
  const failedPayloads = useRef(new Map<string, SendPayload>())

  /**
   * 글을 서버에 보내고 말풍선을 확정한다. 실패하면 말풍선을 「보내지 못함」 으로 바꾼다 — 예전에는 「보내는 중」 으로 영원히 남았다.
   * `fromInput` 이면 사람 방의 첨부 거절은 말풍선을 걷고 던진다(입력창이 쓴 글 · 첨부를 되돌려 놓는다)
   */
  const deliver = useCallback(
    async (tempId: string, payload: SendPayload, fromInput: boolean) => {
      const fail = (reason: string) => {
        failedPayloads.current.set(tempId, payload)
        setMessages((prev) => prev.map((m) => (m.id === tempId ? { ...m, _failed: reason } : m)))
        setProcessing(null)
      }
      const res = await fetch(apiUrl("/api/chat/messages"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }).catch(() => null)
      if (!res) {
        // 서버에 닿았는지 모른다 — 다시 보내도 clientId 가 같아 두 번 저장되지 않는다
        reportIncident({ kind: "send_failed", message: "네트워크 오류로 메시지 전송 실패" })
        fail("연결이 끊겨 보내지 못했습니다")
        return
      }
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        reportIncident({ kind: "send_failed", message: err?.error ?? "메시지 전송 실패", status: res.status })
        // 사람 방은 첨부를 서버가 거절할 수 있다(남의 파일 · 이미 붙은 파일) — 말풍선을 걷고 쓴 글 · 첨부를 남긴다
        if (people && fromInput && res.status < 500) stopSending(tempId, err?.error ?? "보내지 못했습니다")
        fail(err?.error ?? "보내지 못했습니다")
        return
      }
      failedPayloads.current.delete(tempId)
      const newMsg = await res.json()
      seenIds.add(newMsg.id)
      nudgeRoomList()
      // 보내는 중 말풍선을 그 자리에서 확정한다 — 다시 떠오르지 않게 표시. 폴링이 먼저 들여왔으면 말풍선만 걷는다
      setMessages((prev) =>
        prev.some((m) => m.id === newMsg.id)
          ? prev.filter((m) => m.id !== tempId)
          : prev.map((m) => (m.id === tempId ? { ...newMsg, _settled: true } : m)),
      )

      if (newMsg._taskUpdate) {
        fetchMessages()
        fetchTasks()
        onTaskUpdated?.()
      }
      if (newMsg._rebuild === "queued" && newMsg.task?.id) {
        setProcessing(newMsg.task.slug)
        void waitForRebuild(newMsg.task.id, newMsg.id)
      } else {
        setProcessing(null)
      }
    },
    [people, stopSending, fetchMessages, onTaskUpdated, waitForRebuild, seenIds, nudgeRoomList],
  )

  // 바로 보내기(카톡처럼)로 올리다 실패한 파일 — 다시 보내기가 같은 말풍선에서 처음부터 올린다
  const failedUploads = useRef(new Map<string, { file: File; clientId: string; replyToId?: string }>())
  // 이 방에서 올리고 있는 카드 키 — 방을 떠나면 멈춘다(화면 떠남은 lib/upload-progress.ts 가 pagehide 로)
  const liveUploads = useRef(new Set<string>())
  useEffect(() => {
    const live = liveUploads.current
    return () => cancelAllUploads([...live])
  }, [])

  /** 파일 한 장을 올린다 — 진행은 key 로 lib/upload-progress 에, 큰 파일은 R2 조각 업로드 진행을 옮겨 적는다. 멈추면 UploadAborted · UploadCancelled 를 던진다 */
  const uploadOne = useCallback(
    async (key: string, file: File): Promise<UploadedFile> => {
      if (isLargeUpload(file.size)) {
        const opts = people ? ({ scope: "private" } as const) : {}
        const jobId = largeUploadId(file, opts)
        setCardProgress(key, { loaded: 0, total: file.size })
        const off = subscribeLargeUploads(() => {
          const v = largeUploadSnapshot().find((j) => j.id === jobId)
          if (v) setCardProgress(key, { loaded: v.loaded, total: v.size })
        })
        onCancelUpload(key, () => cancelLargeUpload(jobId))
        try {
          return await startLargeUpload(file, opts)
        } finally {
          off()
        }
      }
      const form = new FormData()
      form.append("file", file)
      // 사람끼리 방 — 참여자만 보는 파일로 올린다(lib/file-access.ts)
      if (people) form.append("scope", "private")
      return uploadSmallFile<UploadedFile>(key, file, form)
    },
    [people],
  )

  /**
   * 파일 하나를 올리고 보낸다 — 말풍선(파일 카드)은 이미 떠 있다.
   * X 로 멈추면 말풍선을 거두고, 실패하면 카드에 「다시 보내기」 를 남긴다
   */
  const runFileUpload = useCallback(
    async (tempId: string, file: File, clientId: string, replyToId?: string) => {
      const key = `up-${tempId}`
      liveUploads.current.add(key)
      setMessages((prev) => prev.map((m) => (m.id === tempId ? { ...m, _failed: undefined } : m)))
      let uploaded: UploadedFile
      try {
        uploaded = await uploadOne(key, file)
      } catch (err) {
        liveUploads.current.delete(key)
        clearUpload(key)
        if (err instanceof UploadAborted || err instanceof UploadCancelled) {
          failedUploads.current.delete(tempId)
          setMessages((prev) => prev.filter((m) => m.id !== tempId))
          return
        }
        reportIncident({ kind: "upload_failed", message: err instanceof Error ? err.message : "파일 업로드 실패", status: (err as { status?: number }).status, size: file.size, fileName: file.name })
        failedUploads.current.set(tempId, { file, clientId, replyToId })
        setMessages((prev) => prev.map((m) => (m.id === tempId ? { ...m, _failed: err instanceof Error ? err.message : "파일을 올리지 못했습니다" } : m)))
        return
      }
      // 다 올라갔다 — 글이 서버에 닿을 때까지 카드는 「보내는 중」
      setCardProgress(key, { loaded: file.size, total: file.size, sent: true })
      onCancelUpload(key, () => {})
      failedUploads.current.delete(tempId)
      sendsInFlight.current++
      try {
        await sendQueue.current.run(() =>
          deliver(tempId, { roomId, content: "", taskId: filterTaskId ?? undefined, fileIds: [uploaded.id], fileNames: [uploaded.name], replyToId, clientId }, false),
        )
      } finally {
        sendsInFlight.current--
        liveUploads.current.delete(key)
        clearUpload(key)
      }
    },
    [roomId, filterTaskId, deliver, uploadOne],
  )

  // 보내지 못한 사진 묶음 — 다시 보내기는 이미 올라간 장은 건너뛰고 나머지만 올린다
  const failedAlbums = useRef(new Map<string, { files: File[]; clientId: string; replyToId?: string; uploaded: (UploadedFile | undefined)[] }>())

  /**
   * 사진 여러 장을 한 글(사진 묶음)로 — 카톡 「묶어 보내기」. 말풍선(격자)은 이미 떠 있고, 칸마다 키 `up-{tempId}-{i}` 로 진행을 적는다.
   * 한 장씩 차례로 올리고, 다 올라가면 글 하나로 보낸다. 격자 가운데 X 는 남은 장을 모두 멈추고 말풍선을 거둔다
   */
  const runAlbumUpload = useCallback(
    async (tempId: string, files: File[], clientId: string, replyToId?: string) => {
      const keys = files.map((_, i) => `up-${tempId}-${i}`)
      const prior = failedAlbums.current.get(tempId)
      const uploaded: (UploadedFile | undefined)[] = prior?.uploaded ?? files.map(() => undefined)
      failedAlbums.current.delete(tempId)
      let stopped = false
      // 아직 차례가 오지 않은 장도 X 에 멈추게 — 올리기를 시작하면 그 장의 멈추기로 바뀐다
      keys.forEach((key, i) => {
        liveUploads.current.add(key)
        if (uploaded[i]) setCardProgress(key, { loaded: files[i].size, total: files[i].size })
        else onCancelUpload(key, () => { stopped = true })
      })
      setMessages((prev) => prev.map((m) => (m.id === tempId ? { ...m, _failed: undefined } : m)))
      const finish = () => keys.forEach((key) => { liveUploads.current.delete(key); clearUpload(key) })
      let failure: unknown = null
      let next = 0
      const worker = async () => {
        while (!stopped && failure === null && next < files.length) {
          const i = next++
          if (uploaded[i]) continue
          try {
            uploaded[i] = await uploadOne(keys[i], files[i])
            setCardProgress(keys[i], { loaded: files[i].size, total: files[i].size })
          } catch (err) {
            if (err instanceof UploadAborted || err instanceof UploadCancelled) stopped = true
            else failure = err
          }
        }
      }
      // 한 장씩 차례로 — 고른 순서가 그대로 묶음 순서(파일 행의 만든 시각)가 되고, 「1 / 6」 이 하나씩 오른다
      await worker()
      if (stopped) {
        // 한 장을 멈추면 묶음 전체를 거둔다 — 나머지 올리던 것도 멈춘다
        cancelAllUploads(keys)
        finish()
        setMessages((prev) => prev.filter((m) => m.id !== tempId))
        return
      }
      if (failure !== null) {
        const err = failure as { message?: string; status?: number }
        const bad = files[uploaded.findIndex((u) => !u)]
        reportIncident({ kind: "upload_failed", message: err.message ?? "사진 업로드 실패", status: err.status, size: bad?.size, fileName: bad?.name })
        failedAlbums.current.set(tempId, { files, clientId, replyToId, uploaded })
        finish()
        setMessages((prev) => prev.map((m) => (m.id === tempId ? { ...m, _failed: err.message ?? "사진을 올리지 못했습니다" } : m)))
        return
      }
      keys.forEach((key, i) => {
        setCardProgress(key, { loaded: files[i].size, total: files[i].size, sent: true })
        onCancelUpload(key, () => {})
      })
      const done = uploaded as UploadedFile[]
      sendsInFlight.current++
      try {
        await sendQueue.current.run(() =>
          deliver(tempId, { roomId, content: "", taskId: filterTaskId ?? undefined, fileIds: done.map((u) => u.id), fileNames: done.map((u) => u.name), replyToId, clientId }, false),
        )
      } finally {
        sendsInFlight.current--
        finish()
      }
    },
    [roomId, filterTaskId, deliver, uploadOne],
  )

  /**
   * 고른 파일을 확인 없이 바로(카톡처럼). 사진이 두 장 넘으면 한 글의 사진 묶음으로, 나머지 파일은 한 장씩 카드로.
   * 답장 대상은 첫 글에만
   */
  const sendFilesNow = useCallback(
    (files: File[]) => {
      noteUiSend()
      noteAttachAttempt()
      // 옛 자리를 보다가 보내면 새 글이 엉뚱한 자리에 붙는다 — 최신 목록으로 돌아가서 보낸다(handleSend 와 같다)
      if (isJumped(feed.current)) {
        endJump()
        setHighlight(null)
        feed.current = restart(feed.current)
        setMessages([])
        setHasMoreOlder(true)
      }
      let reply = replyTo?.id
      setReplyTo(null)
      const takeReply = () => {
        const r = reply
        reply = undefined
        return r
      }
      const photos = files.filter(isAlbumPick)
      const albums: File[][] = []
      if (photos.length >= 2) for (let i = 0; i < photos.length; i += ALBUM_MAX) albums.push(photos.slice(i, i + ALBUM_MAX))
      const singles = albums.length ? files.filter((f) => !isAlbumPick(f)) : files
      for (const group of albums) {
        // 묶음이 한 장만 남으면(31장 등) 그 장은 따로
        if (group.length === 1) {
          singles.unshift(group[0])
          continue
        }
        const tempId = `temp-${Date.now()}-${++tempSeq}`
        const clientId = crypto.randomUUID()
        setMessages((prev) => [
          ...prev,
          {
            id: tempId,
            content: "",
            createdAt: new Date().toISOString(),
            isTaskInstruction: false,
            author: { id: "me", name: "" },
            task: null,
            files: group.map((file, i) => ({ id: `up-${tempId}-${i}`, name: file.name, path: URL.createObjectURL(file), size: file.size, mimeType: file.type, _uploading: true })),
            _clientId: clientId,
          },
        ])
        void runAlbumUpload(tempId, group, clientId, takeReply())
      }
      for (const file of singles) {
        const tempId = `temp-${Date.now()}-${++tempSeq}`
        const clientId = crypto.randomUUID()
        const tempMsg = {
          id: tempId,
          content: "",
          createdAt: new Date().toISOString(),
          isTaskInstruction: false,
          author: { id: "me", name: "" },
          task: null,
          files: [{ id: `up-${tempId}`, name: file.name, path: isAlbumPick(file) ? URL.createObjectURL(file) : "", size: file.size, mimeType: file.type, _uploading: true }],
          _clientId: clientId,
        }
        setMessages((prev) => [...prev, tempMsg])
        void runFileUpload(tempId, file, clientId, takeReply())
      }
    },
    [replyTo, endJump, runFileUpload, runAlbumUpload],
  )

  /** 보내지 못한 글을 같은 clientId 로 다시 보낸다 */
  const resend = useCallback(
    async (tempId: string) => {
      const upload = failedUploads.current.get(tempId)
      if (upload) {
        void runFileUpload(tempId, upload.file, upload.clientId, upload.replyToId)
        return
      }
      const album = failedAlbums.current.get(tempId)
      if (album) {
        void runAlbumUpload(tempId, album.files, album.clientId, album.replyToId)
        return
      }
      const payload = failedPayloads.current.get(tempId)
      if (!payload) return
      setMessages((prev) => prev.map((m) => (m.id === tempId ? { ...m, _failed: undefined } : m)))
      sendsInFlight.current++
      try {
        await sendQueue.current.run(() => deliver(tempId, payload, false))
      } finally {
        sendsInFlight.current--
      }
    },
    [deliver, runFileUpload, runAlbumUpload],
  )

  /** 보내지 못한 글을 거둔다 — 서버에 닿았던 글이면 폴링이 진짜 글로 다시 들여온다 */
  const discardFailed = useCallback((tempId: string) => {
    failedPayloads.current.delete(tempId)
    failedUploads.current.delete(tempId)
    failedAlbums.current.delete(tempId)
    setMessages((prev) => prev.filter((m) => m.id !== tempId))
  }, [])

  const handleSend = useCallback(
    async (content: string, files?: File[], nasPaths?: string[]) => {
      // /업무 슬래시 커맨드 감지 → 전송 가로채고 TaskCmdModal로 라우팅
      if (content.trim().startsWith("/업무") && onSlashTaskCommand) {
        onSlashTaskCommand(content.trim())
        return
      }
      noteUiSend()
      if (files?.length || nasPaths?.length) noteAttachAttempt()
      // 옛 자리를 보다가 보내면 새 글이 엉뚱한 자리에 붙는다 — 최신 목록으로 돌아가서 보낸다.
      // 폴링은 보내는 동안 멈춰 있다가, 끝나면 폴링 커서가 비어 있어 최신 한 페이지로 갈아 끼운다
      if (isJumped(feed.current)) {
        endJump()
        setHighlight(null)
        feed.current = restart(feed.current)
        setMessages([])
        setHasMoreOlder(true)
      }
      // 임시 메시지 즉시 표시 (파일은 아직 업로드 전). 올리고 보내는 일은 줄을 서서 쓴 순서대로 한다 — 앞 글을 기다리는 동안에도 말풍선은 이미 보인다
      const tempId = `temp-${Date.now()}-${++tempSeq}`
      const clientId = crypto.randomUUID()
      const tempFiles = (files || []).map((f, i) => ({
        id: `uploading-${i}`,
        name: f.name,
        path: isAlbumPick(f) ? URL.createObjectURL(f) : "",
        size: f.size,
        mimeType: f.type,
        _uploading: true,
      }))
      const tempMsg = {
        id: tempId,
        content,
        createdAt: new Date().toISOString(),
        isTaskInstruction: false,
        author: { id: "me", name: "" },
        task: null,
        files: tempFiles,
        _clientId: clientId,
      }
      setMessages((prev) => [...prev, tempMsg])
      // 답장 대상은 누른 순간의 것이다 — 줄에서 기다리는 동안 다음 글이 물려받지 않게 바로 비운다. 보내지 못하면 되돌린다
      const reply = replyTo
      setReplyTo(null)
      const mentionMatch = content.match(/#([a-z0-9가-힣-]+)/i)
      const mentionSlug = mentionMatch?.[1] || null
      const hasAction = mentionSlug && content.length > (mentionMatch?.[0]?.length || 0) + 2

      // 큰 파일은 전송 줄 밖에서 올린다 — 몇 분 걸리는 동안 다음 글이 밀리지 않고, 폴링도 멈추지 않는다.
      // 다 올라가면 그때 글을 줄에 넣는다. 다른 글이 먼저 나갈 수 있다. 방을 옮겨도 이 함수는 끝까지 돌아 글이 나간다
      const largeFiles = (files ?? []).filter((f) => isLargeUpload(f.size))
      const smallFiles = largeFiles.length > 0 ? files?.filter((f) => !isLargeUpload(f.size)) : files
      let largeUploaded: UploadedFile[] = []
      if (largeFiles.length > 0) {
        try {
          largeUploaded = await Promise.all(largeFiles.map((f) => startLargeUpload(f, people ? { scope: "private" } : {})))
        } catch (err) {
          if (reply) setReplyTo((cur) => cur ?? reply)
          stopSending(tempId, err instanceof Error ? err.message : "파일을 올리지 못했습니다")
        }
        // 그동안 나간 글들 뒤로 옮긴다 — 서버에 이제 닿는 글이다
        setMessages((prev) => {
          const bubble = prev.find((m) => m.id === tempId)
          return bubble ? [...prev.filter((m) => m.id !== tempId), bubble] : prev
        })
      }

      sendsInFlight.current++
      // 어떤 길로 끝나든(첨부 실패 · 네트워크 오류 포함) 폴링을 다시 켠다 — 예전에는 fetch 가 던지면 그 방 폴링이 멈춘 채 남았다
      try {
        await sendQueue.current.run(async () => {
          // 파일 업로드 (진행률 업데이트)
          const uploadedFiles: { id: string; name: string; mimeType: string; size: number; path: string }[] = [...largeUploaded]
          const smallStart = performance.now()
          try {
            if (smallFiles && smallFiles.length > 0) {
              for (let i = 0; i < smallFiles.length; i++) {
                setUploadProgress((prev) => new Map(prev).set(`${tempId}-${i}`, 30))
                const form = new FormData()
                form.append("file", smallFiles[i])
                // 사람끼리 방 — 참여자만 보는 파일로 올린다(붙기 전에는 나만, 붙은 뒤에는 그 방 참여자만, lib/file-access.ts)
                if (people) form.append("scope", "private")
                const fRes = await fetch(apiUrl("/api/files"), { method: "POST", body: form })
                if (!fRes.ok) {
                  // 예전에는 실패한 파일을 건너뛰고 글만 보냈다 — 첨부가 빠진 줄 모른 채 "보냈다"가 됐다(2026-09-17).
                  // 글을 보내지 않고 멈춘다. 던지면 MessageInput 이 쓴 글과 첨부를 남겨 둔다(스레드 입력창과 같은 약속).
                  const err = await fRes.json().catch(() => ({}))
                  reportIncident({ kind: "upload_failed", message: err?.error ?? "파일 업로드 실패", status: fRes.status, size: smallFiles[i].size, fileName: smallFiles[i].name })
                  stopSending(tempId, err?.error ?? `「${smallFiles[i].name}」 을 올리지 못했습니다`)
                }
                const uploaded = await fRes.json()
                uploadedFiles.push(uploaded)
                setUploadProgress((prev) => new Map(prev).set(`${tempId}-${i}`, 100))
              }
              // 큰 첨부와 비교할 기준 — 켠 뒤에만 잰다
              if (largeUploadClientEnabled) trackUi("attach_small_ms", Math.round(performance.now() - smallStart))
            }

            // NAS 에 있는 파일은 올리지 않고 잇는다(2026-09-17)
            for (const path of nasPaths ?? []) {
              const lRes = await fetch(apiUrl("/api/files/nas"), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(people ? { path, scope: "private" } : { path }),
              })
              if (!lRes.ok) {
                const err = await lRes.json().catch(() => ({}))
                reportIncident({ kind: "upload_failed", message: err?.error ?? "NAS 파일 연결 실패", status: lRes.status, fileName: path })
                stopSending(tempId, err?.error ?? "시놀로지 파일을 연결하지 못했습니다")
              }
              uploadedFiles.push(await lRes.json())
            }
          } catch (err) {
            if (err instanceof SendStopped) throw err
            // 올리는 중에 연결이 끊겼다 — 글은 보내지 않고 입력창에 남긴다
            reportIncident({ kind: "upload_failed", message: "네트워크 오류로 첨부 실패" })
            stopSending(tempId, "연결이 끊겨 파일을 올리지 못했습니다")
          }

          // 처리 중 상태 표시
          if (hasAction) setProcessing(mentionSlug)

          await deliver(
            tempId,
            {
              roomId,
              content,
              taskId: filterTaskId ?? undefined,
              fileIds: uploadedFiles.map((f) => f.id),
              fileNames: uploadedFiles.map((f) => f.name),
              replyToId: reply?.id,
              clientId,
            },
            true,
          )
        })
      } catch (err) {
        if (reply) setReplyTo((cur) => cur ?? reply)
        throw err
      } finally {
        setUploadProgress(new Map())
        sendsInFlight.current--
      }
    },
    [roomId, filterTaskId, onSlashTaskCommand, replyTo, stopSending, endJump, people, deliver]
  )

  /**
   * 내 글 고치기 · 지우기.
   *
   * 업무에 붙은 글이면 서버가 응답 뒤에 재구성을 다시 돌린다(`_rebuild`) —
   * 보낼 때와 같은 자리에서 「분석하고 있습니다」 를 띄우고 끝을 기다린다.
   */
  const applyMessageChange = useCallback(
    async (res: Response, messageId: string) => {
      if (!res.ok) return
      const data = await res.json().catch(() => null)
      // 폴링은 `after` 뒤에 새로 생긴 글만 가져온다 — 고치거나 지운 옛 글은 여기서 그 자리에 갈아 끼운다.
      // fetchMessages() 를 불러도 그 글은 오지 않는다(createdAt 이 과거다).
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== messageId) return m
          if (data?.deleted) {
            return { ...m, content: CHAT_DELETED_TEXT, deletedAt: new Date().toISOString(), files: [], _settled: true }
          }
          return data ? { ...m, ...data, _settled: true } : m
        }),
      )
      const taskId = data?.task?.id ?? messages.find((m) => m.id === messageId)?.task?.id
      if (data?._rebuild === "queued" && taskId) {
        const slug = data?.task?.slug ?? messages.find((m) => m.id === messageId)?.task?.slug ?? null
        if (slug) setProcessing(slug)
        void waitForRebuild(taskId, messageId)
      }
    },
    [messages, waitForRebuild],
  )

  const handleEdit = useCallback(
    async (id: string, content: string) => {
      const res = await fetch(apiUrl(`/api/chat/messages/${id}`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      })
      await applyMessageChange(res, id)
    },
    [applyMessageChange],
  )

  const handleDelete = useCallback(
    async (id: string) => {
      const res = await fetch(apiUrl(`/api/chat/messages/${id}`), { method: "DELETE" })
      await applyMessageChange(res, id)
    },
    [applyMessageChange],
  )






  const visibleMessages = filterTaskId
    ? messages.filter((m) => m.task?.id === filterTaskId)
    : messages
  // 옴니스 코어 C3 — 옴니스가 읽은 글의 점 · 카드 · 바뀐 줄. 스위치가 꺼져 있으면 넘기지 않아 지금과 같다
  const collect = useCollectMarks(roomId, visibleMessages)
  // ＋ 메뉴 「회의록」 — 이 방(업무 필터면 그 업무 스레드)에 글 한 개로 올린다. 올린 뒤 바로 다시 읽는다
  const meetingNote = useMemo<MeetingNoteTarget>(
    () => ({ roomId, taskId: filterTaskId ?? null, people: !!people, meId: currentUserId, onPosted: () => void fetchMessages() }),
    [roomId, filterTaskId, people, currentUserId, fetchMessages]
  )

  // 글 메뉴 「전달」 — 이 방으로는 보내지 않으므로 이 방 글을 다시 읽지 않는다
  const forwardSheet = useForwardSheet(filterTaskId ?? roomId, noop)

  const showSkeleton = waitingFirst && visibleMessages.length === 0
  if (showSkeleton && !sawSkeleton) setSawSkeleton(true)
  return (
    <div ref={chromeRoot} className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {searchOpen && (
        <div ref={searchBox} className="max-md:in-data-[messenger]:absolute max-md:in-data-[messenger]:inset-x-0 max-md:in-data-[messenger]:top-[56px] max-md:in-data-[messenger]:z-[3] max-md:in-data-[messenger]:bg-background">
        <ChatSearch
          roomId={roomId}
          taskId={filterTaskId ?? null}
          users={users}
          focusSignal={searchFocus}
          onClose={() => onSearchOpenChange?.(false)}
          onGo={(id, typing) => void jumpTo(id, typing)}
          onGoDate={(at) => void loadAround({ at })}
          onSearchTextChange={setSearchText}
        />
        </div>
      )}
      {syncing && <RoomLoadingBar data-room-syncing label="새 글을 받는 중" className="max-md:in-data-[messenger]:top-[calc(56px+var(--room-search-h,0px))]" />}
      {showSkeleton ? (
        // 틀(머리 · 입력창)은 그대로 두고 글 칸에만 말풍선 모양 — 글자로 「불러오는 중」 을 쓰지 않는다
        <div data-room-loading className="flex min-h-0 flex-1 flex-col" aria-busy aria-label="대화를 불러오는 중">
          <MessageSkeleton />
        </div>
      ) : (
      <ChatPhotoViewer
        roomId={roomId}
        messages={visibleMessages}
        currentUserId={currentUserId}
        onGoToMessage={(id) => void jumpTo(id)}
        onDelete={handleDelete}
        onNeedMessage={(id) => void jumpTo(id)}
        drawer={drawer}
      >
      <MessageList
        messages={visibleMessages}
        currentUserId={currentUserId}
        fadeIn={sawSkeleton}
        afterToday={filterTaskId ? undefined : <TodayEntry where="room" />}
        tasks={tasks}
        processingSlug={processing}
        onLoadOlder={loadOlder}
        hasMoreOlder={hasMoreOlder}
        loadingOlder={loadingOlder}
        onReply={replyAndFocus}
        onGoToReply={goToReply}
        onEdit={handleEdit}
        onDelete={handleDelete}
        onForward={forwardSheet.forward}
        onResend={resend}
        onDiscardFailed={discardFailed}
        highlight={highlight}
        jumped={jumped}
        onLoadNewer={loadNewer}
        hasMoreNewer={hasMoreNewer}
        loadingNewer={loadingNewer}
        searchText={searchOpen ? searchText : ""}
        collectMark={collect.collectMark}
        collectLine={collect.collectLine}
      />
      </ChatPhotoViewer>
      )}

      {/* 폰 메신저는 입력창이 글 위에 뜬다. 높이는 답장 줄 · 첨부 · 여러 줄에 따라 변해 재서 글 끝 여백에 넘긴다 */}
      <div ref={composerBox} data-room-composer-chrome className="shrink-0 border-t max-md:in-data-[messenger]:room-edge-bottom max-md:in-data-[messenger]:absolute max-md:in-data-[messenger]:inset-x-0 max-md:in-data-[messenger]:bottom-0 max-md:in-data-[messenger]:z-[2] max-md:in-data-[messenger]:border-t-0 max-md:in-data-[messenger]:pb-[var(--nav-offset-bottom)] max-md:in-data-[messenger]:[&_[data-composer]]:bg-transparent">
        {/* 무엇에 답하는 중인지 입력창 바로 위에 둔다 — 보내고 나면 사라진다 */}
        {replyTo && (
          <div className="flex items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-[11px] text-muted-foreground in-data-[messenger]:px-4 in-data-[messenger]:py-2.5 in-data-[messenger]:text-[14px]">
            <span className="shrink-0 font-medium">{replyTo.authorName}에게 답장</span>
            <span className="min-w-0 flex-1 truncate">{replyTo.content}</span>
            <button
              type="button"
              aria-label="답장 취소"
              onClick={() => setReplyTo(null)}
              className="shrink-0 rounded px-1 in-data-[messenger]:px-2.5 in-data-[messenger]:py-1 hover:bg-muted"
            >
              ✕
            </button>
          </div>
        )}
        {people ? (
          <MessageInput
            onSend={handleSend}
            users={users}
            tasks={NO_TASKS}
            files={NO_FILES}
            commands={!!onSlashTaskCommand}
            taskForm={taskForm}
            onTaskForm={onSlashTaskCommand}
            taskMentions={false}
            placeholder="메시지 입력...  @ 사람"
            handoffKey={handoffKey}
            onPickFiles={sendFilesNow}
            meetingNote={meetingNote}
          />
        ) : (
          <MessageInput onSend={handleSend} onTaskForm={onSlashTaskCommand} tasks={tasks} files={uploadedFiles} users={users} handoffKey={handoffKey} onPickFiles={sendFilesNow} meetingNote={meetingNote} />
        )}
      </div>
      {forwardSheet.sheet}
    </div>
  )
}
