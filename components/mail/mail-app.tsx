"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useSearchParams } from "next/navigation"
import { MAIL_BACK_KEY, MAIL_BACK_PARAM, backRecord, readBack, safeBack } from "@/lib/mail/connect-return"
import { HugeiconsIcon } from "@hugeicons/react"
import { Attachment01Icon, Logout01Icon, PencilEdit02Icon, RefreshIcon, Search01Icon } from "@hugeicons/core-free-icons"
import { Skeleton } from "@/components/ui/skeleton"
import { apiUrl, BASE_PATH } from "@/lib/base-path"
import { cn } from "@/lib/utils"
import { ChatMailSwitch, ChatMailTitle } from "@/components/messenger/chat-mail-switch"
import type { ThreadSummary } from "@/lib/mail/service"
import { MailConnect } from "./mail-connect"
import type { AddressSource } from "@/lib/mail/address"
import { MailThread } from "./mail-thread"
import { useVisibleInterval } from "@/hooks/use-visible-interval"
import { MAIL_SENT_EVENT, openDraft, reopenSaved, useComposeState } from "./compose-store"
import { emptyDraft } from "@/lib/mail/compose-draft"
import { MailDraftRows, useMailDrafts } from "./mail-drafts"
import { reloadsAfterSend } from "@/lib/mail/send-client"

export interface MailStatus {
  connected: boolean
  address: string
  /** 연결 전 주소 칸의 출처 — saved(전에 연결한 주소, 다시 묻지 않음) · account(계정 이메일) · none(빈칸) */
  addressSource: AddressSource
}

/** 주소만 바꾼다 — 스레드를 열고 닫을 때 서버에 다시 묻지 않는다. 뒤로 가기는 그대로 된다. 쓰기는 주소가 아니라 작성 패널(compose-store)이다 */
function go(params: { t?: string }, replace = false) {
  const q = new URLSearchParams()
  if (params.t) q.set("t", params.t)
  const s = q.toString()
  window.history[replace ? "replaceState" : "pushState"](null, "", `${BASE_PATH}/mail${s ? `?${s}` : ""}`)
}

/** 가져오기 한 요청 · 전체 시간 제한 — 넘기면 멈추고 「다시 시도」(다시 부르면 받은 데서 잇는다) */
const SYNC_REQUEST_MS = 70_000
const SYNC_TOTAL_MS = 5 * 60_000
/** 메일 화면을 띄워 두면 이만큼마다 새 메일 · 웍스에서 바뀐 읽음을 가져온다(화면이 보일 때만) */
const SYNC_EVERY_MS = 2 * 60_000

const when = (iso: string) => {
  const d = new Date(iso)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  return new Intl.DateTimeFormat("ko-KR", sameDay ? { timeZone: "Asia/Seoul", hour: "numeric", minute: "2-digit" } : { timeZone: "Asia/Seoul", month: "numeric", day: "numeric" }).format(d)
}

/**
 * 메일 탭 — 메신저와 같은 틀: 왼쪽 스레드 목록, 오른쪽 스레드(대화처럼 시간순) · 새 메일.
 * 폰은 목록 또는 스레드 하나만 보인다(?t=). 새 메일 · 회신은 작성 패널(compose-panel.tsx)이 위에 뜬다.
 */
