"use client"

// 메일 작성 패널 — PC 는 오른쪽 아래에 뜨는 창(접기 · 크게 · 닫기), 폰은 아래에서 올라오는 전체 시트.
// 뒤의 메일 목록 · 스레드는 그대로 읽고 누를 수 있다(PC). 새 메일 · 답장 · 전체답장 · 전달이 모두 이 패널을 쓴다.
// 상태는 compose-store.ts, 초안 규칙은 lib/mail/compose-draft.ts.
import { useEffect, useMemo, useRef, useState } from "react"
import { AnimatePresence, motion, useDragControls } from "motion/react"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowDown01Icon,
  ArrowUp01Icon,
  Attachment01Icon,
  Cancel01Icon,
  Delete02Icon,
  ArrowExpand01Icon,
  ArrowShrink02Icon,
  MinusSignIcon,
  MoreHorizontalIcon,
  SentIcon,
} from "@hugeicons/core-free-icons"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Spinner } from "@/components/ui/spinner"
import { useMediaQuery } from "@/hooks/use-media-query"
import { apiUrl } from "@/lib/base-path"
import { appendAddr, canSend, sendFields, type ComposeDraft } from "@/lib/mail/compose-draft"
import { withoutChosen, type Contact } from "@/lib/mail/contacts"
import { newSendId, postMail } from "@/lib/mail/send-client"
import { cn } from "@/lib/utils"
import { closeCompose, finishSent, resolvePending, setComposeView, updateDraft, useComposeState } from "./compose-store"
import { MailAttachChips } from "./mail-attach-chips"
import { SendError } from "./send-error"
import { useMailAttachments } from "./use-mail-attachments"

const TITLE = { new: "새 메일", reply: "답장", all: "전체답장", forward: "전달" } as const

/** 받는 사람 추천 · 보내는 주소 — 패널을 처음 열 때 한 번 받아 둔다 */
let contactsP: Promise<{ from: string | null; contacts: Contact[] }> | null = null
function loadContacts() {
  contactsP ??= fetch(apiUrl("/api/mail/contacts"), { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : { from: null, contacts: [] }))
    .catch(() => {
      contactsP = null
      return { from: null, contacts: [] }
    })
  return contactsP
}

/** 화면 키보드를 뺀 보이는 높이 · 위치 — 폰 시트가 키보드 위에서 끝나게(보내기 · 본문이 가리지 않게) */
function useVisualViewport(enabled: boolean) {
  const [vv, setVv] = useState<{ height: number; top: number } | null>(null)
  useEffect(() => {
    const v = window.visualViewport
    if (!enabled || !v) return
    const update = () => setVv({ height: v.height, top: v.offsetTop })
    update()
    v.addEventListener("resize", update)
    v.addEventListener("scroll", update)
    return () => {
      v.removeEventListener("resize", update)
      v.removeEventListener("scroll", update)
    }
  }, [enabled])
  return vv
}

const avatarHue = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)

function Avatar({ c }: { c: Contact }) {
  const label = (c.name || c.address).trim()
  return (
    <span aria-hidden className="flex size-[44px] items-center justify-center rounded-full text-[15px] font-semibold text-white" style={{ background: `oklch(0.62 0.12 ${avatarHue(c.address)})` }}>
      {label.slice(0, 1).toUpperCase()}
    </span>
  )
}

/** 받는 사람 칸에 초점이 있는 동안 아래에 뜨는 추천 — 최근 주고받은 사람, 옴니스 구성원. 누르면 받는 사람에 붙는다 */
function Suggestions({ list, field, onPick }: { list: Contact[]; field: string; onPick: (next: string) => void }) {
  const parts = field.split(/[,;]/)
  const token = parts[parts.length - 1].trim().toLowerCase()
  const shown = withoutChosen(list, field).filter((c) => !token || c.address.toLowerCase().includes(token) || (c.name ?? "").toLowerCase().includes(token))
  if (!shown.length) return null
  return (
    <div data-mail-suggest className="-mx-1 flex gap-1 overflow-x-auto px-1 pt-1 pb-2 [scrollbar-width:none]">
      {shown.map((c) => (
        <button
          key={c.address}
          type="button"
          data-mail-suggest-item={c.address}
          title={c.address}
          // 받는 사람 칸의 초점을 잃지 않게 — 누른 뒤에도 추천 줄이 남아 여러 명을 이어 고른다
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => onPick(appendAddr(parts.slice(0, -1).join(","), c))}
          className="flex w-[64px] shrink-0 flex-col items-center gap-1 rounded-2xl py-1 hover:bg-muted/60"
        >
          <Avatar c={c} />
          <span className="w-full truncate text-center text-[11.5px]">{c.name || c.address.split("@")[0]}</span>
        </button>
      ))}
    </div>
  )
}

