"use client"

import { newSendId, postMail } from "@/lib/mail/send-client"
import { SendError } from "./send-error"
import { MailAttachChips } from "./mail-attach-chips"
import { useMailAttachments } from "./use-mail-attachments"

import { useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowLeft01Icon, Attachment01Icon, Cancel01Icon } from "@hugeicons/core-free-icons"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"

const FIELD = "h-10 w-full min-w-0 bg-transparent text-[14.5px] outline-none placeholder:text-muted-foreground"

/** 새 메일 — 받는 사람 · 참조 · 제목 · 본문 · 첨부. 보내기를 눌렀을 때만 보낸다 */
export function MailCompose({ onBack, onSent }: { onBack: () => void; onSent: (threadId: string | null) => void }) {
  const [to, setTo] = useState("")
  const [cc, setCc] = useState("")
  const [subject, setSubject] = useState("")
  const [text, setText] = useState("")
  const att = useMailAttachments()
  const [sending, setSending] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const ready = to.trim() && subject.trim() && !sending && !att.uploading && !att.failed

  const [sendId, setSendId] = useState(newSendId)
  const [sendError, setSendError] = useState<string | null>(null)

  async function send() {
    if (!ready) return
    setSending(true)
    setSendError(null)
    try {
      const form = new FormData()
      form.set("kind", "new")
      form.set("to", to)
      form.set("cc", cc)
      form.set("subject", subject)
      form.set("text", text)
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

  const row = "flex items-center gap-3 border-b px-1"
  return (
    <div data-mail-compose className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center gap-1 border-b px-2 py-2 md:px-4">
        <button type="button" onClick={onBack} aria-label="닫기" className="touch-target flex size-10 shrink-0 items-center justify-center rounded-full hover:bg-muted">
          <HugeiconsIcon icon={ArrowLeft01Icon} size={22} aria-hidden className="md:hidden" />
          <HugeiconsIcon icon={Cancel01Icon} size={20} aria-hidden className="max-md:hidden" />
        </button>
        <h2 className="min-w-0 flex-1 truncate px-1 text-[16px] font-bold">새 메일</h2>
        <Button type="button" data-mail-compose-send onClick={() => void send()} disabled={!ready} className="h-9 rounded-full px-5">
          {sending ? <Spinner /> : "보내기"}
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2 md:px-6">
        {sendError && (
          <div className="mx-auto mb-2 max-w-[860px]">
            <SendError error={sendError} onRetry={() => void send()} disabled={sending} />
          </div>
        )}
        <div className="glass mx-auto flex max-w-[860px] flex-col rounded-3xl px-4 py-2">
          <label className={row}>
            <span className="w-14 shrink-0 text-[13px] text-muted-foreground">받는 사람</span>
            <input value={to} onChange={(e) => setTo(e.target.value)} className={FIELD} inputMode="email" autoComplete="off" aria-label="받는 사람" />
          </label>
          <label className={row}>
            <span className="w-14 shrink-0 text-[13px] text-muted-foreground">참조</span>
            <input value={cc} onChange={(e) => setCc(e.target.value)} className={FIELD} inputMode="email" autoComplete="off" aria-label="참조" />
          </label>
          <label className={row}>
            <span className="w-14 shrink-0 text-[13px] text-muted-foreground">제목</span>
            <input value={subject} onChange={(e) => setSubject(e.target.value)} className={FIELD} aria-label="제목" />
          </label>
          <textarea value={text} onChange={(e) => setText(e.target.value)} aria-label="본문" className="min-h-[40vh] w-full resize-y bg-transparent px-1 py-3 text-[14.5px] leading-relaxed outline-none" />
          <div className="flex flex-wrap items-center gap-1.5 border-t px-1 py-2">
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
            <MailAttachChips att={att} />
          </div>
        </div>
      </div>
    </div>
  )
}
