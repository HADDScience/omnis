"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowUp01Icon,
  Attachment01Icon,
  Cancel01Icon,
  Forward01Icon,
  MailReply01Icon,
  MailReplyAll01Icon,
  Mail01Icon,
  MoreHorizontalIcon,
  MoreVerticalIcon,
} from "@hugeicons/core-free-icons"
import { toast } from "sonner"
import { AuthorAvatar } from "@/components/chat/message-parts"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { apiUrl } from "@/lib/base-path"
import { cn } from "@/lib/utils"
import { buttonVariants } from "@/components/ui/button"
import { replyRecipients, type Addr } from "@/lib/mail/compose"
import { newSendId, postMail, reloadsAfterSend } from "@/lib/mail/send-client"
import { SendError } from "./send-error"
import { MailAttachChips } from "./mail-attach-chips"
import { useMailAttachments } from "./use-mail-attachments"
import type { ThreadMessage } from "@/lib/mail/service"

export interface ThreadData {
  subject: string
  me: string
  messages: ThreadMessage[]
}

/** 이만큼 넘으면 가운데를 「n개 더 보기」 로 접는다 — 처음 한 통과 마지막 두 통만 보인다 */
const FOLD_FROM = 10

const fullTime = (iso: string) =>
  new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "long", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso))
