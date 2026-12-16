"use client"

import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { HugeiconsIcon } from "@hugeicons/react"
import { BubbleChatSparkIcon, Refresh01Icon, UserAdd01Icon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { DayDivider, MessageTime } from "@/components/chat/message-parts"
import { MESSAGE_ENTER, MessageFiles, SENDING_DIM, type FileInfo } from "@/components/chat/message-list"
import { riseFromComposer } from "@/components/chat/rise-from-composer"
import { OmnisAnswerBody } from "@/components/omnis/omnis-ask"
import { AnswerActions } from "@/components/omnis/answer-actions"
import { anchoredMessageId, answerAnchorId } from "@/lib/answer-actions"
import { layoutMessages, tidyBody } from "@/lib/chat-layout"
import { apiUrl } from "@/lib/base-path"
import type { BudgetBlock } from "@/lib/ai-budget-rules"
import { RaiseBudgetButton } from "@/components/messenger/raise-budget-button"
import { OMNIS_MESSAGE_MAX } from "@/lib/schemas/chat-room"
import { cn } from "@/lib/utils"
import type { OmnisRoomMessage } from "@/lib/omnis-room"
import type { AgentCard as AgentCardData, AgentRoomState } from "@/lib/agent/service"
import type { ToolUse } from "@/lib/agent/tool-trail"
import { answeredAfter, mergeLatest, prependOlder, showPendingBubble, unansweredQuestion } from "@/lib/agent/room-view"
import { isStuckToBottom, prependScrollDelta } from "@/lib/agent/scroll-follow"
import { writeSnapshot } from "@/lib/room-snapshot"
import { resolveHandoff } from "@/lib/chat-entry"
import { claimTaskStart } from "@/lib/task-start"
import { useComposerHandoff } from "@/hooks/use-composer-handoff"
import { useChatDraft } from "@/hooks/use-chat-draft"
import { createFrameBatcher } from "@/lib/agent/stream-words"
import { EMPTY_LIVE, foldChunk, liveText, readAgentStream, TOOL_LABEL, type LiveAnswer, type LiveTool } from "@/lib/agent/client-stream"
import { AgentCard } from "./agent-card"
import { AgentContextButton, AgentStatusLine, AgentStatusSheet, useAgentStatus, type StatusSection } from "./agent-status-line"
import { OmnisCommandList } from "./omnis-command-list"
import { matchCommands, moveActive, OMNIS_COMMANDS, type OmnisCommand, type OmnisCommandKey } from "@/lib/omnis-commands"
import { FeedbackDialog } from "@/components/settings/feedback-dialog"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { chatPrefs } from "./chat-prefs-client"
import { useRouter } from "next/navigation"
import { MAIL_RESUME_PARAM, MAIL_RESUME_TEXT } from "@/lib/mail/connect-return"
import type { FeedbackKind } from "@/lib/feedback"
import { HomeSuggestionCards } from "./home-suggestions"
import { ToolTrail } from "./tool-trail"
import { RoomHeader } from "./room-header"
import { SessionShareDialog } from "./session-share-dialog"
import { PromptStack } from "./prompt-card"
import type { PromptView } from "@/lib/schemas/omnis-prompt"
import { RoomMuteButton } from "./room-mute-button"
import { useChatUserId, useRoomListReload } from "./messenger-shell"
import { useRoomListNudge } from "@/hooks/use-room-list-nudge"
import { AttachChips, ComposerPlus, RoomComposer, type PickedFile } from "@/components/chat/room-composer"
import { useOmnisAttachments } from "./omnis-attach"
import { QueuePanel, useOmnisQueue, type QueueState } from "./omnis-queue"
import type { QueueItem } from "@/lib/agent/queue"
import { visibleBody } from "@/lib/attachment-text"
import { E2E_ATTACH, IS_DEMO } from "@/lib/demo"
import { noteUiSend } from "@/lib/ui-metrics/client"
import { collectClientEnv } from "@/lib/client-env-browser"
import { ScrollToBottom } from "@/components/chat/scroll-to-bottom"
import { countSince } from "@/lib/chat-follow"

const EXAMPLES = [
  "이번 주 마감인 업무 정리해 줘",
  "멈춰 있는 업무와 담당자 알려줘",
  "보유한 특허와 상표 현황은?",
  "올해 정부과제 목록 보여 줘",
]

/**
 * 옴니스 1:1 방. roomId 가 null 이면 「새 대화」 — 첫 글을 보내는 순간 방이 생기고 주소만 그 방으로 바꾼다(화면은 그대로).
 *
 * 답은 에이전트(lib/agent/, WorkflowAgent)가 스트림으로 보낸다. 읽기 도구는 바로 돌고, 쓰기는 확인 카드를 띄우고 멈춘다.
 * 카드의 [확인] 을 누르면 같은 실행이 이어지며 다시 스트림이 온다. 방의 글 · 카드는 DB 가 원본이라
 * 스트림이 끝날 때마다 방 상태를 다시 읽는다 — 새로고침해도 카드가 그대로 남는다.
 */
export function OmnisRoom({
  roomId: initialRoomId,
  roomName,
  initialMessages,
  initialCards = [],
  initialTools = {},
  initialHasMore = false,
  initialStopped = {},
  activeRun = null,
  embedded,
  muted = false,
  autoStartKey,
  onAutoStarted,
  origin = null,
  busyBy = null,
  owner = null,
  isOwner = true,
  memberCount = 1,
  initialQueue = [],
  initialPrompts = [],
  inbox = false,
}: {
  roomId: string | null
  roomName?: string
  initialMessages: OmnisRoomMessage[]
  initialCards?: AgentCardData[]
  initialTools?: Record<string, ToolUse[]>
  /** 처음 받은 글 앞에 더 있는가 — 위로 올리면 30개씩 더 받는다 */
  initialHasMore?: boolean
  /** 내가 멈춘 질문 id → 그때까지의 답 글 id(없으면 null) — 「중지됨」 · 「답을 멈췄어요」 */
  initialStopped?: Record<string, string | null>
  activeRun?: { id: string; status: string } | null
  /**
   * 오른쪽 패널 안에 끼울 때. 머리줄을 그리지 않고(패널이 그린다), 새 방이 생겨도 주소를 바꾸지 않는다 —
   * 패널은 어느 화면 위에나 열린다. 확인 카드 · 다시 붙기는 방 화면과 같은 코드다
   */
  embedded?: { onRoomCreated?: (roomId: string) => void }
  /** 이 방의 옴니스 답 푸시를 껐는가 */
  muted?: boolean
  /**
   * 「Omnis 와 함께 업무 시작하기」 가 넘긴 일회용 키(lib/task-start.ts). 새 대화(roomId null)일 때만, 그 키의 글을 한 번 보낸다.
   * 이미 보낸 키(더블탭 · 뒤로 가기 뒤 다시 들어옴)면 아무것도 하지 않는다. 보내다 실패하면 ask 가 입력칸에 글을 남긴다
   */
  autoStartKey?: string
  /** 그 키를 받아 처리했다(보냈든 이미 보낸 것이든) — 패널이 요청을 지운다 */
  onAutoStarted?: (key: string) => void
  /** 사람 방의 @옴니스 로 연 공유 세션이면 그 방(보는 사람 기준 이름). 참여자 누구나 보고 이어 묻는다 */
  origin?: { id: string; title: string } | null
  /** 남이 연 실행이 돌고 있으면 그 사람 이름 — 그 답은 끝나면 방에 남는다(남의 스트림에는 붙지 않는다) */
  busyBy?: string | null
  /** 세션 주인 — 남이 공유해 준 세션이면 머리줄에 「○○님의 대화」 */
  owner?: { id: string; name: string } | null
  /** 내가 주인인가 — 주인만 공유 · 해제 · 인계(lib/omnis-session-share.ts) */
  isOwner?: boolean
  /** 볼 수 있는 사람 수(주인 포함) */
  memberCount?: number
  /** 아직 보내지 않은 글(입력 큐) */
  initialQueue?: QueueItem[]
  /** 옴니스가 먼저 물은 카드(lib/proactive) — 매단 글 아래에 그린다 */
  initialPrompts?: PromptView[]
  /** 옴니스가 먼저 말 거는 방 — 공유 · 대화 삭제를 두지 않는다 */
  inbox?: boolean
}) {
  const reloadList = useRoomListReload()
  const nudgeRoomList = useRoomListNudge()
  const [roomId, setRoomId] = useState(initialRoomId)
  const [messages, setMessages] = useState(initialMessages)
  const [cards, setCards] = useState(initialCards)
  const [prompts, setPrompts] = useState(initialPrompts)
  const changePrompt = useCallback((p: PromptView) => setPrompts((prev) => prev.map((x) => (x.id === p.id ? p : x))), [])
  const [tools, setTools] = useState(initialTools)
  const [draft, setDraft] = useState("")
  /** 보내는 중인 글 — 방 글에 그 질문(questionId)이 들어올 때까지 옅게 보인다 */
  const [pending, setPending] = useState<{ content: string; questionId: string | null; files?: FileInfo[] } | null>(null)
  /** ＋ 로 고른 파일 — 고르는 즉시 올리고, 질문을 보낼 때 id 를 붙인다(./omnis-attach.tsx) */
  const attach = useOmnisAttachments()
  /** 답하는 중에 보낸 글 — 턴이 끝나면 서버가 묶어 보낸다 */
  const { items: queue, itemsRef: queueRef, apply: applyQueue, add: addToQueue, edit: editQueue, remove: removeFromQueue } = useOmnisQueue(initialQueue)
  const [sendingHeld, setSendingHeld] = useState(false)
  /** 스트림으로 받는 중인 답. null 이면 읽고 있지 않다 */
  const [live, setLive] = useState<LiveAnswer | null>(null)
  /**
   * 서버에서 돌고 있는 실행(id). 스트림을 읽지 않아도 서버는 답을 쓰는 중일 수 있다 — 새로고침 · 앱 전환 · 연결 끊김.
   * 이 값이 있으면 「답을 못 받았다」 고 하지 않고 그 실행의 스트림에 다시 붙는다(lib/agent/room-view.ts)
   */
  const [running, setRunning] = useState<string | null>(activeRun?.status === "RUNNING" ? activeRun.id : null)
  /** 공유 세션에서 남이 연 실행이 돌고 있다 — 그 사람 이름. 끝날 때까지 방을 몇 초마다 다시 읽는다(남의 스트림에는 붙지 않는다) */
  const [busyName, setBusyName] = useState<string | null>(busyBy)
  /** 공유 창 — 머리줄 「공유」 · 답 공유 창의 「이 대화를 공유하기」 가 연다 */
  const [shareOpen, setShareOpen] = useState(false)
  const [shareInfo, setShareInfo] = useState({ owner, isOwner, memberCount })
  const [deciding, setDeciding] = useState<{ id: string; decision: "approve" | "reject" } | null>(null)
  const [stopped, setStopped] = useState(initialStopped)
  /**
   * 「답변 중지」 를 눌렀다 — 서버가 멈추고 방을 다시 읽을 때까지. 상태(stopping)는 단추 모양,
   * ref 는 같은 순간 도는 스트림 읽기 · 다시 붙기가 바로 알게(상태는 다음 그리기에야 보인다)
   */
  const [stopping, setStopping] = useState(false)
  const stoppingRef = useRef(false)
  /** 중지 API 를 불렀다 — 뒷정리(다시 읽기 · 보내는 중 글 걷기)는 stopRun 이 한다. 끊긴 흐름들은 손대지 않고 빠진다 */
  const stopCalled = useRef(false)
  /** 지금 읽는 스트림의 실행 id(x-agent-run-id) — 중지가 멈출 대상 */
  const streamRun = useRef<string | null>(null)
  /** 지금 읽는 스트림의 요청 — 중지를 누르면 끊는다 */
  const streamAbort = useRef<AbortController | null>(null)
  /** 새 대화는 첫 글을 보낸 뒤에야 방 id 가 생긴다 — 중지 뒤 다시 읽을 방 */
  const roomRef = useRef(initialRoomId)
  const [error, setError] = useState<string | null>(null)
  /** 서버에 닿지 못한 질문 — 말풍선을 남기고 그 밑에 「다시 보내기」(전사방 _failed 와 같은 모양). 예전에는 말풍선이 사라지고 입력칸으로 돌아갔다 */
  const [failed, setFailed] = useState<{ body: { content: string; fileIds?: string[]; clientId?: string }; shown: string; files?: FileInfo[]; reason: string } | null>(null)
  /** 상한(429) 안내 — 사람별 하루 · 회사 월 비용 상한, 데모 하루 상한. 입력창 위에 남겨 둔다(토스트만으로는 왜 안 되는지 금방 사라진다) */
  const [quotaNotice, setQuotaNotice] = useState<string | null>(null)
  /** 비용 상한이면 그 정보 — 관리자는 그 자리에서 올린다(lib/ai-budget-rules BudgetBlock) */
  const [quotaBudget, setQuotaBudget] = useState<BudgetBlock | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const router = useRouter()
  /** 입력창 안 모델 칩 · 정보 시트(모델 · 컨텍스트 · 사용량 · 권한 모드) */
  const [sheet, setSheet] = useState<{ open: boolean; focus?: StatusSection }>({ open: false })
  const [feedback, setFeedback] = useState<{ open: boolean; kind: FeedbackKind }>({ open: false, kind: "idea" })
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  /** / 명령 목록에서 고른 줄 */
  const [commandActive, setCommandActive] = useState(0)
  /** 입력창 칸(머리 · 글 칸과 겹쳐 뜨는 폰 유리) — 높이를 재서 글 칸 끝 여백에 넘긴다 */
  const chromeRoot = useRef<HTMLDivElement>(null)
  const composerBox = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [mountedAt] = useState(() => Date.now())
  /** 지금 읽고 있는 스트림 수 — 다시 붙기가 겹치지 않게 */
  const streams = useRef(0)
  /** 보내기 잠금 — 상태(pending)는 다음 그리기에야 보여 같은 순간 두 번 누르면 둘 다 지나갔다 */
  const sendingRef = useRef(false)
  const busy = pending !== null || live !== null || deciding !== null || running !== null
  /**
   * 이 화면에서 흘러 들어와 이미 보인 글 — 보낸 질문(보내는 중 말풍선)과 흐르던 답. 방을 다시 읽어 확정 글로 갈아 끼울 때
   * 다시 아래에서 떠오르지 않게(MESSAGE_ENTER) 뺀다. 흐르는 것이 없을 때 들어온 글(공유 세션의 남의 글 등)은 그대로 떠오른다
   */
  const [quiet, setQuiet] = useState<ReadonlySet<string>>(() => new Set())
  const flowingRef = useRef(false)
  const messagesRef = useRef(messages)
  useLayoutEffect(() => {
    flowingRef.current = pending !== null || live !== null || deciding !== null
    messagesRef.current = messages
  })
  const { status: agentStatus, setStatus: setAgentStatus } = useAgentStatus(roomId, busy)
  // 폰 메신저는 입력창 칸이 글 위에 뜬다(전사 · 사람 방과 같은 유리, chat-panel.tsx) — 칸 높이를 재서 글 칸 끝 여백에 넘긴다.
  // 맨 아래에 붙어 보던 중이면 높이가 바뀌어도 맨 아래를 지킨다
  useLayoutEffect(() => {
    const root = chromeRoot.current
    const composer = composerBox.current
    if (!root || !composer || !root.closest("[data-messenger]")) return
    const measure = () => {
      const list = listRef.current
      const fromBottom = list ? list.scrollHeight - list.clientHeight - list.scrollTop : 0
      root.style.setProperty("--room-bottom-h", `${composer.offsetHeight}px`)
      if (list) list.scrollTop = list.scrollHeight - list.clientHeight - fromBottom
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(composer)
    return () => observer.disconnect()
  }, [])
  const userId = useChatUserId()
  const [hasMore, setHasMore] = useState(initialHasMore)
  const [loadingOlder, setLoadingOlder] = useState(false)
  /** 앞 페이지를 붙이기 전의 스크롤 높이 — 붙인 뒤 보던 자리를 그대로 두려고 */
  const anchor = useRef<number | null>(null)

  /**
   * 맨 아래에 붙어 있는가 — 붙어 있을 때만 새 글 · 흘러 드는 답을 따라 내려간다(lib/agent/scroll-follow.ts).
   * 사용자가 위로 올리면(터치 · 휠 · 키보드 모두 scroll 이벤트로 나타난다) 놓고, 직접 아래로 내려 가까워지면 다시 붙는다.
   * 예전에는 답이 한 조각 올 때마다 무조건 끝으로 내려 읽던 자리를 빼앗았다(2026-10-29)
   */
  const stickRef = useRef(true)
  /** 맨 아래에서 떨어져 있다 → 「맨 아래로」 단추 */
  const [away, setAway] = useState(false)
  /** 떨어질 때의 끝 글 · 그때 답이 흐르고 있었는가 — 그 뒤에 붙은 글(흐르기 시작한 답 포함)을 단추 배지에 센다 */
  const [awayFrom, setAwayFrom] = useState<{ lastId: string | null; live: boolean } | null>(null)
  /** 맨 아래로 내려가는 부드러운 스크롤 중 — 그사이 scroll 이벤트는 바닥이 아니어도 붙어 있는 것으로 본다 */
  const followingRef = useRef(false)

  // 아래로 붙이는 것은 새 글이 끝에 붙었을 때만 — 위로 올려 앞 글을 붙일 때(길이만 바뀜) 끝으로 튀지 않게
  // 그리기 전에 내려 한 프레임이라도 새 글이 아래에 잘려 보이지 않게(useLayoutEffect)
  const lastId = messages.at(-1)?.id
  useLayoutEffect(() => {
    const el = listRef.current
    if (!el) return
    if (stickRef.current) el.scrollTop = el.scrollHeight
  }, [lastId, cards.length, pending, live, error, queue.length])

  useLayoutEffect(() => {
    const el = listRef.current
    if (el && anchor.current !== null) {
      el.scrollTop += prependScrollDelta(anchor.current, el.scrollHeight)
      anchor.current = null
    }
  }, [messages])

  // 공유 링크(#m-<답 id>)로 들어오면 그 답으로 옮겨 잠깐 칠한다. 아래로 붙기는 놓는다 — 다음 새 글이 다시 끝으로 끌지 않게.
  // 첫 페이지(최근 30개) 밖의 답이면 옮기지 않는다
  useEffect(() => {
    const id = embedded ? null : anchoredMessageId(window.location.hash)
    if (!id) return
    const el = document.getElementById(answerAnchorId(id))
    if (!el) return
    stickRef.current = false
    const raf = requestAnimationFrame(() => {
      el.scrollIntoView({ block: "start" })
      el.classList.add("bg-amber-200/40", "dark:bg-amber-400/10")
    })
    const t = setTimeout(() => el.classList.remove("bg-amber-200/40", "dark:bg-amber-400/10"), 2000)
    return () => {
      cancelAnimationFrame(raf)
      clearTimeout(t)
    }
    // 들어온 순간 한 번만 — 패널 여부는 그사이 바뀌지 않는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** 떨어져 있는 동안 붙은 글 수 — 떨어질 때 없던 답이 흐르고 있으면 그것도 하나로 센다 */
  const unseen = away && awayFrom ? countSince(messages.map((m) => m.id), awayFrom.lastId, !!live && !awayFrom.live) : 0

  function followBottom() {
    const el = listRef.current
    if (!el) return
    stickRef.current = true
    followingRef.current = true
    setAway(false)
    setAwayFrom(null)
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" })
  }

  /** 위로 올리면 — 지금 맨 앞 글보다 앞의 30개 */
  const loadOlder = useCallback(async () => {
    if (!roomId || !hasMore || loadingOlder || messages.length === 0) return
    setLoadingOlder(true)
    try {
      const res = await fetch(apiUrl(`/api/agent/rooms/${roomId}?before=${encodeURIComponent(messages[0].createdAt)}`), { cache: "no-store" })
      if (!res.ok) throw new Error()
      const page = (await res.json()) as { messages: OmnisRoomMessage[]; tools: Record<string, ToolUse[]>; hasMore: boolean; stopped?: Record<string, string | null>; prompts?: PromptView[] }
      anchor.current = listRef.current?.scrollHeight ?? null
      setMessages((prev) => prependOlder(prev, page.messages))
      setTools((prev) => ({ ...page.tools, ...prev }))
      setStopped((prev) => ({ ...(page.stopped ?? {}), ...prev }))
      if (page.prompts?.length) setPrompts((prev) => mergePrompts(page.prompts!, prev))
      setHasMore(page.hasMore)
    } catch {
      toast.error("앞의 대화를 불러오지 못했습니다")
    } finally {
      setLoadingOlder(false)
    }
  }, [roomId, hasMore, loadingOlder, messages])

  // 기기에 저장 — 다음에 이 방을 열 때 서버를 기다리지 않고 바로 그린다(lib/chat-cache.ts). 최근 30개만
  useEffect(() => {
    if (!roomId || !userId || messages.length === 0) return
    writeSnapshot(userId, `room:${roomId}`, {
      checkedAt: new Date().toISOString(),
      messages: messages.map((m) => ({
        id: m.id,
        author: m.fromOmnis ? { id: "omnis", name: "옴니스" } : isPeer(m, userId) ? m.author! : { id: userId, name: "나" },
        mine: !m.fromOmnis && !isPeer(m, userId),
        fromOmnis: m.fromOmnis,
        content: m.content,
        createdAt: m.createdAt,
        // 방을 여는 동안(cached-room-preview.tsx)도 각주 · 파일 카드를 평소처럼 그리려고 함께 둔다
        ...(m.sources?.length ? { sources: m.sources } : {}),
        ...(m.files?.length ? { files: m.files } : {}),
      })),
    })
  }, [roomId, userId, messages])

  /** 방 상태를 DB 에서 다시 — 스트림이 끝날 때마다. 돌고 있는 실행도 함께 안다 */
  const refresh = useCallback(async (id: string) => {
    const res = await fetch(apiUrl(`/api/agent/rooms/${id}`), { cache: "no-store" }).catch(() => null)
    if (!res?.ok) return null
    const state = (await res.json()) as AgentRoomState
    if (flowingRef.current) {
      const known = new Set(messagesRef.current.map((m) => m.id))
      const arrived = state.messages.filter((m) => !known.has(m.id)).map((m) => m.id)
      if (arrived.length) setQuiet((q) => new Set([...q, ...arrived]))
    }
    // 위로 올려 받아 둔 앞 글은 남긴다(최근 페이지만 다시 받는다)
    setMessages((prev) => mergeLatest(prev, state.messages))
    setCards(state.cards)
    if (state.prompts) setPrompts((prev) => mergePrompts(prev, state.prompts!))
    setTools((prev) => ({ ...prev, ...(state.tools ?? {}) }))
    // 최근 페이지의 질문은 서버 값으로 갈아 끼우고, 위로 올려 받아 둔 앞 질문의 값은 남긴다
    setStopped((prev) => {
      const ids = new Set(state.messages.map((m) => m.id))
      return { ...Object.fromEntries(Object.entries(prev).filter(([k]) => !ids.has(k))), ...(state.stopped ?? {}) }
    })
    setRunning(state.activeRun?.status === "RUNNING" ? state.activeRun.id : null)
    applyQueue(state.queue ?? [])
    setBusyName(state.busyBy ?? null)
    setShareInfo({ owner: state.room.owner ?? null, isOwner: state.room.isOwner ?? true, memberCount: state.room.memberCount ?? 1 })
    return state
  }, [applyQueue])

  useEffect(() => {
    if (!busyName || !roomId) return
    const t = window.setInterval(() => void refresh(roomId), 4000)
    return () => window.clearInterval(t)
  }, [busyName, roomId, refresh])

  /** 중지 — 아래 stopRun. consume 이 실행 id 를 받는 순간 부를 수 있게 ref 로 둔다 */
  const stopRunRef = useRef<(runId: string) => Promise<void>>(async () => {})
  /** 멈출 실행 없이 흐름이 끝났다(거절 · 답이 막 끝남) — 중지를 기다리던 단추를 푼다 */
  const releaseStop = useCallback(() => {
    if (stoppingRef.current && !stopCalled.current) {
      stoppingRef.current = false
      setStopping(false)
    }
  }, [])

  /** 스트림 응답을 끝까지 읽는다. 실패(JSON)면 메시지를 던진다 */
  const consume = useCallback(async (res: Response, onHeaders?: (h: Headers) => void) => {
    if (!res.ok || !res.headers.get("content-type")?.includes("text/event-stream")) {
      // 멈출 실행이 생기지 않았다(거절 · 오류)
      releaseStop()
      const data = (await res.json().catch(() => null)) as { error?: string; budget?: BudgetBlock } | null
      throw Object.assign(new Error(data?.error ?? `답을 받지 못했습니다 (${res.status})`), { status: res.status, budget: data?.budget })
    }
    onHeaders?.(res.headers)
    const runId = res.headers.get("x-agent-run-id")
    if (runId) streamRun.current = runId
    // 실행 id 를 받기 전에 중지를 눌렀다 — 받는 즉시 멈춘다
    if (stoppingRef.current && runId) {
      void res.body?.cancel().catch(() => {})
      void stopRunRef.current(runId)
      throw new DOMException("답변 중지", "AbortError")
    }
    streams.current++
    try {
      setLive(EMPTY_LIVE)
      let last = EMPTY_LIVE
      // 덩어리마다 그리면 글자가 들쭉날쭉 튄다 — 한 프레임(늦어도 50ms)에 온 것을 한 번에 그린다(lib/agent/stream-words.ts)
      const batch = createFrameBatcher(() => setLive(last))
      try {
        await readAgentStream(res, (c) => {
          last = foldChunk(last, c)
          batch.schedule()
        })
      } finally {
        batch.now()
      }
      if (last.error) throw new Error(last.error)
    } finally {
      streams.current--
      streamRun.current = null
    }
  }, [releaseStop])

  /**
   * 돌고 있는 실행에 다시 붙는다(처음부터 다시 받는다). 끝나면 방을 다시 읽고, 그래도 돌고 있으면(구간이 이어졌거나
   * 스트림만 끊겼으면) 조금 쉬었다 또 붙는다. 다시 붙기가 겹치지 않게 하나만 돈다
   */
  const following = useRef(false)
  const follow = useCallback(
    async (id: string, runId: string) => {
      if (following.current) return
      following.current = true
      try {
        for (let attempt = 0; attempt < 6; attempt++) {
          try {
            const ctrl = new AbortController()
            streamAbort.current = ctrl
            await consume(await fetch(apiUrl(`/api/agent/runs/${runId}/stream`), { cache: "no-store", signal: ctrl.signal }))
          } catch {
            // 이미 끝났으면 409 · 연결이 끊겼으면 네트워크 오류 — 어느 쪽이든 방 상태가 답이다
          }
          // 중지를 눌러 끊었다 — 방을 다시 읽는 것은 중지(stopRun)가 한다. 흐르던 글은 그때까지 그대로 둔다
          if (stopCalled.current) return
          setLive(null)
          const state = await refresh(id)
          if (!state) return // 연결이 없다 — 돌아오면(online · visibilitychange) 다시 붙는다
          if (state.activeRun?.status !== "RUNNING") return
          // 쌓아 둔 글로 다음 턴이 열렸다 — 새 실행이니 처음부터 다시 센다
          if (runId !== state.activeRun.id) attempt = -1
          runId = state.activeRun.id
          if (attempt < 0) continue
          await new Promise((r) => setTimeout(r, 800 * (attempt + 1)))
        }
        // 여섯 번을 붙어도 끝나지 않으면 기다림을 푼다 — 서버는 5분 넘게 갱신 없는 실행을 죽은 것으로 본다
        setRunning(null)
      } finally {
        following.current = false
        if (!stopCalled.current) {
          setLive(null)
          releaseStop()
        }
      }
    },
    [consume, refresh, releaseStop],
  )

  // 새로고침 · 재접속 — 돌고 있는 실행이 있으면 그 스트림에 다시 붙는다
  const reattached = useRef(false)
  useEffect(() => {
    if (reattached.current || !initialRoomId || activeRun?.status !== "RUNNING") return
    reattached.current = true
    void follow(initialRoomId, activeRun.id)
  }, [initialRoomId, activeRun, follow])

  // 폰에서 앱을 바꿨다 돌아오거나 망이 돌아오면 — 그사이 끊긴 스트림 대신 방을 다시 읽고, 돌고 있으면 붙는다
  useEffect(() => {
    if (!roomId) return
    const wake = () => {
      if (document.visibilityState !== "visible" || streams.current > 0 || following.current || stoppingRef.current) return
      void refresh(roomId).then((s) => {
        if (s?.activeRun?.status === "RUNNING") void follow(roomId, s.activeRun.id)
      })
    }
    document.addEventListener("visibilitychange", wake)
    window.addEventListener("online", wake)
    return () => {
      document.removeEventListener("visibilitychange", wake)
      window.removeEventListener("online", wake)
    }
  }, [roomId, refresh, follow])

  // 답을 못 받은 내 글 — 마지막이 내 질문이고, 읽는 스트림도 · 서버에 도는 실행도 · 기다리는 카드도 없을 때(새로고침해도 남는다)
  // 공유 세션에서 남의 질문은 그 사람 몫이다 — 「다시 묻기」 는 내 글에만
  const lastAsked = unansweredQuestion({ messages, cards, busy, running: running !== null, stopped })
  const unanswered = lastAsked && !isPeer(lastAsked, userId) ? lastAsked : null
  const waitingCard = cards.some((c) => c.status === "PENDING")

  /** 스트림이 끝난 뒤 — 방을 다시 읽고, 서버가 아직 돌고 있으면(스트림만 먼저 끝났으면) 다시 붙는다 */
  async function settle(id: string) {
    const state = await refresh(id)
    if (state?.activeRun?.status === "RUNNING") void follow(id, state.activeRun.id)
    return state
  }

  /** 새 대화의 방이 생겼다 — 화면을 다시 그리지 않고 주소만(스트림이 끊기지 않게). 패널 안이면 주소는 그대로 둔다 */
  function openRoom(created: string) {
    roomRef.current = created
    setRoomId(created)
    if (embedded) embedded.onRoomCreated?.(created)
    else window.history.replaceState(null, "", apiUrl(`/chat/${created}`))
    reloadList()
  }

  // 메일 「연결하기」 카드로 연결을 마치고 돌아왔다(?mailResume=<카드 id>) — 하던 요청을 이어 가게 한 번 말을 건다(lib/mail/connect-return.ts)
  const resumed = useRef(false)
  useEffect(() => {
    if (resumed.current || busy) return
    const url = new URL(window.location.href)
    const id = url.searchParams.get(MAIL_RESUME_PARAM)
    if (!id) return
    resumed.current = true
    url.searchParams.delete(MAIL_RESUME_PARAM)
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`)
    if (cards.some((c) => c.id === id && c.preview.mailConnect)) void ask({ content: MAIL_RESUME_TEXT }, MAIL_RESUME_TEXT)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 돌아온 첫 화면에서 한 번만
  }, [busy, cards])

  async function ask(body: { content: string; fileIds?: string[]; clientId?: string } | { retryOf: string }, shown: string, files?: FileInfo[]) {
    // 보내는 중에는 다시 보내지 않는다 — 버튼 · Enter · 예시 칸이 모두 여기로 온다
    if (busy || sendingRef.current) return
    sendingRef.current = true
    noteUiSend()
    stickRef.current = true // 내가 보낸 글은 바로 보인다
    setAway(false)
    let questionId: string | null = "retryOf" in body ? body.retryOf : null
    setPending({ content: shown, questionId, files })
    setError(null)
    setFailed(null)
    let id = roomId
    try {
      const ctrl = new AbortController()
      streamAbort.current = ctrl
      const init = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctrl.signal }
      const res = id ? await fetch(apiUrl(`/api/agent/rooms/${id}`), init) : await fetch(apiUrl("/api/agent/rooms"), init)
      if (res.status === 202) {
        // 다른 곳에서 답을 받는 중이라 서버가 큐에 넣었다 — 차례가 오면 간다
        const q = (await res.json()) as QueueState & { roomId: string }
        applyQueue(q.queue)
        if (files?.length) attach.clear()
        if (!id) openRoom(q.roomId)
        id = q.roomId
        releaseStop()
        setPending(null)
        sendingRef.current = false
        nudgeRoomList()
        await settle(id)
        return
      }
      await consume(res, (h) => {
        const created = h.get("x-room-id")
        const qid = h.get("x-question-id")
        if (qid) {
          questionId = qid
          // 서버가 내 글을 받았다 — 답을 기다리지 않고 목록의 미리보기 · 순서를 맞춘다. 끝나면 답까지 한 번 더 읽는다
          nudgeRoomList()
          setPending({ content: shown, questionId: qid, files })
          // 서버가 질문을 받았다 — 첨부는 그 질문에 붙었다. 거절(429 · 409)이면 칩을 그대로 둔다
          if (files?.length) attach.clear()
        }
        if (created && !id) {
          id = created
          openRoom(created)
        }
      })
      reloadList()
    } catch (err) {
      // 중지를 눌러 끊었다 — 뒷정리(다시 읽기 · 보내는 중 글 걷기)는 중지(stopRun)가 한다
      if (stopCalled.current) return
      const message = err instanceof Error ? err.message : "보내지 못했습니다"
      const status = (err as { status?: number }).status
      const state = id ? await refresh(id) : null
      setLive(null)
      setPending(null)
      sendingRef.current = false
      // 서버가 거절한 것(status)이 아니면 스트림만 끊겼을 수 있다 — 답이 남았거나 아직 돌고 있으면 오류가 아니다
      if (!status && state && (answeredAfter(state.messages, questionId) || state.activeRun?.status === "RUNNING")) {
        if (state.activeRun?.status === "RUNNING") void follow(id!, state.activeRun.id)
        return
      }
      setError(message)
      if (status === 429) {
        setQuotaNotice(message)
        setQuotaBudget((err as { budget?: BudgetBlock }).budget ?? null)
      }
      // 질문 글이 남지 못했으면 — 한도(429)는 다시 보내도 같으니 입력창에 되돌리고, 그 밖(연결 · 서버 오류)은 말풍선을 남겨 다시 보내게 한다
      const saved = questionId ? state?.messages.some((m) => m.id === questionId) : false
      // 연결이 끊긴 것(fetch 의 TypeError 「Failed to fetch」)은 브라우저 문구 대신 전사방과 같은 말로
      if ("content" in body && !saved && status !== 429) setFailed({ body, shown, files, reason: status ? message : "연결이 끊겨 보내지 못했습니다" })
      else {
        if (status !== 429) toast.error(message)
        if ("content" in body && !saved) setDraft(body.content)
      }
      return
    }
    if (id) await settle(id)
    setLive(null)
    setPending(null)
    sendingRef.current = false
    if (!following.current) releaseStop()
    textareaRef.current?.focus()
  }

  function send(raw: string) {
    const files = attach.ready
    if (attach.uploading) {
      toast.error("파일을 올리는 중이에요. 다 올라간 뒤 보내 주세요")
      return
    }
    if (attach.failed) {
      toast.error("올리지 못한 파일이 있어요. 빼거나 다시 골라 주세요")
      return
    }
    // 파일만 보내면 사람 방과 같은 자리 글(「[파일 N개 첨부]」) — 옴니스는 첨부를 보고 답한다
    const content = raw.trim() || (files.length ? `[파일 ${files.length}개 첨부]` : "")
    if (content.length < 2) {
      toast.error("2자 이상 입력해 주세요")
      return
    }
    if (busy || sendingRef.current) {
      // 답하는 중 — 큐로. 새 대화의 첫 글이 아직 방을 받지 못했으면 글을 입력칸에 둔다
      if (roomRef.current) enqueue(roomRef.current, content)
      return
    }
    setDraft("")
    const clientId = crypto.randomUUID()
    void ask(files.length ? { content, fileIds: files.map((f) => f.id), clientId } : { content, clientId }, content, files.length ? files : undefined)
  }

  function enqueue(id: string, content: string) {
    setDraft("")
    noteUiSend()
    const taken = attach.take()
    const files = taken.map((t) => ({ id: t.file!.id, name: t.file!.name }))
    const clientId = crypto.randomUUID()
    addToQueue(id, { id: clientId, clientId, content, files, author: { id: userId ?? "", name: "" }, heldReason: null })
      .then(wakeQueue)
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : "보내지 못했습니다")
        attach.restore(taken)
        setDraft((d) => (d ? `${content}\n${d}` : content))
      })
  }

  /** 큐 응답에 내가 읽고 있지 않은 실행이 있으면 방을 다시 읽고 붙는다 */
  function wakeQueue(state: QueueState) {
    const id = roomRef.current
    if (!id || streams.current > 0 || following.current || sendingRef.current || stoppingRef.current) return
    if (state.activeRun?.status === "RUNNING") void settle(id)
  }

  // 답하는 중이거나 보낼 글이 있으면 큐를 몇 초마다 읽는다 — 다른 기기에서 넣은 글 · 서버가 보낸 글이 보이게
  const watching = !!roomId && (busy || busyName !== null || queue.some((i) => !i.heldReason))
  const wakeRef = useRef(wakeQueue)
  useLayoutEffect(() => {
    wakeRef.current = wakeQueue
  })
  useEffect(() => {
    if (!watching || !roomId) return
    const t = window.setInterval(async () => {
      if (document.visibilityState !== "visible") return
      const before = queueRef.current.filter((i) => !i.saving).map((i) => i.clientId)
      const res = await fetch(apiUrl(`/api/agent/rooms/${roomId}/queue`), { cache: "no-store" }).catch(() => null)
      if (!res?.ok) return
      const state = (await res.json()) as QueueState
      applyQueue(state.queue)
      const left = new Set(state.queue.map((i) => i.clientId))
      const gone = before.some((id) => !left.has(id))
      // 글이 큐에서 빠졌다 — 서버가 보냈다. 스트림을 읽는 중이면 끝날 때 다시 읽는다
      if (gone && streams.current === 0 && !following.current && !stoppingRef.current && !sendingRef.current) await refresh(roomId)
      wakeRef.current(state)
    }, 3000)
    return () => window.clearInterval(t)
  }, [watching, roomId, applyQueue, refresh, queueRef])

  async function sendHeld() {
    if (!roomId || sendingHeld) return
    setSendingHeld(true)
    try {
      const res = await fetch(apiUrl(`/api/agent/rooms/${roomId}/queue/send`), { method: "POST" })
      const data = (await res.json().catch(() => null)) as (QueueState & { error?: string; budget?: BudgetBlock }) | null
      if (!res.ok || !data?.queue) {
        const message = data?.error ?? `보내지 못했습니다 (${res.status})`
        if (res.status === 429) {
          setQuotaNotice(message)
          setQuotaBudget(data?.budget ?? null)
        } else toast.error(message)
        return
      }
      setQuotaNotice(null)
      setQuotaBudget(null)
      stickRef.current = true
      applyQueue(data.queue)
      wakeQueue(data)
    } catch {
      toast.error("보내지 못했습니다")
    } finally {
      setSendingHeld(false)
    }
  }

  // 방이 오기 전 loading 화면에서 쓴 글 · 눌러 둔 보내기를 이어받는다(lib/chat-entry.ts).
  // 오른쪽 패널(embedded)은 메신저 밖이라 받지 않는다. 답하는 중이면 큐로, 2자가 안 되면 보내지 않고 입력칸에 남긴다
  useComposerHandoff(embedded || !roomId ? undefined : `room:${roomId}`, textareaRef, (h) => {
    const { send: queued, text } = resolveHandoff(h, Date.now())
    const sendNow = queued !== null && queued.trim().length >= 2
    if (sendNow) send(queued)
    setDraft(queued !== null && !sendNow ? (text ? `${queued}\n${text}` : queued) : text)
  })
  // 쓰던 글 임시저장(lib/chat-draft.ts) — 오른쪽 패널 · 아직 없는 방은 두지 않는다
  useChatDraft(embedded || !roomId ? undefined : `room:${roomId}`, draft, setDraft)

  // 업무에서 넘어온 첫 글 — 화면이 뜬 뒤 한 번. 보냈다고 먼저 적고(claimTaskStart) 보낸다
  const sendRef = useRef(send)
  useLayoutEffect(() => {
    sendRef.current = send
  })
  const autoStarted = useRef<string | null>(null)
  useEffect(() => {
    if (!autoStartKey || initialRoomId !== null || autoStarted.current === autoStartKey) return
    autoStarted.current = autoStartKey
    const text = claimTaskStart(autoStartKey)
    if (text) sendRef.current(text)
    onAutoStarted?.(autoStartKey)
  }, [autoStartKey, initialRoomId, onAutoStarted])

  async function decide(card: AgentCardData, decision: "approve" | "reject") {
    // [확인] 을 같은 순간 두 번 눌러도 한 번만(서버도 조건부 갱신으로 하나만 받는다)
    if (busy || !roomId || sendingRef.current) return
    sendingRef.current = true
    stickRef.current = true
    setAway(false)
    setDeciding({ id: card.id, decision })
    setError(null)
    const ctrl = new AbortController()
    streamAbort.current = ctrl
    try {
      const res = await fetch(apiUrl(`/api/agent/steps/${card.id}`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision, planHash: card.planHash, ...(decision === "approve" && card.toolName === "request_feature" ? { env: collectClientEnv() } : {}) }),
        signal: ctrl.signal,
      })
      if (res.headers.get("content-type")?.includes("text/event-stream")) {
        setCards((prev) => prev.map((c) => (c.id === card.id ? { ...c, status: decision === "approve" ? "APPROVED" : "REJECTED" } : c)))
        setDeciding(null)
        await consume(res)
      } else {
        // 이어 가지 않았다(다른 카드가 남았다) — 멈출 실행이 없다
        releaseStop()
        const data = (await res.json().catch(() => null)) as { card?: AgentCardData; error?: string } | null
        if (!res.ok || !data?.card) throw Object.assign(new Error(data?.error ?? `처리하지 못했습니다 (${res.status})`), { status: res.status })
        setCards((prev) => prev.map((c) => (c.id === card.id ? data.card! : c)))
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "처리하지 못했습니다"
      // 스트림만 끊긴 것이면 아래 settle 이 다시 붙는다. 중지로 끊은 것이면 중지가 뒷정리한다
      if ((err as { status?: number }).status && !stopCalled.current) {
        setError(message)
        toast.error(message)
      }
    }
    setDeciding(null)
    if (stopCalled.current) return
    setLive(null)
    sendingRef.current = false
    await settle(roomId)
    if (!following.current) releaseStop()
    reloadList()
  }

  /**
   * 실행을 멈춘다 — 읽던 스트림을 끊고(흐르던 글은 그대로 둔다) 중지 API 를 부른 뒤 방을 다시 읽는다.
   * 서버는 그 Workflow 가 끝나기를 기다렸다 돌려주므로 다시 읽은 방에 그때까지의 답(「중지됨」)이 있다.
   * 이미 끝났으면(409) 다시 읽기만 한다 — 끝난 답이 그대로 보인다
   */
  const stopRun = useCallback(
    async (runId: string) => {
      stopCalled.current = true
      streamAbort.current?.abort()
      const res = await fetch(apiUrl(`/api/agent/runs/${runId}/stop`), { method: "POST" }).catch(() => null)
      if (!res || (!res.ok && res.status !== 409)) toast.error("답을 멈추지 못했습니다")
      const id = roomRef.current
      const state = id ? await refresh(id) : null
      stoppingRef.current = false
      stopCalled.current = false
      setStopping(false)
      setLive(null)
      setPending(null)
      sendingRef.current = false
      streamRun.current = null
      reloadList()
      // 멈추지 못해 아직 돌고 있으면 다시 붙는다
      if (id && state?.activeRun?.status === "RUNNING") void follow(id, state.activeRun.id)
    },
    [refresh, follow, reloadList],
  )
  useEffect(() => {
    stopRunRef.current = stopRun
  }, [stopRun])

  /** 「답변 중지」 단추. 실행 id 를 아직 모르면(질문 · 확인을 보내는 중) 응답 머리가 오는 즉시 consume 이 멈춘다 */
  function stop() {
    if (stoppingRef.current) return
    stoppingRef.current = true
    setStopping(true)
    const runId = streamRun.current ?? running
    if (runId) void stopRun(runId)
  }

  // 글과 카드를 시간 순으로 한 줄에
  const rows = layoutMessages(messages.map((m) => ({ ...m, author: m.fromOmnis ? { id: "omnis", name: "" } : (m.author ?? { id: "me", name: "" }) })))
  const timeline: ({ kind: "row"; row: (typeof rows)[number]; at: string } | { kind: "card"; card: AgentCardData; at: string })[] = []
  {
    let ci = 0
    // 앞 글을 다 받지 않았으면 받은 글보다 앞의 카드는 아직 그리지 않는다(맨 위에 몰려 보인다)
    const from = hasMore ? messages[0]?.createdAt : undefined
    const sortedCards = [...cards].filter((c) => !from || c.createdAt >= from).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    for (const row of rows) {
      const at = row.type === "day" ? null : row.message.createdAt
      while (at && ci < sortedCards.length && sortedCards[ci].createdAt < at) {
        timeline.push({ kind: "card", card: sortedCards[ci], at: sortedCards[ci].createdAt })
        ci++
      }
      timeline.push({ kind: "row", row, at: at ?? "" })
    }
    for (; ci < sortedCards.length; ci++) timeline.push({ kind: "card", card: sortedCards[ci], at: sortedCards[ci].createdAt })
  }
  const promptsByMessage = new Map<string, PromptView[]>()
  for (const p of prompts) if (p.messageId) promptsByMessage.set(p.messageId, [...(promptsByMessage.get(p.messageId) ?? []), p])
  const isNew = roomId === null && messages.length === 0
  const shownTitle = isNew ? "새 대화" : (roomName ?? (messages[0] ? messages[0].content.replace(/\s+/g, " ").slice(0, 30) : "옴니스"))
  let trailFor: string | null = null
  /** 지금 줄 위의 마지막 내 질문 — 「응답 다시 생성」 은 그 질문을 다시 묻는다 */
  let lastQuestion: { content: string } | null = null
  const text = live ? liveText(live) : ""
  // 멈춘 답 — 그때까지의 답 글에는 「중지됨」, 글 없이 멈춘 질문에는 그 질문의 차례 끝에 「답을 멈췄어요」
  const stoppedAnswers = new Set(Object.values(stopped).filter((v): v is string => v !== null))
  let stoppedBare: string | null = null
  const bareStop = () => {
    if (!stoppedBare) return null
    const key = `stopped-${stoppedBare}`
    stoppedBare = null
    return <StoppedNote key={key} />
  }

  // ─── / 명령(lib/omnis-commands.ts) — 옴니스에 이미 있는 기능만 잇는다 ───
  const available = new Set<OmnisCommandKey>(OMNIS_COMMANDS.map((c) => c.key).filter((k) => (k === "delete" ? !!roomId && !inbox : true)))
  const commands = matchCommands(draft, available)
  const commandIndex = commands?.length ? Math.min(commandActive, commands.length - 1) : 0
  function runCommand(c: OmnisCommand) {
    setDraft("")
    setCommandActive(0)
    switch (c.key) {
      case "model":
        setSheet({ open: true, focus: "model" })
        break
      case "mode":
        setSheet({ open: true, focus: "mode" })
        break
      case "usage":
        setSheet({ open: true, focus: "usage" })
        break
      case "feedback":
        setFeedback({ open: true, kind: "idea" })
        break
      case "bug":
        setFeedback({ open: true, kind: "bug" })
        break
      case "new":
        router.push("/chat/new")
        break
      case "delete":
        setConfirmDelete(true)
        break
    }
  }
  /** 목록이 열려 있으면 위 · 아래 · Enter · Tab · Esc 를 먼저 받는다 */
  function commandKeys(e: React.KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!commands?.length) return false
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault()
      setCommandActive(moveActive(commandIndex, e.key === "ArrowDown" ? 1 : -1, commands.length))
      return true
    }
    if ((e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) || e.key === "Tab") {
      e.preventDefault()
      runCommand(commands[commandIndex])
      return true
    }
    if (e.key === "Escape") {
      e.preventDefault()
      setDraft("")
      return true
    }
    return false
  }
  /** 대화 삭제 — 대화 목록의 삭제와 같다(내 목록에서 숨긴다, room-list.tsx removeRoom) */
  async function deleteRoom() {
    if (!roomId || deleting) return
    setDeleting(true)
    try {
      await chatPrefs.hide(`room:${roomId}`)
      setConfirmDelete(false)
      reloadList()
      router.push("/chat")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "처리하지 못했습니다")
    } finally {
      setDeleting(false)
    }
  }

  return (
    // 온보딩 시연이 이 칸 위에 대본을 그린다(패널 안의 방은 비추지 않는다)
    <div
      ref={chromeRoot}
      className="relative flex min-h-0 flex-1 flex-col"
      data-onboarding={embedded ? undefined : "omnis-room"}
      // 폰 메신저: 머리 · 입력창 뒤로 글이 지나가는 유리(app/globals.css room-edge-top · room-edge-bottom · data-chat-room-chrome)
      data-chat-room-chrome={embedded ? undefined : ""}
    >
      {!embedded && (
        <RoomHeader
          capsule
          // 남과 함께 보는 대화는 폰 캡슐 머리에서도 그 사실(「공유됨 · ○○님의 대화」 · 「N명과 공유 중」)을 남긴다
          phoneSubtitle={!!origin || (!shareInfo.isOwner && !!shareInfo.owner) || shareInfo.memberCount > 1}
          title={shownTitle}
          // 부제는 이 대화만의 사실(공유)일 때만 — 「옴니스와 1:1」 같은 늘 같은 설명은 두지 않는다
          subtitle={
            isNew
              ? undefined
              : origin
                ? `공유됨 · ${origin.title}`
                : !shareInfo.isOwner && shareInfo.owner
                  ? `공유됨 · ${shareInfo.owner.name}님의 대화`
                  : shareInfo.memberCount > 1
                    ? `${shareInfo.memberCount - 1}명과 공유 중`
                    : undefined
          }
          actions={
            roomId ? (
              <>
                {shareInfo.isOwner && !inbox && (
                  // 머리줄의 다른 단추(알림 끄기)와 같은 크기 · 같은 누르는 자리(폰 44px)
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="touch-target"
                    data-session-share-open
                    aria-label="이 대화 공유"
                    title="공유"
                    onClick={() => setShareOpen(true)}
                  >
                    <HugeiconsIcon icon={UserAdd01Icon} size={15} aria-hidden />
                  </Button>
                )}
                <RoomMuteButton key={roomId} roomKey={`room:${roomId}`} initialMuted={muted} />
              </>
            ) : undefined
          }
        />
      )}

      {roomId && shareInfo.isOwner && !inbox && (
        <SessionShareDialog
          roomId={roomId}
          open={shareOpen}
          onOpenChange={setShareOpen}
          onChanged={({ handedOver }) => {
            // 인계했으면 이제 공유받은 사람이다 — 단추가 사라지고 머리줄이 「○○님의 대화」 가 된다
            void refresh(roomId)
            reloadList()
            if (handedOver) setShareInfo((s) => ({ ...s, isOwner: false }))
          }}
        />
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={listRef}
        data-keep-bottom
        // overflow-anchor: none — 앞 글을 붙일 때 보던 자리는 위 useLayoutEffect 가 지킨다. 브라우저의 자동 보정과 겹치면 두 번 밀린다
        className={cn(
          "min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]",
          !embedded && "max-md:in-data-[messenger]:scroll-pt-[56px] max-md:in-data-[messenger]:scroll-pb-[var(--room-bottom-h,0px)]",
        )}
        onScroll={(e) => {
          const el = e.currentTarget
          const atBottom = isStuckToBottom(el)
          if (atBottom) followingRef.current = false
          const stuck = atBottom || followingRef.current
          stickRef.current = stuck
          if (!stuck && !away) setAwayFrom({ lastId: lastId ?? null, live: !!live })
          setAway(!stuck)
          if (el.scrollTop < 120) void loadOlder()
        }}
        // 손으로 굴리면 따라 내려가던 스크롤은 거기서 끝난다
        onWheel={() => (followingRef.current = false)}
        onTouchMove={() => (followingRef.current = false)}
      >
        <div
          className={cn(
            "mx-auto flex w-full max-w-[760px] flex-col py-4 in-data-[messenger]:px-4 in-data-[messenger]:py-5",
            embedded ? "px-3" : "px-3 sm:px-6 max-md:in-data-[messenger]:pt-[calc(56px+8px)] max-md:in-data-[messenger]:pb-[calc(var(--room-bottom-h,0px)+12px)]",
          )}
        >
          {isNew && !pending && <OmnisWelcome embedded={!!embedded} personal onPick={send} />}

          {hasMore && (
            <div className="flex justify-center pb-2">
              <Button variant="ghost" size="sm" className="touch-target text-[12px] text-muted-foreground in-data-[messenger]:h-11 in-data-[messenger]:px-4 in-data-[messenger]:text-[14.5px]" onClick={() => void loadOlder()} disabled={loadingOlder}>
                {loadingOlder ? <Spinner className="size-3.5" /> : null}
                앞의 대화 더 보기
              </Button>
            </div>
          )}
          <div role="log" aria-label="옴니스와의 대화" className="flex flex-col">
            {timeline.map((item) => {
              // 도구 기록은 그 질문에 붙은 첫 옴니스 글 위에 — 흐름 순서(도구를 본 뒤 답했다)
              let before: React.ReactNode = null
              if (item.kind === "row" && item.row.type !== "day") {
                const m = item.row.message
                if (!m.fromOmnis) {
                  lastQuestion = { content: m.content }
                  before = bareStop()
                  trailFor = m.id
                  if (stopped[m.id] === null) stoppedBare = m.id
                }
              }
              if (item.kind === "card") {
                const c = item.card
                return (
                  <AgentCard
                    key={`card-${c.id}`}
                    card={c}
                    deciding={deciding?.id === c.id ? deciding.decision : null}
                    disabled={busy}
                    onDecide={(d) => void decide(c, d)}
                  />
                )
              }
              const row = item.row
              if (row.type === "day") return <DayDivider key={row.key} label={row.label} />
              const m = row.message
              const fresh = new Date(m.createdAt).getTime() > mountedAt && !quiet.has(m.id)
              let trail: ToolUse[] = []
              if (m.fromOmnis && trailFor) {
                trail = tools[trailFor] ?? []
                trailFor = null
              }
              const attached = m.fromOmnis ? promptsByMessage.get(m.id) : undefined
              return m.fromOmnis ? (
                <Fragment key={row.key}>
                <OmnisMessage
                  message={m}
                  fresh={fresh}
                  tools={trail}
                  stopped={stoppedAnswers.has(m.id)}
                  actions={{
                    roomId,
                    roomName: shownTitle,
                    anchor: !embedded,
                    // 답 공유 창의 「이 대화를 공유하기」 — 주인에게만
                    onShareSession: roomId && shareInfo.isOwner && !inbox ? () => setShareOpen(true) : undefined,
                    // 같은 질문을 대화 끝에 다시 묻는다 — 앞 답은 그대로 남는다. 답을 받는 중에는 묻지 않는다
                    onRegenerate: (() => {
                      const q = lastQuestion
                      return q && !busy ? () => void ask({ content: q.content }, q.content) : undefined
                    })(),
                  }}
                />
                {attached && <PromptStack prompts={attached} onChange={changePrompt} />}
                </Fragment>
              ) : isPeer(m, userId) ? (
                <Fragment key={row.key}>
                  {before}
                  <PeerMessage name={m.author!.name} content={m.content} iso={m.createdAt} fresh={fresh} files={m.files} />
                </Fragment>
              ) : (
                <Fragment key={row.key}>
                  {before}
                  <MyMessage content={m.content} iso={m.createdAt} fresh={fresh} files={m.files} />
                </Fragment>
              )
            })}
            {bareStop()}
            {/* 서버가 질문을 받으면(첫 응답 머리 · x-question-id) 「보내는 중」 을 걷는다 — 답을 다 받을 때까지 기다리지 않는다 */}
            {failed && !pending && (
              <MyMessage
                content={failed.shown}
                files={failed.files}
                failed={{
                  reason: failed.reason,
                  onRetry: busy ? undefined : () => void ask(failed.body, failed.shown, failed.files),
                  onDiscard: () => {
                    setFailed(null)
                    setError(null)
                  },
                }}
              />
            )}
            {pending && showPendingBubble(messages, pending) && <MyMessage content={pending.content} sending={!pending.questionId} rise files={pending.files} />}
            {(live || pending || running) && <LiveOmnis text={text} tools={live?.tools ?? []} resuming={!live && !pending} stopping={stopping} />}
            {busyName && !live && !pending && !running && (
              <p data-session-busy role="status" className="mt-3 text-center text-[12px] text-muted-foreground in-data-[messenger]:text-[14.5px]">
                옴니스가 {busyName}님의 글에 답하는 중이에요 · 끝나면 여기에 남아요
              </p>
            )}
            {unanswered && roomId && (
              <div className="mt-2 flex flex-wrap items-center justify-end gap-2 text-[12px] text-muted-foreground in-data-[messenger]:mt-3 in-data-[messenger]:text-[14.5px]" role="status">
                <span>{error ?? "이 질문에 아직 답을 받지 못했어요"}</span>
                <Button size="sm" variant="outline" className="touch-target gap-1 in-data-[messenger]:h-11 in-data-[messenger]:px-4 in-data-[messenger]:text-[14.5px]" onClick={() => void ask({ retryOf: unanswered.id }, unanswered.content)}>
                  <HugeiconsIcon icon={Refresh01Icon} size={14} aria-hidden className="in-data-[messenger]:h-[18px]! in-data-[messenger]:w-[18px]!" />
                  다시 묻기
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>
      <ScrollToBottom show={away} count={unseen} onClick={followBottom} />
      </div>

      {/* 폰 메신저는 입력창 칸이 글 위에 뜬다(전사 · 사람 방과 같은 유리). 높이는 첨부 · 여러 줄에 따라 변해 재서 글 끝 여백에 넘긴다 */}
      <div
        ref={composerBox}
        data-room-composer-chrome
        className={cn(
          "shrink-0",
          !embedded &&
            "max-md:in-data-[messenger]:room-edge-bottom max-md:in-data-[messenger]:absolute max-md:in-data-[messenger]:inset-x-0 max-md:in-data-[messenger]:bottom-0 max-md:in-data-[messenger]:z-[2] max-md:in-data-[messenger]:pb-[var(--nav-offset-bottom)] max-md:in-data-[messenger]:[&_[data-composer]]:bg-transparent max-md:in-data-[messenger]:[&_[data-composer]]:border-t-0",
        )}
      >
        {quotaNotice && (
          <p role="status" data-agent-quota className="mx-auto w-full max-w-3xl shrink-0 px-4 pb-1 text-center text-[12.5px] text-amber-700 dark:text-amber-300 in-data-[messenger]:text-[14.5px]">
            {quotaNotice}
            {quotaBudget?.canRaise && (
              <RaiseBudgetButton
                budget={quotaBudget}
                onRaised={() => { setQuotaNotice(null); setQuotaBudget(null) }}
              />
            )}
          </p>
        )}
        <QueuePanel
          items={queue}
          userId={userId}
          sending={sendingHeld}
          onEdit={async (item, content) => {
            const error = await editQueue(item.id, content)
            if (!error) return true
            // 고치는 사이 이미 나갔으면 고친 글을 입력칸에 남긴다
            toast.error(error)
            setDraft((d) => (d ? `${content}\n${d}` : content))
            if (roomId) void refresh(roomId)
            return true
          }}
          onRemove={(item) => void removeFromQueue(item.id)}
          onSendHeld={() => void sendHeld()}
        />
        <Composer
          textareaRef={textareaRef}
          value={draft}
          onChange={setDraft}
          onSend={() => send(draft)}
          busy={busy}
          queueable={!!roomId}
          onStop={stop}
          stopping={stopping}
          autoFocus={isNew}
          waitingCard={waitingCard}
          attach={IS_DEMO && !E2E_ATTACH ? undefined : { items: attach.items, onFiles: attach.addFiles, onNas: attach.addNas, onRemove: attach.remove }}
          beforeSend={<AgentContextButton status={agentStatus} onOpen={() => setSheet({ open: true })} />}
          // 늘 그린다 — 목록이 비면 팝업이 스프링으로 닫히는 움직임을 보여야 해서(목록 안의 AnimatePresence)
          overlay={<OmnisCommandList items={commands ?? []} active={commandIndex} onPick={runCommand} onHover={setCommandActive} />}
          onKeyIntercept={commandKeys}
        />

      </div>
      {/* PC 만 — 폰은 입력창 안 원과 시트로 본다. 입력창 칸(data-room-composer-chrome) 밖에 둔다: 그 칸은 입력창만이어야
          임시 비밀번호 안내 같은 떠 있는 것이 입력창 바로 위에 선다(password-reset-notice.tsx) */}
      <AgentStatusLine status={agentStatus} />
      <AgentStatusSheet open={sheet.open} focus={sheet.focus} onOpenChange={(open) => setSheet((v) => ({ ...v, open }))} status={agentStatus} onStatus={setAgentStatus} />
      <FeedbackDialog open={feedback.open} onOpenChange={(open) => setFeedback((v) => ({ ...v, open }))} initialKind={feedback.kind} />
      <AlertDialog open={confirmDelete} onOpenChange={(v) => !deleting && setConfirmDelete(v)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>이 대화를 삭제할까요?</AlertDialogTitle>
            <AlertDialogDescription>내 목록에서 사라지고 다시 열 수 없어요. 옴니스가 이 대화에서 한 일(업무 변경 등)은 그대로 남습니다.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>취소</AlertDialogCancel>
            <AlertDialogAction data-omnis-delete-confirm disabled={deleting} onClick={(e) => { e.preventDefault(); void deleteRoom() }} className="bg-destructive text-white hover:bg-destructive/90">
              {deleting ? <Spinner className="size-3.5" /> : null}
              삭제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

/**
 * 새 대화의 첫 화면 — 옴니스 소개와 예시 질문. 랜딩의 업무 시연(components/landing/motion/workflow-film.tsx)도
 * 실제 화면과 같은 모양을 쓰려고 부른다
 */
export function OmnisWelcome({ embedded = false, personal = false, onPick }: {
  embedded?: boolean
  /** 그 사람의 「지금 할 일」 카드를 보인다(첫 화면). 없으면 예시 질문 — 랜딩 시연은 예시 그대로 */
  personal?: boolean
  onPick: (example: string) => void
}) {
  const examples = (
    <div className={cn("grid w-full max-w-[520px] gap-2 in-data-[messenger]:gap-3", !embedded && "sm:grid-cols-2")}>
      {EXAMPLES.map((ex) => (
        <button
          key={ex}
          type="button"
          onClick={() => onPick(ex)}
          className="touch-target rounded-lg border bg-card px-3 py-2.5 text-left text-[12.5px] in-data-[messenger]:rounded-2xl in-data-[messenger]:px-[18px] in-data-[messenger]:py-[14px] in-data-[messenger]:text-[16px] in-data-[messenger]:leading-[1.5] transition-colors hover:border-border-strong hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {ex}
        </button>
      ))}
    </div>
  )
  return (
    <div className={cn("flex flex-col items-center gap-4 text-center", embedded ? "py-4" : "py-8 sm:py-14")}>
      <span className="ai-rainbow-border flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary in-data-[messenger]:size-[68px] in-data-[messenger]:rounded-3xl in-data-[messenger]:[&_svg]:size-[34px]">
        <HugeiconsIcon icon={BubbleChatSparkIcon} size={24} aria-hidden />
      </span>
      <div>
        <h2 className="text-[18px] font-bold tracking-[-0.02em] in-data-[messenger]:text-[26px]">옴니스에게 물어보세요</h2>
        {/* 첫 화면은 설명 문단 없이 카드만 — 랜딩 시연에는 남긴다 */}
        {!personal && (
          <p className="mt-1 break-keep text-[12.5px] text-muted-foreground in-data-[messenger]:mt-2 in-data-[messenger]:text-[16px] in-data-[messenger]:leading-[1.6]">
            업무 · 지식 카드 · 주간보고 · 채팅 · 지식재산권 · 회사 기록을 찾아 답합니다. 업무를 만들거나 고치는 일은 확인 카드를 띄우고, 확인하면 실행합니다.
          </p>
        )}
      </div>
      {personal ? <HomeSuggestionCards embedded={embedded} onAsk={onPick} fallback={examples} /> : examples}
    </div>
  )
}

/**
 * 스트림으로 받는 중인 답 — 도는 도구 한 줄 + 지금까지 쓴 글. 글이 오기 전에는 스켈레톤.
 * 아래 MyMessage · OmnisMessage · Composer 와 함께 온보딩 시연(components/onboarding/tour-demo.tsx)도 그린다 —
 * 시연이 실제 화면과 어긋나지 않게 같은 컴포넌트를 쓴다
 */
export function LiveOmnis({ text, tools, resuming = false, stopping = false }: { text: string; tools: LiveTool[]; resuming?: boolean; stopping?: boolean }) {
  const running = tools.filter((t) => t.state === "running").at(-1)
  const status = stopping
    ? "멈추는 중…"
    : resuming
    ? "옴니스가 답하는 중… 이어 받는 중"
    : running
    ? `${TOOL_LABEL[running.name] ?? running.name} 보는 중…`
    : tools.some((t) => t.state === "approval")
      ? "확인 카드를 만드는 중…"
      : text
        ? "쓰는 중…"
        : "옴니스가 생각하는 중…"
  return (
    <div className="mt-4 flex gap-2.5 in-data-[messenger]:mt-6 in-data-[messenger]:gap-3" role="status" aria-live="polite" data-agent-live>
      <OmnisAvatar />
      <div className="min-w-0 flex-1">
        <div className="mb-1.5 flex items-center gap-1.5 text-[12px] text-muted-foreground in-data-[messenger]:mb-2 in-data-[messenger]:gap-2 in-data-[messenger]:text-[14.5px]">
          <Spinner />
          {status}
        </div>
        <ToolTrail items={tools} live />
        <div className="min-w-0 py-1">
          {text ? (
            // 생각 중 스켈레톤 자리를 첫 글자가 그대로 이어받는다 — 120ms 흐리게 바뀌고, 그 뒤로는 새 단어만 흐리게 붙는다
            <div className="animate-in fade-in-0 duration-[120ms] ease-chat motion-reduce:animate-none">
              <OmnisAnswerBody answer={text} sources={[]} streaming />
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-3 w-[85%] in-data-[messenger]:h-4" />
              <Skeleton className="h-3 w-full in-data-[messenger]:h-4" />
              <Skeleton className="h-3 w-[60%] in-data-[messenger]:h-4" />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/** 공유 세션의 남의 글 — 내 글(오른쪽)과 갈라 왼쪽에 이름과 함께 */
function isPeer(m: OmnisRoomMessage, viewerId: string | null | undefined): boolean {
  // 「me」 는 작성자를 모르는 옛 글 · 저장본의 자리값이다 — 내 글로 본다
  return !m.fromOmnis && !!m.author && m.author.id !== "me" && !!viewerId && m.author.id !== viewerId
}

export function PeerMessage({ name, content, iso, fresh = false, files }: { name: string; content: string; iso: string; fresh?: boolean; files?: FileInfo[] }) {
  return (
    <div data-peer-message className={cn("mt-3 flex flex-col items-start gap-0.5 in-data-[messenger]:mt-5 in-data-[messenger]:gap-1", fresh && MESSAGE_ENTER)}>
      <span className="px-1 text-[11.5px] text-muted-foreground in-data-[messenger]:text-[13.5px]">{name}</span>
      {/* 첨부만 보낸 글의 자리글(「[파일 N개 첨부]」)은 말풍선을 그리지 않는다 — 카드만 */}
      {(files?.length ? visibleBody(content) : content) && <div className="max-w-[85%] whitespace-pre-wrap break-keep rounded-2xl rounded-tl-md bg-muted px-3.5 py-2 text-[13.5px] leading-[1.6] [overflow-wrap:anywhere] in-data-[messenger]:rounded-[24px] in-data-[messenger]:rounded-tl-lg in-data-[messenger]:px-[18px] in-data-[messenger]:py-[12px] in-data-[messenger]:text-[17px] in-data-[messenger]:leading-[1.6]">
        {tidyBody(content)}
      </div>}
      {files && files.length > 0 && (
        <div className="flex max-w-[85%]">
          <MessageFiles files={files} />
        </div>
      )}
      <MessageTime iso={iso} className="text-[10.5px] in-data-[messenger]:text-[12.5px]" />
    </div>
  )
}

export function MyMessage({
  content,
  iso,
  sending = false,
  fresh = false,
  rise = false,
  files,
  failed,
}: {
  content: string
  iso?: string
  sending?: boolean
  fresh?: boolean
  /** 막 보낸 질문 — 입력창에서 떠오른다(rise-from-composer.ts). 「보내는 중」 이 걷혀도 다시 움직이지 않는다 */
  rise?: boolean
  files?: FileInfo[]
  /** 서버에 닿지 못한 질문 — 이유와 다시 보내기 · 지우기 */
  failed?: { reason: string; onRetry?: () => void; onDiscard: () => void }
}) {
  return (
    <div
      // 막 보낸 질문은 입력창에서 떠오른다(rise-from-composer.ts). 다른 새 글은 MESSAGE_ENTER
      ref={rise ? riseFromComposer : undefined}
      className={cn("mt-3 flex flex-col items-end gap-0.5 in-data-[messenger]:mt-5 in-data-[messenger]:gap-1", fresh && !rise && MESSAGE_ENTER)}
    >
      {(files?.length ? visibleBody(content) : content) && <div
        className={cn(
          "max-w-[85%] whitespace-pre-wrap break-keep rounded-2xl rounded-br-md bg-primary/10 dark:bg-(--bubble-mine) px-3.5 py-2 text-[13.5px] leading-[1.6] [overflow-wrap:anywhere] in-data-[messenger]:rounded-[24px] in-data-[messenger]:rounded-br-lg in-data-[messenger]:px-[18px] in-data-[messenger]:py-[12px] in-data-[messenger]:text-[17px] in-data-[messenger]:leading-[1.6]",
          sending && SENDING_DIM,
        )}
      >
        {tidyBody(content)}
      </div>}
      {/* 질문에 붙인 파일 — 사람 방과 같은 파일 카드(이미지는 미리보기), 말풍선 아래 오른쪽 */}
      {files && files.length > 0 && (
        <div className={cn("flex max-w-[85%] justify-end [&>div]:items-end", sending && SENDING_DIM)}>
          <MessageFiles files={files} onPrimary />
        </div>
      )}
      {failed ? (
        <span data-omnis-failed className="flex flex-wrap items-center justify-end gap-x-1 text-[10.5px] text-destructive in-data-[messenger]:text-[12.5px]" role="alert">
          <span>{failed.reason}</span>
          {failed.onRetry && (
            <button type="button" onClick={failed.onRetry} className="inline-flex min-h-11 items-center rounded px-2 font-medium underline underline-offset-2 hover:bg-destructive/10">
              다시 보내기
            </button>
          )}
          <button type="button" onClick={failed.onDiscard} className="inline-flex min-h-11 items-center rounded px-2 text-muted-foreground hover:bg-muted">
            지우기
          </button>
        </span>
      ) : sending ? (
        <span className="text-[10.5px] text-muted-foreground in-data-[messenger]:text-[12.5px]">보내는 중…</span>
      ) : iso ? (
        <MessageTime iso={iso} className="text-[10.5px] in-data-[messenger]:text-[12.5px]" />
      ) : null}
    </div>
  )
}

/** 옴니스의 얼굴 — 옴니스가 말하는 다른 화면(AI 활용 설문)도 같은 것을 쓴다 */
export function OmnisAvatar() {
  return (
    <span aria-hidden className="ai-rainbow-border mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary in-data-[messenger]:size-[38px] in-data-[messenger]:[&_svg]:size-[21px]">
      <HugeiconsIcon icon={BubbleChatSparkIcon} size={15} />
    </span>
  )
}

export function OmnisMessage({
  message,
  fresh,
  tools,
  stopped = false,
  actions,
}: {
  message: OmnisRoomMessage
  fresh: boolean
  tools: ToolUse[]
  stopped?: boolean
  /** 답 아래 동작 줄(복사 · 공유 …). 없으면 그리지 않는다 — 온보딩 시연 */
  /** anchor: 공유 링크(#m-<id>)가 가리킬 자리 — 방 화면만. 오른쪽 패널에 같은 방이 함께 떠 있으면 id 가 둘이 된다 */
  actions?: { roomId: string | null; roomName?: string; onRegenerate?: () => void; anchor?: boolean; onShareSession?: () => void }
}) {
  const body = useRef<HTMLDivElement>(null)
  return (
    <div id={actions?.anchor ? answerAnchorId(message.id) : undefined} data-omnis-message={message.id} className={cn("mt-4 flex scroll-mt-20 gap-2.5 rounded-lg transition-colors duration-(--dur-slow) in-data-[messenger]:mt-6 in-data-[messenger]:gap-3", fresh && MESSAGE_ENTER)}>
      <OmnisAvatar />
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex items-baseline gap-1.5 in-data-[messenger]:mb-1.5 in-data-[messenger]:gap-2">
          <span className="text-[13px] font-semibold in-data-[messenger]:text-[15.5px]">옴니스</span>
          <MessageTime iso={message.createdAt} />
        </div>
        <ToolTrail items={tools} />
        <div ref={body} className="min-w-0 py-1">
          <OmnisAnswerBody answer={message.content} sources={message.sources} />
        </div>
        {/* 옴니스가 만든 파일 — 눌러 내려받는다(방 주인만, lib/file-access.ts) */}
        {message.files && message.files.length > 0 && <MessageFiles files={message.files} />}
        {stopped && <StoppedTag />}
        {actions && (
          <AnswerActions
            messageId={message.id}
            roomId={actions.roomId}
            roomName={actions.roomName}
            content={message.content}
            createdAt={message.createdAt}
            answerRef={body}
            preview={<OmnisAnswerBody answer={message.content} sources={message.sources} />}
            onRegenerate={actions.onRegenerate}
            onShareSession={actions.onShareSession}
          />
        )}
      </div>
    </div>
  )
}

/** 사용자가 멈춘 답의 꼬리표 */
function StoppedTag() {
  return (
    <span data-agent-stopped className="mt-1 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] text-muted-foreground in-data-[messenger]:mt-1.5 in-data-[messenger]:px-2.5 in-data-[messenger]:text-[13px]">
      <span aria-hidden className="size-[7px] rounded-[1.5px] bg-current in-data-[messenger]:size-[9px]" />
      중지됨
    </span>
  )
}

/** 글이 흐르기 전에 멈춘 질문 — 옴니스 자리에 한 줄 */
function StoppedNote() {
  return (
    <div className="mt-4 flex items-center gap-2.5 in-data-[messenger]:mt-6 in-data-[messenger]:gap-3" data-agent-stopped>
      <OmnisAvatar />
      <span className="text-[12.5px] text-muted-foreground in-data-[messenger]:text-[15px]">답을 멈췄어요</span>
    </div>
  )
}

export function Composer({
  textareaRef,
  value,
  onChange,
  onSend,
  busy,
  queueable = false,
  onStop,
  stopping = false,
  autoFocus,
  waitingCard,
  attach,
  beforeSend,
  overlay,
  onKeyIntercept,
}: {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>
  value: string
  onChange: (v: string) => void
  onSend: () => void
  busy: boolean
  /** 답하는 중에도 보낼 수 있는가(입력 큐) */
  queueable?: boolean
  /** 답하는 동안 「답변 중지」 를 보인다. 없으면(온보딩 시연) 예전처럼 도는 표시 */
  onStop?: () => void
  /** 중지를 눌러 서버가 멈추기를 기다리는 중 */
  stopping?: boolean
  autoFocus: boolean
  waitingCard: boolean
  /** 알약 안 왼쪽 ＋(첨부)와 입력창 위 칩. 없으면(온보딩 시연 · 데모) ＋ 가 없다 */
  attach?: {
    items: PickedFile[]
    onFiles: (files: File[]) => void
    onNas: (entry: { path: string; name: string; size?: number }) => void
    onRemove: (key: string) => void
  }
  /** 알약 안 보내기 단추 앞(모델 · 컨텍스트 원). 없으면(시연 · 랜딩) 예전 그대로 */
  beforeSend?: React.ReactNode
  /** 입력창 위로 뜨는 / 명령 목록 */
  overlay?: React.ReactNode
  onKeyIntercept?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => boolean
}) {
  const items = attach?.items ?? []
  const attachReady = items.length > 0 && items.every((i) => i.status === "done")
  // 파일만 붙여도 보낼 수 있다. 올리는 중 · 실패한 파일이 있으면 기다린다(칩에 상태가 보인다)
  const canSend = (!busy || queueable) && (value.trim().length >= 2 || attachReady) && value.length <= OMNIS_MESSAGE_MAX && items.every((i) => i.status === "done")

  // 공통 입력창에 자동완성을 넘기지 않는다 — 여기서 친 `/업무` · `@이름` · `#업무` 는 옴니스에게 가는 그냥 글이다(업무 재구성으로 가지 않는다)
  return (
    <RoomComposer
      textareaRef={textareaRef}
      value={value}
      onChange={onChange}
      onSend={onSend}
      canSend={canSend}
      busy={busy}
      onStop={onStop}
      stopping={stopping}
      autoFocus={autoFocus}
      accent
      ariaLabel="옴니스에게 보낼 글"
      placeholder="옴니스에게 물어보세요"
      // 사용법 안내는 두지 않는다(화면에 설명 문구 금지). 확인 카드가 기다릴 때 새 글이 그 제안을 버린다는 사실만 남긴다
      hint={waitingCard ? "새 글을 보내면 위 제안은 버려집니다" : undefined}
      maxLength={OMNIS_MESSAGE_MAX}
      onFiles={attach?.onFiles}
      above={attach && <AttachChips items={items} onRemove={attach.onRemove} />}
      plus={attach && <ComposerPlus files={{ onFiles: attach.onFiles, onNas: attach.onNas }} />}
      beforeSend={beforeSend}
      overlay={overlay}
      onKeyIntercept={onKeyIntercept}
    />
  )
}

/** 카드 합치기 — 새로 받은 값이 이긴다, 순서는 앞 목록 그대로에 새 것을 뒤에 */
function mergePrompts(base: PromptView[], incoming: PromptView[]): PromptView[] {
  const byId = new Map(incoming.map((p) => [p.id, p]))
  const out = base.map((p) => byId.get(p.id) ?? p)
  const seen = new Set(base.map((p) => p.id))
  for (const p of incoming) if (!seen.has(p.id)) out.push(p)
  return out
}
