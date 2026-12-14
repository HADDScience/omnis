"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowLeft01Icon, ArrowUp01Icon, Attachment01Icon, Cancel01Icon, File01Icon, MoreHorizontalIcon, UserGroupIcon } from "@hugeicons/core-free-icons"
import { toast } from "sonner"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { apiUrl } from "@/lib/base-path"
import { cn } from "@/lib/utils"
import type { ThreadMessage } from "@/lib/mail/service"

export interface ThreadData {
  subject: string
  me: string
  messages: ThreadMessage[]
}

const time = (iso: string) =>
  new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso))
const size = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`)
const who = (a: { name?: string | null; address: string }) => a.name || a.address

/** 한 통 — 받은 것은 왼쪽, 보낸 것은 오른쪽. 인용 원문은 「…」 단추 뒤에 접어 둔다 */
function MessageBubble({ m }: { m: ThreadMessage }) {
  const [open, setOpen] = useState(false)
  const hasQuote = m.html ? !!m.htmlQuoted : !!m.quoted
  const recipients = [...m.to, ...m.cc].map(who)
  return (
    <article data-mail-message={m.id} data-from-me={m.fromMe ? "" : undefined} className={cn("flex flex-col gap-1", m.fromMe ? "items-end" : "items-start")}>
      <div className={cn("flex max-w-full items-baseline gap-2 px-1 text-[12px] text-muted-foreground", m.fromMe && "flex-row-reverse")}>
        <span className="truncate font-semibold text-foreground">{m.fromMe ? "나" : who({ name: m.fromName, address: m.fromAddress })}</span>
        <span className="shrink-0 tabular-nums">{time(m.date)}</span>
      </div>
      <div
        className={cn(
          "max-w-[min(680px,92%)] rounded-2xl border px-4 py-3 text-[14.5px] leading-relaxed shadow-sm",
          m.fromMe ? "rounded-tr-md border-primary/20 bg-primary/10" : "rounded-tl-md bg-card",
        )}
      >
        <div className="mb-1.5 truncate text-[11.5px] text-muted-foreground" title={recipients.join(", ")}>
          {recipients.length > 0 && <>→ {recipients.slice(0, 3).join(", ")}{recipients.length > 3 ? ` 외 ${recipients.length - 3}` : ""}</>}
        </div>
        {m.html ? (
          <div className="mail-html break-words [&_a]:text-primary [&_a]:underline [&_img]:max-w-full [&_table]:max-w-full [&_table]:text-[13px]" dangerouslySetInnerHTML={{ __html: m.html }} />
        ) : (
          <div className="break-words whitespace-pre-wrap">{m.body || " "}</div>
        )}
        {hasQuote && (
          <>
            <button
              type="button"
              data-mail-quote-toggle
              aria-expanded={open}
              aria-label={open ? "인용 접기" : "인용 펼치기"}
              onClick={() => setOpen((v) => !v)}
              className="mt-2 inline-flex h-6 items-center rounded-full border bg-background/60 px-2 text-muted-foreground transition-colors hover:text-foreground"
            >
              <HugeiconsIcon icon={MoreHorizontalIcon} size={16} aria-hidden />
            </button>
            {open &&
              (m.html && m.htmlQuoted ? (
                <div className="mt-2 border-l-2 pl-3 text-[13px] text-muted-foreground [&_a]:underline" dangerouslySetInnerHTML={{ __html: m.htmlQuoted }} />
              ) : (
                <div className="mt-2 border-l-2 pl-3 text-[13px] whitespace-pre-wrap text-muted-foreground">{m.quoted}</div>
              ))}
          </>
        )}
        {m.attachments.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {m.attachments.map((a) => (
              <a
                key={a.index}
                href={apiUrl(`/api/mail/attachments/${m.id}/${a.index}`)}
                className="inline-flex max-w-full items-center gap-1.5 rounded-lg border bg-background/70 px-2.5 py-1.5 text-[12.5px] transition-colors hover:bg-muted"
              >
                <HugeiconsIcon icon={File01Icon} size={14} aria-hidden className="shrink-0 text-muted-foreground" />
                <span className="truncate">{a.filename}</span>
                <span className="shrink-0 text-muted-foreground">{size(a.size)}</span>
              </a>
            ))}
          </div>
        )}
      </div>
    </article>
  )
}

/** 스레드 화면 — 위 머리(← · 제목 · 상대), 가운데 메일 줄기, 아래 회신 입력 */
export function MailThread({ threadId, onBack, onSent }: { threadId: string; onBack: () => void; onSent: () => void }) {
  const [data, setData] = useState<ThreadData | null>(null)
  const [missing, setMissing] = useState(false)
  const [text, setText] = useState("")
  const [all, setAll] = useState(false)
  const [files, setFiles] = useState<File[]>([])
  const [sending, setSending] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  async function load(id = threadId) {
    const res = await fetch(apiUrl(`/api/mail/threads/${encodeURIComponent(id)}`), { cache: "no-store" })
    if (!res.ok) {
      setMissing(true)
      return
    }
    setData((await res.json()) as ThreadData)
  }
  useEffect(() => {
    setData(null)
    setMissing(false)
    setText("")
    setFiles([])
    void load(threadId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId])
  // 새 줄기를 받으면 맨 아래(가장 최근)로
  useLayoutEffect(() => {
    if (data && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [data])

  const last = data?.messages[data.messages.length - 1]
  const ccCount = last ? [...last.to, ...last.cc].filter((a) => a.address.toLowerCase() !== data!.me.toLowerCase()).length : 0
  const people = data
    ? [...new Set(data.messages.flatMap((m) => [{ name: m.fromName, address: m.fromAddress }, ...m.to, ...m.cc]).filter((a) => a.address.toLowerCase() !== data.me.toLowerCase()).map(who))]
    : []
  const totalSize = files.reduce((s, f) => s + f.size, 0)

  async function send() {
    if (!text.trim() || sending) return
    if (totalSize > 25 * 1024 * 1024) {
      toast.error("첨부는 합계 25MB 까지입니다")
      return
    }
    setSending(true)
    try {
      const form = new FormData()
      form.set("kind", "reply")
      form.set("threadId", threadId)
      form.set("all", all ? "1" : "0")
      form.set("text", text)
      for (const f of files) form.append("files", f)
      const res = await fetch(apiUrl("/api/mail/send"), { method: "POST", body: form })
      const body = (await res.json().catch(() => ({}))) as { error?: string; threadId?: string | null }
      if (!res.ok) {
        toast.error(body.error ?? "보내지 못했습니다")
        return
      }
      setText("")
      setFiles([])
      toast.success("보냈습니다")
      await load(body.threadId ?? threadId)
      onSent()
    } finally {
      setSending(false)
    }
  }

  return (
    <div data-mail-thread className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center gap-1 border-b px-2 py-2 md:px-4">
        <button type="button" onClick={onBack} aria-label="메일 목록" className="touch-target flex size-10 shrink-0 items-center justify-center rounded-full hover:bg-muted md:hidden">
          <HugeiconsIcon icon={ArrowLeft01Icon} size={22} aria-hidden />
        </button>
        <div className="min-w-0 flex-1 px-1">
          {data ? (
            <>
              <h2 className="truncate text-[16px] font-bold">{data.subject}</h2>
              <p className="truncate text-[12.5px] text-muted-foreground">{people.join(", ")}</p>
            </>
          ) : (
            <>
              <Skeleton className="h-4 w-48" />
              <Skeleton className="mt-1.5 h-3 w-32" />
            </>
          )}
        </div>
      </header>

      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-3 py-4 md:px-6">
        {missing ? (
          <p className="py-16 text-center text-[14px] text-muted-foreground">메일을 찾을 수 없습니다</p>
        ) : data ? (
          <div className="mx-auto flex max-w-[860px] flex-col gap-5">
            {data.messages.map((m) => (
              <MessageBubble key={m.id} m={m} />
            ))}
          </div>
        ) : (
          <div className="mx-auto flex max-w-[860px] flex-col gap-5" aria-busy>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className={cn("h-24 w-[70%] rounded-2xl", i % 2 && "self-end")} />
            ))}
          </div>
        )}
      </div>

      {data && (
        <div className="shrink-0 px-3 pt-1 pb-3 md:px-6 md:pb-4">
          <div className="glass mx-auto flex max-w-[860px] flex-col gap-1.5 rounded-3xl p-2">
            {files.length > 0 && (
              <div className="flex flex-wrap gap-1.5 px-1 pt-1">
                {files.map((f, i) => (
                  <span key={i} className="inline-flex max-w-full items-center gap-1 rounded-full border bg-background/70 py-1 pr-1 pl-2.5 text-[12px]">
                    <span className="truncate">{f.name}</span>
                    <button type="button" aria-label={`${f.name} 빼기`} onClick={() => setFiles((l) => l.filter((_, j) => j !== i))} className="flex size-5 items-center justify-center rounded-full hover:bg-muted">
                      <HugeiconsIcon icon={Cancel01Icon} size={12} aria-hidden />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <textarea
              data-mail-reply
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={2}
              aria-label="회신"
              placeholder={last ? `${last.fromMe ? (last.to[0] ? who(last.to[0]) : "") : who({ name: last.fromName, address: last.fromAddress })}에게 회신` : ""}
              className="max-h-48 min-h-[52px] w-full resize-none bg-transparent px-2 pt-1 text-[14.5px] outline-none placeholder:text-muted-foreground"
            />
            <div className="flex items-center gap-1">
              <input ref={fileInput} type="file" multiple hidden onChange={(e) => setFiles((l) => [...l, ...Array.from(e.target.files ?? [])])} />
              <button type="button" onClick={() => fileInput.current?.click()} aria-label="첨부" className="touch-target flex size-9 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
                <HugeiconsIcon icon={Attachment01Icon} size={18} aria-hidden />
              </button>
              {ccCount > 1 && (
                <button
                  type="button"
                  aria-pressed={all}
                  onClick={() => setAll((v) => !v)}
                  className={cn("inline-flex h-8 items-center gap-1 rounded-full border px-3 text-[12.5px] font-medium transition-colors", all ? "border-primary/40 bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted")}
                >
                  <HugeiconsIcon icon={UserGroupIcon} size={14} aria-hidden />
                  전체답장
                </button>
              )}
              <button
                type="button"
                data-mail-send
                onClick={() => void send()}
                disabled={!text.trim() || sending}
                aria-label="보내기"
                className="ml-auto flex size-9 items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity disabled:opacity-40"
              >
                {sending ? <Spinner /> : <HugeiconsIcon icon={ArrowUp01Icon} size={18} aria-hidden />}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