const shortTime = (iso: string) => {
  const d = new Date(iso)
  const today = d.toDateString() === new Date().toDateString()
  return new Intl.DateTimeFormat("ko-KR", today ? { timeZone: "Asia/Seoul", hour: "numeric", minute: "2-digit" } : { timeZone: "Asia/Seoul", month: "long", day: "numeric" }).format(d)
}
const size = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`)
const who = (a: { name?: string | null; address: string }) => a.name || a.address
const kindOf = (filename: string, contentType: string) => {
  const ext = /\.([a-z0-9]{1,5})$/i.exec(filename)?.[1]
  return (ext ?? contentType.split("/")[1] ?? "파일").toUpperCase()
}
/** 접힌 줄의 미리보기 — 본문 첫 줄(텍스트가 없으면 HTML 의 글자) */
const previewOf = (m: ThreadMessage) => {
  const text = m.body.trim() || (m.html ? m.html.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ") : "")
  return text.replace(/\s+/g, " ").trim().slice(0, 160)
}

type Mode = { kind: "reply" | "all" | "forward"; messageId: string }

interface ItemProps {
  m: ThreadMessage
  me: string
  open: boolean
  onToggle: () => void
  onAction: (kind: Mode["kind"]) => void
  /** 받은 메일만 — 「안 읽음으로 표시」 */
  onMarkUnread?: () => void
}

/** 받는사람 한 줄 — 「받는사람: 나, 김민수 외 2」. 누르면 보낸사람 · 받는사람 · 참조 · 날짜 전체 */
function Recipients({ m, me }: { m: ThreadMessage; me: string }) {
  const [open, setOpen] = useState(false)
  const name = (a: Addr) => (a.address.toLowerCase() === me.toLowerCase() ? "나" : who(a))
  const all = [...m.to, ...m.cc].map(name)
  const line = all.length ? `받는사람: ${all.slice(0, 2).join(", ")}${all.length > 2 ? ` 외 ${all.length - 2}` : ""}` : "받는사람 없음"
  return (
    <>
      <button
        type="button"
        data-mail-recipients-toggle
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation()
          setOpen((v) => !v)
        }}
        className="-mx-1 flex min-h-[28px] max-w-full items-center gap-0.5 rounded-md px-1 text-left text-[12.5px] text-muted-foreground hover:text-foreground"
      >
        <span className="truncate">{line}</span>
        <HugeiconsIcon icon={open ? ArrowUp01Icon : ArrowDown01Icon} size={14} aria-hidden className="shrink-0" />
      </button>
      {open && (
        <dl data-mail-recipients className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-xl bg-foreground/[0.04] px-3 py-2 text-[12.5px]">
          <dt className="text-muted-foreground">보낸사람</dt>
          <dd className="min-w-0 break-all">{m.fromName ? `${m.fromName} <${m.fromAddress}>` : m.fromAddress}</dd>
          <dt className="text-muted-foreground">받는사람</dt>
          <dd className="min-w-0 break-all">{m.to.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(", ") || "-"}</dd>
          {m.cc.length > 0 && (
            <>
              <dt className="text-muted-foreground">참조</dt>
              <dd className="min-w-0 break-all">{m.cc.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(", ")}</dd>
            </>
          )}
          <dt className="text-muted-foreground">날짜</dt>
          <dd>{fullTime(m.date)}</dd>
        </dl>
      )}
    </>
  )
}

/** 스레드의 한 통 — 접히면 한 줄(아바타 · 보낸 사람 · 날짜 · 첫 줄), 펼치면 머리 · 본문 · 인용(•••) · 첨부 */
function MessageItem({ m, me, open, onToggle, onAction, onMarkUnread }: ItemProps) {
  const [quoteOpen, setQuoteOpen] = useState(false)
  const sender = m.fromMe ? "나" : who({ name: m.fromName, address: m.fromAddress })
  const hasQuote = m.html ? !!m.htmlQuoted : !!m.quoted

  if (!open)
    return (
      <article data-mail-message={m.id} data-from-me={m.fromMe ? "" : undefined} data-collapsed="">
        <button type="button" data-mail-message-toggle onClick={onToggle} aria-expanded={false} className="glass flex w-full items-center gap-3 rounded-2xl px-3.5 py-3 text-left transition-colors hover:bg-foreground/[0.03]">
          <AuthorAvatar name={sender} size={36} />
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-2">
              <span className="truncate text-[14px] font-semibold">{sender}</span>
              <span className="shrink-0 text-[12px] text-muted-foreground tabular-nums">{shortTime(m.date)}</span>
              {m.attachments.length > 0 && <HugeiconsIcon icon={Attachment01Icon} size={13} aria-label="첨부 있음" className="shrink-0 text-muted-foreground" />}
            </span>
            <span className="block truncate text-[13px] text-muted-foreground">{previewOf(m) || " "}</span>
          </span>
        </button>
      </article>
    )

  return (
    <article data-mail-message={m.id} data-from-me={m.fromMe ? "" : undefined} data-expanded="" className="glass rounded-2xl px-3.5 pt-3 pb-4">
      <header className="flex items-start gap-3">
        <button type="button" data-mail-message-toggle onClick={onToggle} aria-expanded aria-label={`${sender} 메일 접기`} className="shrink-0 rounded-full">
          <AuthorAvatar name={sender} size={36} />
        </button>
        <div className="min-w-0 flex-1">
          <button type="button" onClick={onToggle} tabIndex={-1} className="flex w-full items-baseline gap-2 text-left">
            <span className="truncate text-[14px] font-semibold">{sender}</span>
            <time dateTime={m.date} title={fullTime(m.date)} className="shrink-0 text-[12px] text-muted-foreground tabular-nums">
              {shortTime(m.date)}
            </time>
          </button>
          <Recipients m={m} me={me} />
        </div>
        <div className="-mt-1 -mr-1.5 flex shrink-0 items-center">
          <button type="button" data-mail-message-reply onClick={() => onAction("reply")} aria-label="답장" className="touch-target flex size-10 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
            <HugeiconsIcon icon={MailReply01Icon} size={19} aria-hidden />
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger data-mail-message-more aria-label="더보기" className="touch-target flex size-10 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
              <HugeiconsIcon icon={MoreVerticalIcon} size={19} aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => onAction("all")}>
                <HugeiconsIcon icon={MailReplyAll01Icon} size={16} aria-hidden />
                전체답장
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onAction("forward")}>
                <HugeiconsIcon icon={Forward01Icon} size={16} aria-hidden />
                전달
              </DropdownMenuItem>
              {onMarkUnread && (
                <DropdownMenuItem data-mail-mark-unread onClick={onMarkUnread}>
                  <HugeiconsIcon icon={Mail01Icon} size={16} aria-hidden />
                  안 읽음으로 표시
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div className="mt-3 text-[14.5px] leading-relaxed">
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
              aria-expanded={quoteOpen}
              aria-label={quoteOpen ? "인용 접기" : "인용 펼치기"}
              onClick={() => setQuoteOpen((v) => !v)}
              className="mt-2 flex h-[32px] items-center"
            >
              <span className="flex h-6 items-center rounded-full bg-foreground/[0.06] px-2.5 text-muted-foreground transition-colors hover:text-foreground">
                <HugeiconsIcon icon={MoreHorizontalIcon} size={16} aria-hidden />
              </span>
            </button>
            {quoteOpen &&
              (m.html && m.htmlQuoted ? (
                <div className="mt-1 border-l-2 pl-3 text-[13px] text-muted-foreground [&_a]:underline" dangerouslySetInnerHTML={{ __html: m.htmlQuoted }} />
              ) : (
                <div className="mt-1 border-l-2 pl-3 text-[13px] whitespace-pre-wrap text-muted-foreground">{m.quoted}</div>
              ))}
          </>
        )}
      </div>

      {m.attachments.length > 0 && (
        <div data-mail-attachments className="mt-3 flex flex-wrap gap-2">
          {m.attachments.map((a) => (
            <a
              key={a.index}
              data-mail-attachment
              href={apiUrl(`/api/mail/attachments/${m.id}/${a.index}`)}
              target="_blank"
              rel="noopener"
              className="flex w-[180px] max-w-full flex-col gap-1.5 rounded-xl bg-foreground/[0.05] px-3 py-2.5 transition-colors hover:bg-foreground/[0.09]"
            >
              <span className="line-clamp-2 text-[13px] leading-snug break-all">{a.filename}</span>
              <span className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
                <span className="rounded bg-primary/12 px-1.5 py-px font-semibold text-primary">{kindOf(a.filename, a.contentType)}</span>
                {size(a.size)}
              </span>
            </a>
          ))}
        </div>
      )}
    </article>
  )
}

/** 아래 쓰기 칸 — 답장 · 전체답장(받는 사람이 정해져 있다) · 전달(받는 사람을 쓴다) */
function Composer({ threadId, mode, data, onClose, onSent }: { threadId: string; mode: Mode; data: ThreadData; onClose: () => void; onSent: (threadId: string | null) => void }) {
  const [text, setText] = useState("")
  const [to, setTo] = useState("")
  const att = useMailAttachments()
  const [sending, setSending] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const target = data.messages.find((m) => m.id === mode.messageId) ?? data.messages[data.messages.length - 1]
  const forward = mode.kind === "forward"
  const rcpt = forward
    ? null
    : replyRecipients({ messageId: null, references: [], subject: target.subject, fromAddress: target.fromAddress, fromName: target.fromName, to: target.to, cc: target.cc, date: new Date(target.date), text: "" }, data.me, mode.kind === "all")
  const label = mode.kind === "reply" ? "답장" : mode.kind === "all" ? "전체답장" : "전달"
  const ready = !sending && !att.uploading && !att.failed && (forward ? !!to.trim() : !!text.trim())

  const [sendId, setSendId] = useState(newSendId)
  const [sendError, setSendError] = useState<string | null>(null)

  async function send() {
    if (!ready) return
    setSending(true)
    setSendError(null)
    try {
      const form = new FormData()
      form.set("kind", forward ? "forward" : "reply")
      form.set("threadId", threadId)
      form.set("messageId", target.id)
      form.set("all", mode.kind === "all" ? "1" : "0")
      form.set("text", text)
      if (forward) form.set("to", to)
      for (const id of att.fileIds) form.append("fileIds", id)
      const r = await postMail(form, sendId)
      if (!r.ok) {
        setSendError(r.error)
        return
      }
      setSendId(newSendId())
      toast.success("보냈습니다")
      onSent(r.threadId)
    } finally {
      setSending(false)
    }
  }

  return (
    <div data-mail-composer={mode.kind} className="glass mx-auto flex w-full max-w-[860px] flex-col gap-1.5 rounded-3xl p-2">
      {sendError && <SendError error={sendError} onRetry={() => void send()} disabled={sending} />}
      <div className="flex items-center gap-2 px-2 pt-1">
        <span className="shrink-0 text-[13px] font-semibold">{label}</span>
        {rcpt && (
          <span data-mail-composer-to className="min-w-0 flex-1 truncate text-[12.5px] text-muted-foreground">
            {[...rcpt.to, ...rcpt.cc].map(who).join(", ")}
          </span>
        )}
        {forward && <span className="flex-1" />}
        <button type="button" onClick={onClose} aria-label="쓰기 닫기" className="touch-target -mr-1 flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
          <HugeiconsIcon icon={Cancel01Icon} size={16} aria-hidden />
        </button>
      </div>
      {forward && (
        <label className="flex items-center gap-2 border-b border-foreground/10 px-2 pb-1.5">
          <span className="shrink-0 text-[12.5px] text-muted-foreground">받는 사람</span>
          <input value={to} onChange={(e) => setTo(e.target.value)} aria-label="받는 사람" inputMode="email" autoComplete="off" autoFocus className="min-w-0 flex-1 bg-transparent text-[14px] outline-none" />
        </label>
      )}
      {att.items.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-1 pt-1">
          <MailAttachChips att={att} />
        </div>
      )}
      <textarea
        data-mail-reply
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        aria-label={label}
        autoFocus={!forward}
        className="max-h-48 min-h-[64px] w-full resize-none bg-transparent px-2 pt-1 text-[14.5px] outline-none"
      />
      <div className="flex items-center gap-1">
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            att.add(Array.from(e.target.files ?? []))
            e.target.value = ""
          }}
        />
        <button type="button" onClick={() => fileInput.current?.click()} aria-label="첨부" className="touch-target flex size-9 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
          <HugeiconsIcon icon={Attachment01Icon} size={18} aria-hidden />
        </button>
        {forward && target.attachments.length > 0 && <span className="text-[12px] text-muted-foreground">원 메일 첨부 {target.attachments.length}개 포함</span>}
        <button
          type="button"
          data-mail-send
          onClick={() => void send()}
          disabled={!ready}
          aria-label="보내기"
          className="ml-auto flex size-9 items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity disabled:opacity-40"
        >
          {sending ? <Spinner /> : <HugeiconsIcon icon={ArrowUp01Icon} size={18} aria-hidden />}
        </button>
      </div>
    </div>
  )
}

/**
 * 스레드 화면 — 위 막대(뒤로), 제목(여러 줄), 메일을 시간순으로 쌓되 앞선 것은 한 줄로 접고 가장 최근 것만 펼친다.
 * 많으면(FOLD_FROM 통 이상) 가운데를 「n개 더 보기」 로 접는다. 아래에 답장 · 전체답장 · 전달 막대가 떠 있다.
 * 웍스에 보관 · 삭제 · 안 읽음 표시를 하는 길은 아직 없어 그 단추는 두지 않는다.
 */
export function MailThread({
  threadId,
  onBack,
  onSent,
  onUnreadChange,
}: {
  threadId: string
  onBack: () => void
  onSent: () => void
  /** 열어서 읽음이 됐거나(false) 「안 읽음으로 표시」 했을 때(true) — 목록의 굵은 줄을 바로 바꾼다 */
  onUnreadChange?: (unread: boolean) => void
}) {
  const [data, setData] = useState<ThreadData | null>(null)
  const [missing, setMissing] = useState(false)
  const [openIds, setOpenIds] = useState<Set<string>>(new Set())
  const [showAll, setShowAll] = useState(false)
  const [mode, setMode] = useState<Mode | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const lastRef = useRef<HTMLDivElement>(null)
  const dataLen = useRef(0)

  // 보낸 뒤 다시 읽기 예약 — 화면을 떠나면 거둔다
  const cancelReloads = useRef<(() => void) | null>(null)
  useEffect(() => () => cancelReloads.current?.(), [])

  async function load(id = threadId, onlyIfGrown = false) {
    const res = await fetch(apiUrl(`/api/mail/threads/${encodeURIComponent(id)}`), { cache: "no-store" })
    if (!res.ok) {
      if (!onlyIfGrown) setMissing(true)
      return
    }
    const d = (await res.json()) as ThreadData
    // 보낸 뒤 다시 읽을 때는 새 통이 들어왔을 때만 바꾼다(펼쳐 둔 것을 흐트러뜨리지 않게)
    if (onlyIfGrown && d.messages.length === dataLen.current) return
    dataLen.current = d.messages.length
    setData(d)
    // 열면 읽음 — 옴니스는 바로, 웍스(\Seen)에는 서버가 응답 뒤에 남긴다. 실패해도 화면은 그대로(다음 가져오기가 다시 남긴다)
    if (d.messages.some((m) => m.unread)) {
      onUnreadChange?.(false)
      void fetch(apiUrl("/api/mail/seen"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ threadId: id, seen: true }) }).catch(() => {})
    }
    // 가장 최근 메일만 펼친 채로
    setOpenIds(new Set(d.messages.length ? [d.messages[d.messages.length - 1].id] : []))
  }
  useEffect(() => {
    setData(null)
    setMissing(false)
    setShowAll(false)
    setMode(null)
    void load(threadId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId])
  // 처음 열면 가장 최근 메일이 보이게(앞선 접힌 줄은 그 위에 쌓인다)
  useLayoutEffect(() => {
    if (!data || !scroller.current || !lastRef.current) return
    if (data.messages.length > 1) scroller.current.scrollTop = Math.max(0, lastRef.current.offsetTop - 96)
  }, [data])

  const msgs = data?.messages ?? []
  const fold = !showAll && msgs.length >= FOLD_FROM
  const hiddenCount = fold ? msgs.length - 3 : 0
  const toggle = (id: string) =>
    setOpenIds((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  const act = (kind: Mode["kind"], messageId: string) => setMode({ kind, messageId })
  /** 받은 메일 한 통을 안 읽음으로 — 목록으로 돌아간다(이 화면에 머물면 다시 열린 것과 같아서) */
  async function markUnread(messageId: string) {
    const res = await fetch(apiUrl("/api/mail/seen"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messageIds: [messageId], seen: false }) }).catch(() => null)
    if (!res?.ok) {
      toast.error("안 읽음으로 바꾸지 못했습니다")
      return
    }
    onUnreadChange?.(true)
    onBack()
  }
  const last = msgs[msgs.length - 1]

  const item = (m: ThreadMessage) => (
    <div key={m.id} ref={m.id === last?.id ? lastRef : undefined}>
      <MessageItem
        m={m}
        me={data!.me}
        open={openIds.has(m.id)}
        onToggle={() => toggle(m.id)}
        onAction={(k) => act(k, m.id)}
        onMarkUnread={m.fromMe ? undefined : () => void markUnread(m.id)}
      />
    </div>
  )

  return (
    <div data-mail-thread className="relative flex min-h-0 flex-1 flex-col">
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        <div className="sticky top-0 z-10 flex items-center px-2 pt-[calc(var(--safe-top)+8px)] pb-1 md:hidden">
          {/* 채팅 · 업무 대화 머리의 뒤로 단추(RoomBackLink)와 같은 모양 — 유리 원, 26px 화살표. 폰에서 그쪽은 touch-target 으로 44px 이 되는데, rem 이 작아 h-11 은 35.75px 이라 여기는 px 로 44 를 박는다 */}
          <button
            type="button"
            data-mail-back
            onClick={onBack}
            aria-label="메일 목록"
            className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "touch-target glass h-[44px] w-auto min-w-[44px] shrink-0 rounded-full")}
          >
            <HugeiconsIcon icon={ArrowLeft01Icon} size={26} aria-hidden className="size-[26px]" />
          </button>
        </div>
        <div className="mx-auto max-w-[860px] px-3 pt-2 pb-36 md:px-6 md:pt-6">
          {data ? (
            <h2 data-mail-thread-subject className="px-1 text-[21px] leading-snug font-bold break-words md:text-[23px]">
              {data.subject}
            </h2>
          ) : (
            <Skeleton className="h-6 w-64" />
          )}

          <div className="mt-4 flex flex-col gap-2">
            {missing ? (
              <p className="py-16 text-center text-[14px] text-muted-foreground">메일을 찾을 수 없습니다</p>
            ) : data ? (
              fold ? (
                <>
                  {item(msgs[0])}
                  <button type="button" data-mail-show-more onClick={() => setShowAll(true)} className="flex h-[44px] items-center justify-center">
                    <span className="glass flex h-8 items-center rounded-full px-4 text-[13px] font-semibold text-primary">{hiddenCount}개 더 보기</span>
                  </button>
                  {msgs.slice(-2).map(item)}
                </>
              ) : (
                msgs.map(item)
              )
            ) : (
              [0, 1, 2].map((i) => <Skeleton key={i} className="h-16 w-full rounded-2xl" />)
            )}
          </div>
        </div>
      </div>

      {data && last && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 px-3 pb-[calc(var(--safe-bottom,0px)+12px)] md:px-6 md:pb-4">
          <div className="pointer-events-auto mx-auto max-w-[860px]">
            {mode ? (
              <Composer
                key={`${mode.kind}-${mode.messageId}`}
                threadId={threadId}
                mode={mode}
                data={data}
                onClose={() => setMode(null)}
                onSent={() => {
                  setMode(null)
                  // 보낸 사본은 응답 뒤에 들어온다 — 몇 번 다시 읽어 새 통이 보이면 바꾼다(전달은 새 줄기라 여기엔 안 붙는다)
                  cancelReloads.current?.()
                  cancelReloads.current = reloadsAfterSend(() => {
                    void load(threadId, true)
                    onSent()
                  })
                }}
              />
            ) : (
              <div data-mail-actions className="flex justify-center gap-2">
                {(
                  [
                    ["reply", "답장", MailReply01Icon],
                    ["all", "전체답장", MailReplyAll01Icon],
                    ["forward", "전달", Forward01Icon],
                  ] as const
                ).map(([k, label, icon]) => (
                  <button
                    key={k}
                    type="button"
                    data-mail-action={k}
                    onClick={() => act(k, last.id)}
                    className={cn("glass flex h-12 items-center justify-center gap-1.5 rounded-full px-5 text-[14px] font-semibold", "flex-1 md:max-w-[180px] md:flex-none")}
                  >
                    <HugeiconsIcon icon={icon} size={18} aria-hidden />
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
