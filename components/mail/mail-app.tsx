"use client"

import { useCallback, useEffect, useState } from "react"
import { useSearchParams } from "next/navigation"
import { HugeiconsIcon } from "@hugeicons/react"
import { Attachment01Icon, Logout01Icon, PencilEdit02Icon, RefreshIcon, Search01Icon } from "@hugeicons/core-free-icons"
import { toast } from "sonner"
import { Skeleton } from "@/components/ui/skeleton"
import { apiUrl, BASE_PATH } from "@/lib/base-path"
import { cn } from "@/lib/utils"
import { ChatMailSwitch, ChatMailTitle } from "@/components/messenger/chat-mail-switch"
import type { ThreadSummary } from "@/lib/mail/service"
import { MailConnect } from "./mail-connect"
import type { AddressSource } from "@/lib/mail/address"
import { MailThread } from "./mail-thread"
import { MailCompose } from "./mail-compose"

export interface MailStatus {
  connected: boolean
  address: string
  /** 연결 전 주소 칸의 출처 — saved(전에 연결한 주소, 다시 묻지 않음) · account(계정 이메일) · none(빈칸) */
  addressSource: AddressSource
}

/** 주소만 바꾼다 — 스레드 · 쓰기를 열고 닫을 때 서버에 다시 묻지 않는다. 뒤로 가기는 그대로 된다 */
function go(params: { t?: string; compose?: boolean }) {
  const q = new URLSearchParams()
  if (params.t) q.set("t", params.t)
  if (params.compose) q.set("compose", "1")
  const s = q.toString()
  window.history.pushState(null, "", `${BASE_PATH}/mail${s ? `?${s}` : ""}`)
}

const when = (iso: string) => {
  const d = new Date(iso)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  return new Intl.DateTimeFormat("ko-KR", sameDay ? { timeZone: "Asia/Seoul", hour: "numeric", minute: "2-digit" } : { timeZone: "Asia/Seoul", month: "numeric", day: "numeric" }).format(d)
}

/**
 * 메일 탭 — 메신저와 같은 틀: 왼쪽 스레드 목록, 오른쪽 스레드(대화처럼 시간순) · 새 메일.
 * 폰은 목록 또는 스레드 하나만 보인다(?t= · ?compose=1).
 */
export function MailApp({ initial }: { initial: MailStatus }) {
  const sp = useSearchParams()
  const threadId = sp.get("t")
  const composing = sp.get("compose") === "1"
  const [status, setStatus] = useState(initial)
  const [threads, setThreads] = useState<ThreadSummary[] | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [query, setQuery] = useState("")
  const atList = !threadId && !composing

  const loadThreads = useCallback(async () => {
    const res = await fetch(apiUrl("/api/mail/threads"), { cache: "no-store" })
    if (res.ok) setThreads(((await res.json()) as { threads: ThreadSummary[] }).threads)
  }, [])

  const sync = useCallback(async () => {
    setSyncing(true)
    try {
      const res = await fetch(apiUrl("/api/mail/sync"), { method: "POST" })
      if (!res.ok) toast.error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "메일을 가져오지 못했습니다")
      await loadThreads()
    } finally {
      setSyncing(false)
    }
  }, [loadThreads])

  // 연결돼 있으면 캐시를 먼저 그리고, 새 메일을 가져와 다시 그린다
  useEffect(() => {
    if (!status.connected) return
    void loadThreads().then(() => sync())
  }, [status.connected, loadThreads, sync])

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
    <div data-messenger data-mail-app className="flex h-full min-h-0 flex-col md:pt-12">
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
              <nav aria-label="메일 스레드" className="min-h-0 flex-1 overflow-y-auto pb-24">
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
                  <p className="px-4 py-16 text-center text-[14px] text-muted-foreground">{syncing ? "가져오는 중" : "메일이 없습니다"}</p>
                ) : (
                  shown.map((t) => (
                    <a
                      key={t.id}
                      href={`${BASE_PATH}/mail?t=${encodeURIComponent(t.id)}`}
                      data-mail-thread-row={t.id}
                      aria-current={t.id === threadId ? "true" : undefined}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
                        e.preventDefault()
                        go({ t: t.id })
                      }}
                      className={cn("flex flex-col gap-0.5 border-b border-border/50 px-4 py-3 transition-colors hover:bg-muted/50", t.id === threadId && "bg-muted")}
                    >
                      <div className="flex items-baseline gap-2">
                        <span className="min-w-0 flex-1 truncate text-[14.5px] font-semibold">{t.people.join(", ") || "나"}</span>
                        {t.count > 1 && <span className="shrink-0 rounded-full bg-muted px-1.5 text-[11.5px] text-muted-foreground tabular-nums">{t.count}</span>}
                        <span className="shrink-0 text-[12px] text-muted-foreground tabular-nums">{when(t.lastAt)}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="min-w-0 flex-1 truncate text-[13.5px]">{t.subject}</span>
                        {t.hasAttachment && <HugeiconsIcon icon={Attachment01Icon} size={13} aria-label="첨부 있음" className="shrink-0 text-muted-foreground" />}
                      </div>
                      <p className="truncate text-[12.5px] text-muted-foreground">
                        {t.lastFromMe && <span className="text-foreground/70">나: </span>}
                        {t.preview}
                      </p>
                    </a>
                  ))
                )}
              </nav>
              <button
                type="button"
                data-mail-new
                onClick={() => go({ compose: true })}
                aria-label="새 메일"
                className="glass absolute! right-4 bottom-4 z-[var(--z-dock)] flex size-[60px] items-center justify-center rounded-full text-foreground transition-transform duration-150 active:scale-[0.94] max-md:size-14"
              >
                <HugeiconsIcon icon={PencilEdit02Icon} size={24} aria-hidden />
              </button>
            </>
          ) : (
            <MailConnect
              defaultAddress={status.address}
              addressSaved={status.addressSource === "saved"}
              onConnected={(address) => setStatus({ connected: true, address, addressSource: "saved" })}
            />
          )}
        </aside>

        <section className={cn("relative min-h-0 min-w-0 flex-1 flex-col md:flex", atList ? "hidden" : "flex")}>
          {status.connected && composing ? (
            <MailCompose
              onBack={() => go({})}
              onSent={(id) => {
                void loadThreads()
                go(id ? { t: id } : {})
              }}
            />
          ) : status.connected && threadId ? (
            <MailThread key={threadId} threadId={threadId} onBack={() => go({})} onSent={() => void loadThreads()} />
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