export function MailApp({ initial, initialThreads = null }: { initial: MailStatus; initialThreads?: ThreadSummary[] | null }) {
  const sp = useSearchParams()
  const threadId = sp.get("t")
  const composing = sp.get("compose") === "1"
  const { saved } = useComposeState()
  const [status, setStatus] = useState(initial)
  // 서버가 첫 응답에 실어 보낸 목록(가져와 둔 것)을 바로 그린다 — 목록을 따로 묻는 왕복 없이
  const [threads, setThreads] = useState<ThreadSummary[] | null>(initialThreads)
  const firstList = useRef(initialThreads)
  const threadCount = useRef(initialThreads?.length ?? 0)
  useEffect(() => {
    threadCount.current = threads?.length ?? 0
  }, [threads])
  const [syncing, setSyncing] = useState(false)
  // 가져오기 진행 — 받은 통 수 · 남은 통 수. 실패하면 이유(다시 시도 단추와 함께)
  const [progress, setProgress] = useState<{ got: number; remaining: number | null } | null>(null)
  const [syncError, setSyncError] = useState<string | null>(null)
  const syncingRef = useRef(false)
  const [query, setQuery] = useState("")
  const atList = !threadId
  // 받은 메일 · 임시보관함 — 임시보관이 있을 때만 고르는 줄이 보인다
  const [folder, setFolder] = useState<"mail" | "drafts">("mail")
  const { drafts, setDrafts } = useMailDrafts(status.connected)

  // 새 메일을 보낸 뒤 목록 다시 읽기 예약 — 보낸 사본은 응답 뒤에 들어온다
  const cancelReloads = useRef<(() => void) | null>(null)
  useEffect(() => () => cancelReloads.current?.(), [])

  // 옴니스 대화의 「연결하기」 로 왔으면 — 연결이 끝나면 그 대화로 돌아간다(lib/mail/connect-return.ts).
  // 홈 화면 앱은 Safari 에 다녀오며 화면을 다시 그릴 수 있어 돌아갈 곳을 저장해 둔다. 그냥 연 메일 탭이면 지운다
  const backParam = safeBack(sp.get(MAIL_BACK_PARAM))
  useEffect(() => {
    try {
      if (backParam) localStorage.setItem(MAIL_BACK_KEY, backRecord(backParam, Date.now()))
      else localStorage.removeItem(MAIL_BACK_KEY)
    } catch {}
    // 이미 연결돼 있으면 바로 돌아간다
    if (backParam && initial.connected) window.location.replace(backParam)
  }, [backParam, initial.connected])
  const connected = useCallback((address: string) => {
    setStatus({ connected: true, address, addressSource: "saved" })
    let back: string | null = null
    try {
      back = readBack(localStorage.getItem(MAIL_BACK_KEY), Date.now())
      localStorage.removeItem(MAIL_BACK_KEY)
    } catch {}
    if (back) window.location.assign(back)
  }, [])
  const loadThreads = useCallback(async () => {
    const res = await fetch(apiUrl("/api/mail/threads"), { cache: "no-store" })
    if (!res.ok) return
    setThreads(((await res.json()) as { threads: ThreadSummary[] }).threads)
  }, [])
  /** 스레드를 열었거나(읽음) 「안 읽음으로 표시」 했을 때 — 목록을 다시 묻지 않고 그 줄만 바꾼다 */
  const markThread = useCallback((id: string, unread: boolean) => {
    setThreads((list) => list?.map((t) => (t.id === id && t.unread !== unread ? { ...t, unread } : t)) ?? list)
  }, [])

  /**
   * 새 메일 가져오기 — 서버는 한 번에 조금씩 받고 남은 수를 알려 준다. 0 이 될 때까지 다시 부르며 목록을 그때그때 그린다.
   * 한 요청이 SYNC_REQUEST_MS 를 넘기면 멈추고 이유와 「다시 시도」 를 보여 준다. 전체가 SYNC_TOTAL_MS 를 넘기면 조용히 멈춘다(다음에 잇는다).
   */
  const sync = useCallback(async () => {
    if (syncingRef.current) return
    syncingRef.current = true
    setSyncing(true)
    setSyncError(null)
    // 진행 줄은 받을 것이 남았다고 들은 뒤에만 — 새 메일이 없는 평소 가져오기는 새로고침 단추만 돈다
    setProgress(null)
    const until = Date.now() + SYNC_TOTAL_MS
    let got = 0
    try {
      for (;;) {
        const ctrl = new AbortController()
        const timer = window.setTimeout(() => ctrl.abort(), SYNC_REQUEST_MS)
        let res: Response
        try {
          res = await fetch(apiUrl("/api/mail/sync"), { method: "POST", signal: ctrl.signal })
        } catch (e) {
          throw new Error(ctrl.signal.aborted ? "웍스 메일 서버가 오래 답하지 않습니다" : "인터넷 연결을 확인해 주세요", { cause: e })
        } finally {
          window.clearTimeout(timer)
        }
        const data = (await res.json().catch(() => ({}))) as { added?: number; remaining?: number; flagged?: number; error?: string }
        if (!res.ok) throw new Error(data.error ?? "메일을 가져오지 못했습니다")
        got += data.added ?? 0
        const remaining = data.remaining ?? 0
        if (remaining || got) setProgress({ got, remaining })
        // 새로 받은 것도, 웍스에서 읽음이 바뀐 것도 없으면 목록을 다시 묻지 않는다
        if (data.added || data.flagged) await loadThreads()
        if (!remaining) break
        // 오래 받을 것(첫 가져오기 · 빈 UID 메우기)은 여기서 멈추고 다음에 열 때 잇는다 — 받은 데까지는 남고, 남은 것은 서버가 기억한다
        if (Date.now() > until) break
      }
      // 목록이 비어 있는데 이번에 받은 것도 없으면 한 번 다시 묻는다 — 앞 화면이 시작한 가져오기가 서버에서 먼저 받아 두면
      // 이 화면의 첫 목록(비어 있음)은 그 전에 그려지고, 이 화면의 가져오기는 「새로 받은 것 0」 이라 목록을 다시 묻지 않는다
      if (!got && !threadCount.current) await loadThreads()
      setProgress(null)
    } catch (e) {
      setSyncError(e instanceof Error ? e.message : "메일을 가져오지 못했습니다")
      setProgress(null)
      await loadThreads().catch(() => {})
    } finally {
      syncingRef.current = false
      setSyncing(false)
    }
  }, [loadThreads])

  // 예전 주소(?compose=1)로 들어오면 패널을 열고 주소는 목록으로
  useEffect(() => {
    if (!composing || !status.connected) return
    openDraft(emptyDraft())
    go({}, true)
  }, [composing, status.connected])

  // 작성 패널에서 보냈다 — 보낸 사본은 응답 뒤에 들어오니 몇 번 다시 읽는다
  useEffect(() => {
    const onSent = () => {
      void loadThreads()
      cancelReloads.current?.()
      cancelReloads.current = reloadsAfterSend(() => void loadThreads())
    }
    window.addEventListener(MAIL_SENT_EVENT, onSent)
    return () => window.removeEventListener(MAIL_SENT_EVENT, onSent)
  }, [loadThreads])

  // 연결돼 있으면 캐시를 먼저 그리고, 새 메일을 가져와 다시 그린다. 첫 응답에 목록이 실려 왔으면 그것이 캐시다
  useEffect(() => {
    if (!status.connected) return
    const first = firstList.current
    firstList.current = null
    if (first) {
      void sync()
      return
    }
    void loadThreads().then(() => sync())
  }, [status.connected, loadThreads, sync])
  useVisibleInterval(() => void sync(), SYNC_EVERY_MS, status.connected)

  async function disconnect() {
    await fetch(apiUrl("/api/mail/connect"), { method: "DELETE" })
    setThreads(null)
    // 주소는 서버에 남아 있다 — 다음 연결에서 다시 묻지 않는다
    setStatus((s) => ({ ...s, connected: false, addressSource: "saved" }))
    go({})
  }

  const needle = query.trim().toLowerCase()
  const shown = threads && needle ? threads.filter((t) => [t.subject, t.preview, ...t.people].some((x) => x.toLowerCase().includes(needle))) : threads

  return (
    // 폰: 연결된 메일은 채팅 목록처럼 nav 뒤로 흐른다(main-with-chat 이 data-mail-flow 를 보고 끝 여백을 걷는다). 끝 여백은 목록 · 새 메일 단추 · 읽기가 스스로 둔다
    <div data-messenger data-mail-app data-mail-flow={status.connected ? "" : undefined} className="flex h-full min-h-0 flex-col md:pt-12">
      <div className="flex min-h-0 flex-1">
        <aside aria-label="메일 목록" className={cn("relative min-h-0 w-full flex-col border-r md:flex md:w-[340px] md:shrink-0 lg:w-[360px]", atList ? "flex" : "hidden")}>
          <div className="flex shrink-0 items-center gap-1 pt-[var(--safe-top)] pr-1.5 pl-4 md:px-4 md:pt-3 md:pb-2">
            <ChatMailTitle active="mail" className="md:hidden" />
            <h1 className="sr-only max-md:hidden">메일</h1>
            <ChatMailSwitch active="mail" className="max-md:hidden" />
            {status.connected && (
              <div className="ml-auto flex items-center">
                <button type="button" onClick={() => void sync()} disabled={syncing} aria-label="새 메일 가져오기" className="touch-target flex size-10 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
                  <HugeiconsIcon icon={RefreshIcon} size={19} aria-hidden className={cn(syncing && "animate-spin")} />
                </button>
                <button type="button" onClick={() => void disconnect()} aria-label="메일 연결 해제" title={`${status.address} 연결 해제`} className="touch-target flex size-10 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
                  <HugeiconsIcon icon={Logout01Icon} size={19} aria-hidden />
                </button>
              </div>
            )}
          </div>

          {status.connected ? (
            <>
              <div className="shrink-0 border-b px-4 pb-2.5">
                <label className="flex h-10 items-center gap-2 rounded-full border bg-muted/40 px-3 text-[14px]">
                  <HugeiconsIcon icon={Search01Icon} size={16} aria-hidden className="text-muted-foreground" />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} aria-label="메일 검색" placeholder="제목 · 사람 · 내용" className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground" />
                </label>
              </div>
              {(progress || syncError) && (
                <div data-mail-sync-status role={syncError ? "alert" : "status"} className={cn("flex shrink-0 items-center gap-2 border-b px-4 py-2 text-[12.5px]", syncError ? "text-destructive" : "text-muted-foreground")}>
                  <span className="min-w-0 flex-1">
                    {syncError
                      ? syncError
                      : progress && progress.remaining !== null
                        ? `메일 가져오는 중 · ${progress.got}통 받음${progress.remaining ? ` · 남은 ${progress.remaining}통` : ""}`
                        : "메일 가져오는 중"}
                  </span>
                  {syncError && (
                    <button type="button" data-mail-sync-retry onClick={() => void sync()} className="-my-2 flex h-[44px] shrink-0 items-center px-2 font-semibold text-primary">
                      다시 시도
                    </button>
                  )}
                </div>
              )}
              {(folder === "drafts" || !!drafts?.length) && (
                <div role="tablist" aria-label="메일함" className="flex shrink-0 gap-1.5 border-b px-4 py-2">
                  {(
                    [
                      ["mail", "메일", 0],
                      ["drafts", "임시보관", drafts?.length ?? 0],
                    ] as const
                  ).map(([key, name, n]) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      data-mail-folder={key}
                      aria-selected={folder === key}
                      onClick={() => setFolder(key)}
                      className={cn("flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[13.5px] transition-colors", folder === key ? "glass font-semibold text-foreground" : "text-muted-foreground hover:bg-muted")}
                    >
                      {name}
                      {n > 0 && <span className="text-[12px] text-muted-foreground tabular-nums">{n}</span>}
                    </button>
                  ))}
                </div>
              )}
              <nav aria-label={folder === "drafts" ? "임시보관함" : "메일 스레드"} className="min-h-0 flex-1 overflow-y-auto pb-24 max-md:pb-[calc(var(--nav-offset-bottom)+84px+var(--notice-reserve,0px))]">
                {folder === "drafts" ? (
                  drafts && <MailDraftRows drafts={drafts} when={when} onRemove={(uid) => setDrafts((l) => l && l.filter((x) => x.uid !== uid))} />
                ) : (
                  <>
                {saved && (
                  <button type="button" data-mail-saved-draft onClick={reopenSaved} className="flex w-full flex-col gap-0.5 border-b border-border/50 px-4 py-3 text-left transition-colors hover:bg-muted/50">
                    <span className="text-[12.5px] font-semibold text-destructive">임시보관</span>
                    <span className="truncate text-[13.5px]">{saved.subject.trim() || saved.to.trim() || "(제목 없음)"}</span>
                  </button>
                )}
                {shown === null ? (
                  <div aria-busy className="flex flex-col">
                    {Array.from({ length: 7 }).map((_, i) => (
                      <div key={i} className="flex flex-col gap-1.5 px-4 py-3" style={{ opacity: 1 - i * 0.12 }}>
                        <Skeleton className="h-3.5 w-32" />
                        <Skeleton className="h-3 w-[80%]" />
                      </div>
                    ))}
                  </div>
                ) : shown.length === 0 ? (
                  <p className="px-4 py-16 text-center text-[14px] text-muted-foreground">{syncing ? "가져오는 중" : syncError ? "아직 가져온 메일이 없습니다" : "메일이 없습니다"}</p>
                ) : (
                  shown.map((t) => (
                    <a
                      key={t.id}
                      href={`${BASE_PATH}/mail?t=${encodeURIComponent(t.id)}`}
                      data-mail-thread-row={t.id}
                      data-unread={t.unread ? "" : undefined}
                      aria-current={t.id === threadId ? "true" : undefined}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
                        e.preventDefault()
                        go({ t: t.id })
                      }}
                      className={cn("flex flex-col gap-0.5 border-b border-border/50 px-4 py-3 transition-colors hover:bg-muted/50", t.id === threadId && "bg-muted")}
                    >
                      <div className="flex items-baseline gap-2">
                        {/* 안 읽은 스레드 — 앞에 점, 보낸 사람 · 제목을 굵게 */}
                        {t.unread && <span data-mail-unread-dot aria-label="안 읽음" className="size-2 shrink-0 translate-y-[-1px] self-center rounded-full bg-primary" />}
                        <span className={cn("min-w-0 flex-1 truncate text-[14.5px]", t.unread ? "font-bold" : "font-medium")}>{t.people.join(", ") || "나"}</span>
                        {t.count > 1 && <span className="shrink-0 rounded-full bg-muted px-1.5 text-[11.5px] text-muted-foreground tabular-nums">{t.count}</span>}
                        <span className="shrink-0 text-[12px] text-muted-foreground tabular-nums">{when(t.lastAt)}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className={cn("min-w-0 flex-1 truncate text-[13.5px]", t.unread && "font-semibold")}>{t.subject}</span>
                        {t.hasAttachment && <HugeiconsIcon icon={Attachment01Icon} size={13} aria-label="첨부 있음" className="shrink-0 text-muted-foreground" />}
                      </div>
                      <p className="truncate text-[12.5px] text-muted-foreground">
                        {t.lastFromMe && <span className="text-foreground/70">나: </span>}
                        {t.preview}
                      </p>
                    </a>
                  ))
                )}
                  </>
                )}
              </nav>
              <button
                type="button"
                data-mail-new
                onClick={() => openDraft(emptyDraft())}
                aria-label="새 메일"
                className="glass absolute! right-4 bottom-4 z-[var(--z-dock)] max-md:bottom-[calc(var(--nav-offset-bottom)+12px+var(--notice-reserve,0px))] flex size-[60px] items-center justify-center rounded-full text-foreground transition-transform duration-150 active:scale-[0.94] max-md:size-14"
              >
                <HugeiconsIcon icon={PencilEdit02Icon} size={24} aria-hidden />
              </button>
            </>
          ) : (
            <MailConnect
              defaultAddress={status.address}
              addressSaved={status.addressSource === "saved"}
              onConnected={connected}
            />
          )}
        </aside>

        <section className={cn("relative min-h-0 min-w-0 flex-1 flex-col md:flex", atList ? "hidden" : "flex")}>
          {status.connected && threadId ? (
            <MailThread key={threadId} threadId={threadId} onBack={() => go({})} onSent={() => void loadThreads()} onUnreadChange={(unread) => markThread(threadId, unread)} />
          ) : (
            <div className="flex flex-1 items-center justify-center text-muted-foreground/40">
              <HugeiconsIcon icon={PencilEdit02Icon} size={40} aria-hidden />
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
