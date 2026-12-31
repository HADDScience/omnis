"use client"

import { visibleBody } from "@/lib/attachment-text"
import { useRoomListNudge } from "@/hooks/use-room-list-nudge"
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Badge } from "@/components/ui/badge"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  AiMagicIcon,
  ArrowTurnBackwardIcon,
  ArrowTurnForwardIcon,
  Delete02Icon,
  PencilEdit01Icon,
} from "@hugeicons/core-free-icons"
import { ThreadComposer, type ThreadRefs } from "@/components/chat/thread-composer"
import { MESSAGE_ENTER, MessageContent, MessageFiles, SENDING_DIM, type FileInfo } from "@/components/chat/message-list"
import { riseFromComposer } from "@/components/chat/rise-from-composer"
import { MissingAttachmentTile } from "@/components/chat/missing-attachment"
import { kakaoMissingAttachment, missingAttachmentRest } from "@/lib/kakao-placeholder"
import { Spinner } from "@/components/ui/spinner"
import {
  AuthorAvatar,
  DayDivider,
  EditedMark,
  EventRow,
  MessageTime,
  eventSummary,
  isChatEventKind,
  type ChatEventKind,
} from "@/components/chat/message-parts"
import { layoutMessages, tidyBody } from "@/lib/chat-layout"
import { mergeAlbumRuns } from "@/lib/photo-album"
import { useLongPressMenu } from "@/components/chat/use-long-press"
import type { ForwardView } from "@/lib/chat-forward-rules"
import type { MeetingCard } from "@/lib/meeting-card"
import { ForwardedBody } from "@/components/chat/forwarded"
import { useForwardSheet } from "@/components/chat/forward-sheet"
import { MeetingNoteCard } from "@/components/chat/meeting-card"
import { isKakaoMessage } from "@/lib/message-edit"
import { isWeeklyMessage, isWeeklyReportTask, type WeeklyCard } from "@/lib/weekly-report-format"
import { WeeklyReportCard } from "@/components/chat/weekly-report-card"
import { WeeklyReportButton } from "@/components/chat/weekly-report-button"
import { apiUrl } from "@/lib/base-path"
import { writeSnapshot } from "@/lib/room-snapshot"
import { anchoredMessageId } from "@/lib/answer-actions"
import { arrivals, followOnAppend } from "@/lib/chat-follow"
import { ScrollToBottom } from "@/components/chat/scroll-to-bottom"
import { isStuckToBottom } from "@/lib/agent/scroll-follow"

interface Message {
  id: string
  /** 카톡에서 옮긴 글이면 `kakao:…` — 첨부를 못 받은 글은 흐린 칸으로 그린다 */
  sourceId?: string | null
  content: string
  createdAt: string
  author: { id: string; name: string }
  isTaskInstruction: boolean
  kind?: string
  files?: FileInfo[]
  /** 주간보고 글이면 카드로 그린다 */
  weekly?: WeeklyCard | null
  /** 전달한 글이면 원래 쓴 사람 · 시각 · 한마디 · 원문. 전달한 회의록이면 meeting 도 온다 */
  forward?: ForwardView | null
  meeting?: MeetingCard | null
  /** 고친 글은 시간 옆에 「수정됨」 */
  editedAt?: string | null
  /** 지운 글은 자리만 남는다 */
  deletedAt?: string | null
  replyTo?: { id: string; authorName: string; content: string } | null
  /** 상위 업무 스레드에 섞인 하위 업무 글 — 어느 업무 글인지(lib/task-thread-scope.ts). 이 업무 글이면 없다 */
  thread?: { id: string; name: string; slug: string } | null
}

/** 카톡에서 옮겼지만 첨부 실물이 없는 글 — 지운 글은 자리만 남아 칸을 그리지 않는다 */
const missingOf = (m: Message) => (m.deletedAt ? null : kakaoMissingAttachment(m))