/** draft 는 자리(compose-host)가 넘긴다 — 닫는 동안(사라지는 움직임) 스토어의 초안은 이미 비었고, 이 패널은 마지막으로 받은 초안을 그린다 */
export function ComposePanel({ draft: d }: { draft: ComposeDraft }) {
  const s = useComposeState()
  const phone = useMediaQuery("(max-width: 767px)")
  const att = useMailAttachments(d.files)
  const [sending, setSending] = useState(false)
  const [sendId, setSendId] = useState(newSendId)
  const [sendError, setSendError] = useState<string | null>(null)
  const [showCc, setShowCc] = useState(() => !!(d.cc || d.bcc))
  const [showQuote, setShowQuote] = useState(false)
  const [toFocused, setToFocused] = useState(false)
  const [asking, setAsking] = useState(false)
  const [people, setPeople] = useState<{ from: string | null; contacts: Contact[] }>({ from: null, contacts: [] })
  const fileInput = useRef<HTMLInputElement>(null)
  const firstField = useRef<HTMLInputElement>(null)
  const body = useRef<HTMLTextAreaElement>(null)
  const vv = useVisualViewport(phone)
  const drag = useDragControls()

  useEffect(() => {
    let live = true
    void loadContacts().then((p) => live && setPeople(p))
    return () => {
      live = false
    }
  }, [])

  // 처음 열면 받는 사람(비어 있으면) 또는 본문에 초점
  useEffect(() => {
    const t = setTimeout(() => (d.to.trim() ? body.current : firstField.current)?.focus({ preventScroll: true }), phone ? 280 : 0)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 올린 첨부를 초안에 적는다 — 새로고침 뒤 되살린다
  const doneFiles = att.items.filter((i) => i.status === "done" && i.fileId)
  const doneKey = doneFiles.map((i) => i.fileId).join()
  useEffect(() => {
    updateDraft({ files: doneFiles.map((i) => ({ fileId: i.fileId!, name: i.name, size: i.size })) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doneKey])

  const content = useMemo(() => {
    if (d.text.trim() || d.files.length || att.items.length || d.bcc.trim()) return true
    const b = s.base
    return !b || d.to.trim() !== b.to.trim() || d.cc.trim() !== b.cc.trim() || d.subject.trim() !== b.subject.trim()
  }, [d, s.base, att.items.length])
  const ready = canSend(d) && !sending && !att.uploading && !att.failed

  async function send() {
    if (!ready) return
    setSending(true)
    setSendError(null)
    try {
      const form = new FormData()
      for (const [k, v] of sendFields(d, att.fileIds)) form.append(k, v)
      const r = await postMail(form, sendId)
      if (!r.ok) {
        setSendError(r.error)
        return
      }
      setSendId(newSendId())
      toast.success("보냈습니다")
      finishSent(r.threadId)
    } finally {
      setSending(false)
    }
  }

  /** 닫기 — 쓴 것이 있으면 폰은 묻고, PC 는 임시 저장한다 */
  function requestClose() {
    if (sending) return
    if (!content) return closeCompose(false)
    if (phone) return setAsking(true)
    closeCompose(true)
    toast("임시 저장했습니다")
  }

  const pick = () => fileInput.current?.click()
  const fileInputEl = (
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
  )

  const row = "flex min-h-[44px] items-center gap-2 border-b border-foreground/10"
  const label = "w-[4.5rem] shrink-0 text-[13px] text-muted-foreground"
  const field = "h-[44px] w-full min-w-0 bg-transparent text-[15px] outline-none placeholder:text-muted-foreground"
  const fields = (
    <>
      {sendError && (
        <div className="pt-2">
          <SendError error={sendError} onRetry={() => void send()} disabled={sending} />
        </div>
      )}
      <div className={row}>
        <label htmlFor="mail-compose-to" className={label}>
          받는 사람
        </label>
        <input
          id="mail-compose-to"
          ref={firstField}
          value={d.to}
          onChange={(e) => updateDraft({ to: e.target.value })}
          onFocus={() => setToFocused(true)}
          onBlur={() => setToFocused(false)}
          className={field}
          inputMode="email"
          autoComplete="off"
          aria-label="받는 사람"
        />
        {!showCc && (
          <button type="button" data-mail-compose-cc-toggle onClick={() => setShowCc(true)} aria-label="참조 · 숨은참조" className="touch-target flex size-[36px] shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted">
            <HugeiconsIcon icon={ArrowDown01Icon} size={18} aria-hidden />
          </button>
        )}
      </div>
      {toFocused && <Suggestions list={people.contacts} field={d.to} onPick={(to) => updateDraft({ to })} />}
      {showCc && (
        <>
          <label className={row}>
            <span className={label}>참조</span>
            <input value={d.cc} onChange={(e) => updateDraft({ cc: e.target.value })} className={field} inputMode="email" autoComplete="off" aria-label="참조" />
          </label>
          <label className={row}>
            <span className={label}>숨은참조</span>
            <input value={d.bcc} onChange={(e) => updateDraft({ bcc: e.target.value })} className={field} inputMode="email" autoComplete="off" aria-label="숨은참조" />
          </label>
        </>
      )}
      {phone && people.from && (
        <div className={row}>
          <span className={label}>보낸 사람</span>
          <span data-mail-compose-from className="min-w-0 flex-1 truncate text-[15px]">
            {people.from}
          </span>
        </div>
      )}
      <label className={row}>
        <span className={cn(label, !phone && "sr-only")}>제목</span>
        <input value={d.subject} onChange={(e) => updateDraft({ subject: e.target.value })} className={field} placeholder={phone ? undefined : "제목"} aria-label="제목" />
      </label>
      <textarea
        ref={body}
        data-mail-compose-body
        value={d.text}
        onChange={(e) => updateDraft({ text: e.target.value })}
        aria-label="본문"
        className="min-h-[9rem] w-full flex-1 resize-none bg-transparent py-3 text-[15px] leading-relaxed outline-none"
      />
      {d.quote && (
        <div data-mail-compose-quote className="pb-2">
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => setShowQuote((v) => !v)} aria-label={showQuote ? "인용 접기" : "인용 보기"} aria-expanded={showQuote} className="glass flex h-6 items-center rounded-full px-2.5 text-[13px] leading-none text-muted-foreground">
              ···
            </button>
            {showQuote && (
              <button type="button" onClick={() => updateDraft({ quote: "" })} aria-label="인용 빼기" className="touch-target flex size-7 items-center justify-center rounded-full text-muted-foreground hover:bg-muted">
                <HugeiconsIcon icon={Cancel01Icon} size={13} aria-hidden />
              </button>
            )}
          </div>
          {showQuote && <pre className="mt-2 border-l-2 border-foreground/15 pl-3 font-sans text-[13px] leading-relaxed whitespace-pre-wrap text-muted-foreground">{d.quote}</pre>}
        </div>
      )}
      {(att.items.length > 0 || !!d.forwardFiles) && (
        <div className="flex flex-wrap items-center gap-1.5 py-2">
          <MailAttachChips att={att} />
          {!!d.forwardFiles && <span className="text-[12px] text-muted-foreground">원 메일 첨부 {d.forwardFiles}개 포함</span>}
        </div>
      )}
    </>
  )

  const ask = (
    <AnimatePresence>
      {(asking || s.pending) && (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 z-10 flex items-end justify-center bg-black/25 p-3 md:items-center">
          <div role="alertdialog" aria-label={s.pending ? "쓰던 메일" : "메일 닫기"} data-mail-compose-ask className="glass flex w-full max-w-[360px] flex-col gap-1 rounded-3xl p-2">
            <p className="px-3 pt-2 pb-1 text-[14.5px] font-semibold">{s.pending ? "쓰던 메일이 있습니다" : "이 메일을 어떻게 할까요?"}</p>
            {s.pending ? (
              <>
                <Button type="button" className="h-[44px] rounded-full" onClick={() => resolvePending(true)}>
                  임시 저장하고 새로 쓰기
                </Button>
                <Button type="button" variant="ghost" className="h-[44px] rounded-full" onClick={() => resolvePending(false)}>
                  계속 쓰기
                </Button>
              </>
            ) : (
              <>
                <Button type="button" className="h-[44px] rounded-full" onClick={() => closeCompose(true)}>
                  임시 저장
                </Button>
                <Button type="button" variant="ghost" className="h-[44px] rounded-full text-destructive" onClick={() => closeCompose(false)}>
                  버리기
                </Button>
                <Button type="button" variant="ghost" className="h-[44px] rounded-full" onClick={() => setAsking(false)}>
                  계속 쓰기
                </Button>
              </>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )

  if (phone) {
    // 시트는 보이는 영역(키보드 위)에 맞춘다 — 위 여백은 (데모 띠) + 상태 막대 + 8px
    const gap = "var(--demo-banner-height, 0px) + var(--safe-top, 0px) + 8px"
    const style = vv ? { top: `calc(${vv.top}px + ${gap})`, height: `calc(${vv.height}px - (${gap}))` } : { top: `calc(${gap})`, bottom: 0 }
    return (
      <>
        <motion.div aria-hidden initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[var(--z-banner)] bg-black/30" onClick={requestClose} />
        <motion.div
          role="dialog"
          aria-label={TITLE[d.kind]}
          data-mail-compose
          data-mail-compose-view="sheet"
          initial={{ y: "100%" }}
          animate={{ y: 0 }}
          exit={{ y: "100%" }}
          transition={{ type: "spring", damping: 34, stiffness: 380 }}
          drag="y"
          dragControls={drag}
          dragListener={false}
          dragConstraints={{ top: 0, bottom: 0 }}
          dragElastic={{ top: 0, bottom: 0.9 }}
          onDragEnd={(_, info) => {
            if (info.offset.y > 120 || info.velocity.y > 700) requestClose()
          }}
          style={style}
          className="glass fixed inset-x-0 z-[var(--z-banner)] flex flex-col overflow-hidden rounded-t-[28px] pb-[var(--safe-bottom)]"
        >
          <div data-mail-compose-handle onPointerDown={(e) => drag.start(e)} className="flex h-[20px] shrink-0 cursor-grab touch-none items-center justify-center select-none">
            <span className="h-1.5 w-10 rounded-full bg-foreground/20" />
          </div>
          <header onPointerDown={(e) => e.target === e.currentTarget && drag.start(e)} className="flex shrink-0 touch-none items-center gap-2 px-3 pb-1">
            <button type="button" onClick={requestClose} aria-label="닫기" className="glass flex size-[44px] shrink-0 items-center justify-center rounded-full">
              <HugeiconsIcon icon={Cancel01Icon} size={20} aria-hidden />
            </button>
            <h2 className="sr-only">{TITLE[d.kind]}</h2>
            <div className="glass ml-auto flex h-[44px] items-center rounded-full px-0.5">
              <button type="button" onClick={pick} aria-label="첨부" className="flex h-[44px] w-[42px] items-center justify-center rounded-full">
                <HugeiconsIcon icon={Attachment01Icon} size={20} aria-hidden />
              </button>
              <button
                type="button"
                data-mail-compose-send
                onClick={() => void send()}
                disabled={!ready}
                aria-label="보내기"
                className="flex h-[44px] w-[42px] items-center justify-center rounded-full text-primary transition-opacity disabled:opacity-35"
              >
                {sending ? <Spinner /> : <HugeiconsIcon icon={SentIcon} size={21} aria-hidden />}
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger render={<button type="button" aria-label="더보기" className="flex h-[44px] w-[42px] items-center justify-center rounded-full" />}>
                  <HugeiconsIcon icon={MoreHorizontalIcon} size={20} aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-40">
                  {!showCc && <DropdownMenuItem onClick={() => setShowCc(true)}>참조 · 숨은참조</DropdownMenuItem>}
                  <DropdownMenuItem onClick={() => closeCompose(true)}>임시 저장</DropdownMenuItem>
                  <DropdownMenuItem variant="destructive" onClick={() => closeCompose(false)}>
                    버리기
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </header>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-4">{fields}</div>
          {fileInputEl}
          {ask}
        </motion.div>
      </>
    )
  }

  const view = s.view
  const header = (
    <header
      onClick={view === "min" ? () => setComposeView("open") : undefined}
      className={cn("flex h-11 shrink-0 items-center gap-0.5 border-b border-foreground/10 pr-1.5 pl-4", view === "min" && "cursor-pointer border-b-0")}
    >
      <h2 className="min-w-0 flex-1 truncate text-[14px] font-semibold">{view === "min" && d.subject.trim() ? d.subject : TITLE[d.kind]}</h2>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          setComposeView(view === "min" ? "open" : "min")
        }}
        aria-label={view === "min" ? "펼치기" : "접기"}
        className="flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <HugeiconsIcon icon={view === "min" ? ArrowUp01Icon : MinusSignIcon} size={16} aria-hidden />
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          setComposeView(view === "max" ? "open" : "max")
        }}
        aria-label={view === "max" ? "작게" : "크게"}
        className="flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <HugeiconsIcon icon={view === "max" ? ArrowShrink02Icon : ArrowExpand01Icon} size={15} aria-hidden />
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          requestClose()
        }}
        aria-label="닫기"
        className="flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <HugeiconsIcon icon={Cancel01Icon} size={16} aria-hidden />
      </button>
    </header>
  )

  return (
    <>
      {view === "max" && <motion.div aria-hidden initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[var(--z-banner)] bg-black/25" onClick={() => setComposeView("open")} />}
      <motion.div
        role="dialog"
        aria-label={TITLE[d.kind]}
        data-mail-compose
        data-mail-compose-view={view}
        layout
        initial={{ opacity: 0, y: 24 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 24 }}
        transition={{ type: "spring", damping: 32, stiffness: 360 }}
        className={cn(
          "glass fixed z-[var(--z-banner)] flex flex-col overflow-hidden shadow-2xl",
          view === "max"
            ? "inset-0 m-auto h-[min(calc(var(--app-vh)*0.86),880px)] w-[min(1000px,calc(var(--app-vw)-48px))] rounded-3xl"
            : view === "min"
              ? "right-6 bottom-0 h-11 w-[320px] rounded-t-2xl"
              : "right-6 bottom-0 h-[min(calc(var(--app-vh)*0.7),calc(var(--app-vh)-24px))] w-[540px] max-w-[calc(var(--app-vw)-32px)] rounded-t-2xl",
        )}
      >
        {header}
        {view !== "min" && (
          <>
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4">{fields}</div>
            <footer className="flex shrink-0 items-center gap-1 px-3 py-2.5">
              <Button type="button" data-mail-compose-send onClick={() => void send()} disabled={!ready} className="h-9 rounded-full px-5">
                {sending ? <Spinner /> : "보내기"}
              </Button>
              <button type="button" onClick={pick} aria-label="첨부" className="flex size-9 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
                <HugeiconsIcon icon={Attachment01Icon} size={18} aria-hidden />
              </button>
              <button
                type="button"
                data-mail-compose-discard
                onClick={() => closeCompose(false)}
                aria-label="버리기"
                className="ml-auto flex size-9 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <HugeiconsIcon icon={Delete02Icon} size={18} aria-hidden />
              </button>
            </footer>
            {fileInputEl}
            {ask}
          </>
        )}
      </motion.div>
    </>
  )
}