interface TaskSidebarProps {
  taskId: string
  taskName: string
  messages: Message[]
  /** 내 글에만 수정 · 삭제를 보여 준다 */
  currentUserId?: string
  /**
   * 메신저 업무방에서 그릴 때의 방 키(task:) — loading 입력창에 쓴 글을 이어받고(lib/chat-entry.ts),
   * 다음에 열 때 바로 그리게 최근 글을 기기에 저장한다(lib/chat-cache.ts). 업무 상세 · 오른쪽 패널은 비운다
   */
  roomKey?: string
  /**
   * 글이 바뀐 뒤(보냄 · 고침 · 지움 · 재구성 끝) 부른다. 없으면 router.refresh() — 업무 상세 · 메신저 업무방은 서버가 다시 그린다.
   * 오른쪽 패널의 업무방은 본문이 다른 화면이라 글을 직접 다시 받는다(components/messenger/task-room.tsx)
   */
  onChanged?: () => void
}

function formatTime(iso: string): string {
  const d = new Date(iso)
  return d.toLocaleString("ko-KR", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
}

/** TASK_CREATED 메시지는 `__TASK_CREATED__:<id>` sentinel이므로 사람이 읽을 라벨로 치환 */
function isCreatedSentinel(m: Message): boolean {
  return m.kind === "TASK_CREATED" || m.content.startsWith("__TASK_CREATED__:")
}

function displayContent(m: Message): string {
  return isCreatedSentinel(m) ? "업무가 생성되었습니다" : m.content
}

/** 스레드에 사건 줄로 그릴 메시지의 종류. 사람 메시지면 null — 🤖 로 시작하는 시스템 글(보류 · 재개 · 실패)도 사건이다 */
function eventKindOf(m: Message): ChatEventKind | null {
  if (isChatEventKind(m.kind)) return m.kind
  if (isCreatedSentinel(m)) return "TASK_CREATED"
  if (m.content.startsWith("🤖")) return "TASK_REBUILT"
  return null
}

/**
 * 멘션 자동완성 · 링크에 쓰는 업무 · 사람 · 최근 파일. 채팅 패널과 같은 API 를 한 번만 부른다.
 * 실패해도 스레드는 그대로 쓸 수 있다 — 자동완성과 #링크만 빠진다.
 */
function useThreadRefs(): ThreadRefs {
  const [refs, setRefs] = useState<ThreadRefs>({ tasks: [], users: [], files: [] })
  useEffect(() => {
    let alive = true
    const get = (path: string) => fetch(apiUrl(path)).then((r) => (r.ok ? r.json() : [])).catch(() => [])
    void Promise.all([get("/api/tasks"), get("/api/users"), get("/api/files")]).then(([tasks, users, files]) => {
      if (!alive) return
      setRefs({
        tasks: (tasks as { id: string; name: string; slug: string; status: string }[]).map((t) => ({
          id: t.id,
          name: t.name,
          slug: t.slug,
          status: t.status,
        })),
        users,
        files,
      })
    })
    return () => {
      alive = false
    }
  }, [])
  return refs
}

export function TaskThread({ taskId, taskName, messages, currentUserId, roomKey, onChanged }: TaskSidebarProps) {
  const refs = useThreadRefs()
  const slug = refs.tasks.find((t) => t.id === taskId)?.slug
  const systemMessages = messages.filter(
    (m) =>
      !m.thread &&
      (m.kind === "TASK_REBUILT" ||
      m.kind === "TASK_DONE" ||
      m.kind === "TASK_DONE_PENDING" ||
      m.kind === "TASK_CREATED")
  )
  // 재구성 결과도 스레드에 사건 줄로 남긴다 — 응답 뒤에 끝나므로 끝났다는 표시가 스레드에 있어야 한다.
  // 하위 업무는 사람 글만 섞는다 — 하위의 생성 · 재구성 · 완료 줄은 그 업무 스레드에 남는다
  const threadMessages = messages.filter((m) => !m.thread || eventKindOf(m) === null)
  // 연달아 보낸 사진 글은 한 덩어리 격자로(lib/photo-album.ts) — 채팅방과 같다
  const rows = layoutMessages(mergeAlbumRuns(threadMessages, currentUserId).map((m) => ({ ...m, isEvent: eventKindOf(m) !== null })))
  const router = useRouter()
  const refresh = useCallback(() => (onChanged ? onChanged() : router.refresh()), [onChanged, router])

  // 업무방은 글 목록을 서버가 다시 그려 준다(보낸 뒤 router.refresh) — 새 글이 생겼을 때만 왼쪽 목록을 맞춘다
  const nudgeRoomList = useRoomListNudge()
  const [seenIds] = useState(() => new Set(messages.map((m) => m.id)))
  useEffect(() => {
    const unseen = messages.filter((m) => !seenIds.has(m.id))
    if (unseen.length === 0) return
    for (const m of unseen) seenIds.add(m.id)
    nudgeRoomList()
  }, [messages, seenIds, nudgeRoomList])

  // 메신저 업무방 — 사람 글만 최근 30개를 기기에 저장한다(채팅 패널과 같은 범위). 사건 줄은 넣지 않는다
  useEffect(() => {
    if (!roomKey || !currentUserId) return
    const people = messages.filter((m) => !m.deletedAt && eventKindOf(m) === null)
    if (people.length === 0) return
    writeSnapshot(currentUserId, roomKey, {
      checkedAt: new Date().toISOString(),
      messages: people.map((m) => ({ id: m.id, sourceId: m.sourceId, author: m.author, mine: m.author.id === currentUserId, content: m.content, files: m.files, createdAt: m.createdAt })),
    })
  }, [roomKey, currentUserId, messages])

  // AI 재구성은 응답 뒤에 돈다. 끝날 때까지 「갱신 중」 한 줄을 두고 2초마다 묻는다 — 입력창은 막지 않는다
  const [rebuildWait, setRebuildWait] = useState<string | null>(null)
  useEffect(() => {
    if (!rebuildWait) return
    let alive = true
    const startedAt = Date.now()
    let timer: ReturnType<typeof setTimeout>
    const tick = async () => {
      const res = await fetch(apiUrl(`/api/tasks/${taskId}/rebuild-status?messageId=${rebuildWait}`)).catch(() => null)
      const data = res?.ok ? ((await res.json().catch(() => null)) as { done?: boolean } | null) : null
      if (!alive) return
      // 90초가 지나도 끝을 못 들으면 거둔다 — 결과는 새로고침으로 들어온다
      if (data?.done || Date.now() - startedAt > 90_000) {
        setRebuildWait(null)
        refresh()
        return
      }
      timer = setTimeout(tick, 2000)
    }
    timer = setTimeout(tick, 1500)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [rebuildWait, taskId, refresh])

  // 보내기 누른 글을 서버 응답(AI 재구성까지 8~13초) 전에 바로 보여 준다.
  // 목록 길이를 같이 적어 두고, 새 메시지가 붙어 길이가 바뀌면 저절로 사라진다.
  // 보내는 중인 글들 — 쓴 순서대로. count 는 앞의 글까지 다 들어왔을 때의 글 수이고, 그 글이 들어오면 수가 넘어 사라진다
  const [pending, setPending] = useState<{ key: number; content: string; count: number }[]>([])
  const showPending = pending.filter((p) => threadMessages.length <= p.count)
  const trackPending = (key: number, content: string | null) =>
    setPending((prev) => {
      if (content === null) {
        const at = prev.findIndex((p) => p.key === key)
        if (at < 0) return prev
        return prev.filter((p) => p.key !== key).map((p, i) => (i >= at ? { ...p, count: p.count - 1 } : p))
      }
      const alive = prev.filter((p) => threadMessages.length <= p.count)
      return [...alive, { key, content, count: threadMessages.length + alive.length }]
    })
  // 이 시각 뒤에 생긴 메시지만 떠오르게 한다
  const [mountedAt] = useState(() => Date.now())

  // 답장 · 고치기 · 지우기 (2026-09-16). 고치는 중인 글은 한 번에 하나다.
  const [replyTarget, setReplyTarget] = useState<{ id: string; authorName: string; content: string; taskId?: string } | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  // 폰 — 줄을 길게 누르면 그 줄의 메뉴(답장 · 수정 · 삭제)를 붙잡아 연다
  const longPress = useLongPressMenu()
  const forwardSheet = useForwardSheet(taskId, refresh)
  const [editDraft, setEditDraft] = useState("")

  /**
   * 고치거나 지운 뒤, 업무에 붙은 글이면 서버가 재구성을 다시 돌린다(`_rebuild`).
   * 그 동안 스레드에 「갱신 중」 한 줄을 띄우는 것은 보낼 때와 같다.
   */
  async function changeMessage(id: string, init: RequestInit) {
    const res = await fetch(apiUrl(`/api/chat/messages/${id}`), init)
    if (!res.ok) return
    const data = (await res.json().catch(() => null)) as { _rebuild?: string | null } | null
    setEditingId(null)
    if (data?._rebuild === "queued") setRebuildWait(id)
    refresh()
  }

  // 채팅처럼 최신 메시지가 보이게 — 열 때는 맨 아래로. 새 글이 붙으면 전사방과 같은 규칙(lib/chat-follow.ts):
  // 맨 아래에 붙어 있었거나 내가 쓴 글이면 따라 내려가고, 위로 올려 읽는 중이면 자리를 지키고 센다.
  // 예전에는 글 수가 바뀌면 무조건 맨 아래로 내려 읽던 자리를 잃었다
  const listRef = useRef<HTMLDivElement>(null)
  const stuckRef = useRef(true)
  const lastTopRef = useRef(0)
  const prevIdsRef = useRef<Set<string> | null>(null)
  const [unseen, setUnseen] = useState(0)
  // 맨 아래에서 떨어져 있다 — 맨 아래로 단추(새 글이 없어도 뜬다)
  const [away, setAway] = useState(false)
  useLayoutEffect(() => {
    const el = listRef.current
    const added = arrivals(prevIdsRef.current, threadMessages)
    prevIdsRef.current = new Set(threadMessages.map((m) => m.id))
    if (!el) return
    if (added === null) {
      el.scrollTop = el.scrollHeight
      stuckRef.current = true
      setAway(false)
      return
    }
    const { follow, unseen: more } = followOnAppend(added, stuckRef.current, (m) => m.author.id === currentUserId)
    if (follow) {
      el.scrollTop = el.scrollHeight
      setUnseen(0)
    } else if (more > 0) setUnseen((n) => n + more)
  }, [threadMessages, currentUserId])
  // 보내는 중 말풍선은 내 글이다 — 늘 따라간다. 「갱신 중」 한 줄은 맨 아래에 있을 때만
  useLayoutEffect(() => {
    const el = listRef.current
    if (el && showPending.length > 0) {
      el.scrollTop = el.scrollHeight
      stuckRef.current = true
      setUnseen(0)
      setAway(false)
    }
  }, [showPending.length])
  useLayoutEffect(() => {
    const el = listRef.current
    if (el && rebuildWait && stuckRef.current) el.scrollTop = el.scrollHeight
  }, [rebuildWait])
  function onListScroll() {
    const el = listRef.current
    if (!el) return
    const atBottom = isStuckToBottom(el)
    if (atBottom && unseen > 0) setUnseen(0)
    // 사진이 늘어나면 스크롤 없이도 바닥에서 멀어진다 — 위로 올린 때에만 떨어진 것으로 본다(message-list 와 같다)
    const movedUp = el.scrollTop < lastTopRef.current - 1
    lastTopRef.current = el.scrollTop
    stuckRef.current = atBottom || (stuckRef.current && !movedUp)
    setAway(!stuckRef.current)
  }
  function jumpToLatest() {
    const el = listRef.current
    if (!el) return
    stuckRef.current = true
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" })
    setUnseen(0)
    setAway(false)
  }

  // 주소가 스레드의 글 하나를 가리키면(#m-<id>) 그 글을 가운데 두고 잠시 강조 — 옴니스 답의 각주 · 파일 카드 「원문 글로」.
  // 맨 아래로 내리는 위 효과 뒤에 돈다(선언 순서). 스레드에 없는 글(오래돼 안 받은 글)이면 그대로 둔다
  const [arrivedId, setArrivedId] = useState<string | null>(null)
  const arrivalDone = useRef(false)
  useEffect(() => {
    if (arrivalDone.current) return
    const id = anchoredMessageId(window.location.hash)
    if (!id) return
    const target = listRef.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`)
    if (!target) return
    arrivalDone.current = true
    target.scrollIntoView({ block: "center" })
    setArrivedId(id)
    const t = setTimeout(() => setArrivedId(null), 2400)
    return () => clearTimeout(t)
  }, [threadMessages.length])

  // 하위 업무 글 표시 — 묶음 첫 줄이거나 앞 줄과 업무가 바뀔 때만 단다(같은 업무 글이 이어지면 한 번만)
  const threadTags = new Map<string, NonNullable<Message["thread"]>>()
  let lastThread: string | null | undefined
  for (const row of rows) {
    if (row.type === "day") {
      lastThread = undefined
      continue
    }
    const m = row.message
    if (m.thread && (row.groupStart || lastThread !== m.thread.id)) threadTags.set(row.key, m.thread)
    lastThread = m.isEvent ? undefined : (m.thread?.id ?? null)
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      {forwardSheet.sheet}
      <Tabs defaultValue="thread" className="flex h-full flex-col">
        {/* #9: "결과" 탭 제거 — task-detail에 동일 체크리스트 존재 (중복 제거) */}
        <TabsList className="grid h-10 w-full shrink-0 grid-cols-2 rounded-none border-b bg-transparent p-0 in-data-[messenger]:h-12 in-data-[messenger]:[&_button]:text-[15.5px]">
          <TabsTrigger
            value="thread"
            className="rounded-none data-[state=active]:border-b-2 data-[state=active]:border-primary data-[state=active]:shadow-none"
          >
            스레드
          </TabsTrigger>
          <TabsTrigger
            value="history"
            className="rounded-none data-[state=active]:border-b-2 data-[state=active]:border-primary data-[state=active]:shadow-none"
          >
            히스토리
          </TabsTrigger>
        </TabsList>

        <TabsContent value="thread" className="mt-0 flex min-h-0 flex-1 flex-col p-0">
          {isWeeklyReportTask(taskName) && (
            <div data-weekly-thread-bar className="shrink-0 border-b px-3 py-2">
              <WeeklyReportButton roomId={taskId} taskId={taskId} onPosted={refresh} className="h-[44px] w-full" />
            </div>
          )}
          <div className="relative flex min-h-0 flex-1 flex-col">
          {/* 위로 올려 읽는 중 — 끌어내리지 않고 단추로 알린다(전사방 · 옴니스 방과 같은 부품) */}
          <ScrollToBottom show={away || unseen > 0} count={unseen} onClick={jumpToLatest} />
          <div ref={listRef} data-keep-bottom onScroll={onListScroll} className="flex-1 overflow-auto p-3 in-data-[messenger]:py-4">
            <div role="log" aria-label="업무 스레드" className="flex flex-col">
              {threadMessages.length === 0 && (
                <div className="rounded-md border border-dashed p-4 text-center text-[11px] text-muted-foreground in-data-[messenger]:text-[14px]">
                  스레드 메시지 없음
                </div>
              )}
              {rows.map((row) => {
                if (row.type === "day") return <DayDivider key={row.key} label={row.label} />
                const m = row.message
                const kind = eventKindOf(m)
                const threadTag = threadTags.get(row.key)
                if (kind) {
                  const fresh = new Date(m.createdAt).getTime() > mountedAt
                  return (
                    <div key={row.key} className={fresh ? MESSAGE_ENTER : undefined}>
                      <EventRow kind={kind} iso={m.createdAt}>
                        {kind === "TASK_CREATED" ? (
                          <>
                            <span className="font-medium text-foreground/80">{m.author.name}</span> 님이 업무를 만들었습니다
                          </>
                        ) : (
                          <>
                            <span className="font-medium text-foreground/80">옴니스</span> {eventSummary(kind, m.content)}
                          </>
                        )}
                      </EventRow>
                    </div>
                  )
                }
                const missing = missingOf(m)
                const forwardedMeeting = m.forward && !m.deletedAt ? (m.meeting ?? null) : null
                return (
                  <div
                    key={row.key}
                    data-message-id={m.id}
                    data-arrived={arrivedId === m.id ? "" : undefined}
                    {...longPress.bind(m.id, !m.deletedAt && editingId !== m.id)}
                    className={`group/msg relative -mx-3 flex gap-2.5 px-3 transition-colors duration-700 in-data-[messenger]:gap-3 hover:bg-muted/40 data-[arrived]:bg-primary/10 ${row.groupStart ? "mt-2.5 pt-1 in-data-[messenger]:mt-4" : ""} ${row.groupEnd ? "pb-1" : ""} ${
                      new Date(m.createdAt).getTime() > mountedAt ? MESSAGE_ENTER : ""
                    }`}
                  >
                    {/* 사진 묶음에 든 나머지 글의 자리 — 그 글로 찾아오는 길(알림 · 검색)이 여기 닿는다 */}
                    {(m._album ?? []).slice(1).map((id) => <span key={id} data-message-id={id} aria-hidden className="pointer-events-none absolute size-0" />)}
                    {row.groupStart ? (
                      <AuthorAvatar name={m.author.name} lgSize={38} className="mt-0.5" />
                    ) : (
                      // 묶음 안 줄은 아바타 자리에 hover 로 시간만 — 폭은 아바타와 같게 두고 글자는 띄워 본문 줄이 어긋나지 않게
                      <span className="relative w-[28px] shrink-0 in-data-[messenger]:w-[38px]">
                        <MessageTime
                          iso={m.createdAt}
                          compact
                          className="absolute right-0 top-[3px] text-[10px] in-data-[messenger]:top-[4px] in-data-[messenger]:text-[12px] opacity-0 group-hover/msg:opacity-100"
                        />
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      {row.groupStart && (
                        <div className="flex items-baseline gap-1.5 in-data-[messenger]:gap-2">
                          <span className="text-[13px] font-semibold in-data-[messenger]:text-[15.5px]">{m.author.name}</span>
                          <MessageTime iso={m.createdAt} />
                          {m.editedAt && !m.deletedAt && <EditedMark createdAt={m.createdAt} editedAt={m.editedAt} />}
                        </div>
                      )}
                      {threadTag && (
                        <Link
                          href={`/tasks/${threadTag.id}`}
                          data-thread-task={threadTag.id}
                          title={threadTag.name}
                          className="mb-0.5 inline-flex max-w-full items-center rounded-full border border-primary/15 bg-primary/8 px-2 py-px text-[11px] font-medium text-primary/90 backdrop-blur-sm transition-colors hover:bg-primary/15 in-data-[messenger]:px-2.5 in-data-[messenger]:py-0.5 in-data-[messenger]:text-[13px]"
                        >
                          <span className="mr-0.5 opacity-60">#</span>
                          <span className="truncate">{threadTag.name}</span>
                        </Link>
                      )}
                      {m.replyTo && (
                        <div
                          className="mb-0.5 max-w-full truncate rounded-md border-l-2 border-primary/40 bg-muted/60 px-2 py-0.5 text-[11px] text-muted-foreground in-data-[messenger]:px-3 in-data-[messenger]:py-1 in-data-[messenger]:text-[13.5px]"
                          title={m.replyTo.content}
                        >
                          <span className="font-medium">{m.replyTo.authorName}</span> · {m.replyTo.content}
                        </div>
                      )}
                      {editingId === m.id ? (
                        // 고치기는 줄 자리에서 한다 — 창을 띄우면 앞뒤 대화가 가려진다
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
                                if (!next || next === m.content) return setEditingId(null)
                                void changeMessage(m.id, {
                                  method: "PATCH",
                                  headers: { "content-type": "application/json" },
                                  body: JSON.stringify({ content: next }),
                                })
                              }
                            }}
                            rows={Math.min(6, editDraft.split("\n").length + 1)}
                            className="w-full resize-none rounded-md border p-1.5 text-[13px] outline-none ring-1 ring-primary/30 in-data-[messenger]:p-2.5 in-data-[messenger]:text-[16px]"
                          />
                          <span className="text-[10.5px] text-muted-foreground in-data-[messenger]:text-[12.5px]">Enter 저장 · Esc 취소</span>
                        </div>
                      ) : m.weekly && !m.deletedAt ? (
                        <WeeklyReportCard weekly={m.weekly} files={m.files ?? []} messageId={m.id} mine={currentUserId === m.author.id} />
                      ) : (
                        <div
                          className={`whitespace-pre-wrap break-keep text-[13px] leading-[1.6] in-data-[messenger]:text-[17px] [overflow-wrap:anywhere] ${
                            m.deletedAt ? "italic text-muted-foreground" : ""
                          }`}
                        >
                          {m.deletedAt ? (
                            m.content
                          ) : m.forward ? (
                            <ForwardedBody
                              forward={forwardedMeeting ? { ...m.forward, body: "" } : m.forward}
                              comment={<MessageContent content={tidyBody(m.forward.comment ?? "")} tasks={refs.tasks} />}
                              body={<MessageContent content={tidyBody(m.forward.body)} tasks={refs.tasks} />}
                            />
                          ) : (
                            <MessageContent content={tidyBody(missing ? missingAttachmentRest(missing) : m.files?.length ? visibleBody(m.content) : m.content)} tasks={refs.tasks} />
                          )}
                        </div>
                      )}
                      {forwardedMeeting && (
                        <div className="mt-1.5">
                          <MeetingNoteCard meeting={forwardedMeeting} files={m.files ?? []} messageId={m.id} forwarded />
                        </div>
                      )}
                      {!m.deletedAt && !m.weekly && !forwardedMeeting && m.files && m.files.length > 0 && <MessageFiles files={m.files} />}
                      {/* 「수정됨」 은 묶음 첫 줄 머리에만 있다 — 묶음 안에서 고친 줄에도 단다 */}
                      {!row.groupStart && m.editedAt && !m.deletedAt && <EditedMark createdAt={m.createdAt} editedAt={m.editedAt} />}
                      {missing && <MissingAttachmentTile attachment={missing} />}
                    </div>
                    {/* 줄 오른쪽에 붙는다 — 본문 폭을 줄이지 않게 hover 에만 보인다 */}
                    {!m.deletedAt && editingId !== m.id && (
                      // 길게 눌러 연 메뉴는 붙잡아 둔다(글래스 판) — 밖을 누르거나 하나를 고르면 닫힌다
                      <div
                        data-message-actions={m.id}
                        data-open={longPress.menuId === m.id ? "" : undefined}
                        className={`absolute right-2 top-0 flex gap-0.5 rounded-md px-0.5 transition-opacity focus-within:opacity-100 group-hover/msg:opacity-100 ${
                          longPress.menuId === m.id ? "glass opacity-100" : "border bg-background opacity-0 shadow-sm"
                        }`}
                      >
                        <button
                          type="button"
                          aria-label="답장"
                          title="답장"
                          onClick={() => {
                            longPress.closeMenu()
                            // 하위 업무 글에 답하면 그 업무에 저장한다
                            setReplyTarget({ id: m.id, authorName: m.author.name, content: m.content.slice(0, 80), taskId: m.thread?.id })
                          }}
                          className="rounded p-1 text-muted-foreground in-data-[messenger]:p-2 in-data-[messenger]:[&_svg]:size-[18px] hover:bg-muted"
                        >
                          <HugeiconsIcon icon={ArrowTurnBackwardIcon} size={13} />
                        </button>
                        {!missing && (currentUserId === m.author.id || !isWeeklyMessage(m)) && (
                          <button
                            type="button"
                            aria-label="전달"
                            title="전달"
                            onClick={() => {
                              longPress.closeMenu()
                              forwardSheet.forward(m._album ?? [m.id])
                            }}
                            className="rounded p-1 text-muted-foreground in-data-[messenger]:p-2 in-data-[messenger]:[&_svg]:size-[18px] hover:bg-muted"
                          >
                            <HugeiconsIcon icon={ArrowTurnForwardIcon} size={13} />
                          </button>
                        )}
                        {currentUserId === m.author.id && (
                          <>
                            {/* 카톡에서 옮겨 온 글은 카톡 원문과 같아야 해 고치지 않는다(lib/message-edit.ts) */}
                            {!isKakaoMessage(m) && !isWeeklyMessage(m) && !m.forward && (
                              <button
                                type="button"
                                aria-label="수정"
                                title="수정"
                                onClick={() => {
                                  longPress.closeMenu()
                                  setEditDraft(m.content)
                                  setEditingId(m.id)
                                }}
                                className="rounded p-1 text-muted-foreground in-data-[messenger]:p-2 in-data-[messenger]:[&_svg]:size-[18px] hover:bg-muted"
                              >
                                <HugeiconsIcon icon={PencilEdit01Icon} size={13} />
                              </button>
                            )}
                            <button
                              type="button"
                              aria-label="삭제"
                              title="삭제"
                              onClick={() => {
                                longPress.closeMenu()
                                const ids = m._album ?? [m.id]
                                if (!window.confirm(ids.length > 1 ? `사진 ${m.files?.length ?? ids.length}장을 지울까요? 자리는 남고 내용만 사라집니다.` : "이 메시지를 지울까요? 자리는 남고 내용만 사라집니다.")) return
                                void (async () => {
                                  for (const id of ids) await changeMessage(id, { method: "DELETE" })
                                })()
                              }}
                              className="rounded p-1 text-muted-foreground in-data-[messenger]:p-2 in-data-[messenger]:[&_svg]:size-[18px] hover:bg-muted hover:text-destructive"
                            >
                              <HugeiconsIcon icon={Delete02Icon} size={13} />
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
              {showPending.map((p) => (
                <div key={p.key} ref={riseFromComposer} className="-mx-3 mt-2.5 flex gap-2.5 px-3 pb-1 pt-1" aria-live="polite">
                  <span className="w-[28px] shrink-0 in-data-[messenger]:w-[38px]" />
                  <div className="min-w-0 flex-1">
                    <div className={`whitespace-pre-wrap break-keep text-[13px] leading-[1.6] in-data-[messenger]:text-[17px] [overflow-wrap:anywhere] ${SENDING_DIM}`}>
                      {tidyBody(p.content)}
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground in-data-[messenger]:text-[13px]">
                      <Spinner className="h-3 w-3" />
                      보내는 중…
                    </div>
                  </div>
                </div>
              ))}
              {rebuildWait && showPending.length === 0 && (
                <div
                  role="status"
                  aria-live="polite"
                  className={`flex items-center gap-2 py-1.5 pl-9 text-[12px] text-muted-foreground in-data-[messenger]:pl-[50px] in-data-[messenger]:text-[14px] ${MESSAGE_ENTER}`}
                >
                  <Spinner className="h-3.5 w-3.5 text-primary" />
                  <span className="break-keep">
                    <span className="font-medium text-foreground/80">옴니스</span>가 업무를 갱신하고 있어요
                  </span>
                </div>
              )}
            </div>
          </div>
          </div>
          {/* #10: Composer 내장 (규칙 18 — List는 Composer 동반 필수). 채팅 입력창과 같은 기능 */}
          <ThreadComposer
            taskId={taskId}
            taskSlug={slug}
            tasks={refs.tasks}
            users={refs.users}
            files={refs.files}
            onPending={trackPending}
            onQueued={setRebuildWait}
            replyTo={replyTarget}
            onClearReply={() => setReplyTarget(null)}
            onRestoreReply={(reply) => setReplyTarget((cur) => cur ?? reply)}
            handoffKey={roomKey}
            onSent={onChanged}
          />
        </TabsContent>

        <TabsContent value="history" className="mt-0 flex-1 overflow-auto p-3">
          <div className="flex flex-col gap-2.5">
            {systemMessages.length === 0 && (
              <div className="rounded-md border border-dashed p-4 text-center text-[11px] text-muted-foreground in-data-[messenger]:text-[14px]">
                재구성 이력 없음
              </div>
            )}
            {systemMessages.map((m) => (
              <div
                key={m.id}
                className="flex items-start gap-2 rounded-md border bg-muted/40 px-2.5 py-2"
              >
                <HugeiconsIcon
                  icon={AiMagicIcon}
                  size={13}
                  className="mt-0.5 shrink-0 text-primary"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-1.5">
                    <Badge variant="secondary" className="h-4 px-1.5 text-[9px] in-data-[messenger]:h-6 in-data-[messenger]:text-[12px]">
                      {m.kind === "TASK_REBUILT"
                        ? "재구성"
                        : m.kind === "TASK_DONE"
                          ? "완료"
                          : m.kind === "TASK_DONE_PENDING"
                            ? "확인 대기"
                            : "생성"}
                    </Badge>
                    <span className="font-mono text-[10px] text-muted-foreground in-data-[messenger]:text-[12.5px]">
                      {formatTime(m.createdAt)}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11.5px] leading-[1.5] in-data-[messenger]:text-[15px]">{displayContent(m)}</div>
                </div>
              </div>
            ))}
          </div>
        </TabsContent>
      </Tabs>
    </div>
  )
}
