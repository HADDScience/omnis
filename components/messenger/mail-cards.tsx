"use client"

// 옴니스 대화의 메일 카드 두 가지(lib/agent/mail-tools.ts) — 연결하기 · 초안. 글래스 카드, 안내 문구 없이 값과 단추만.
// 보내기는 사람이 「보내기」 를 눌렀을 때만 — 서버가 카드의 초안을 다시 읽어 보낸다(app/api/agent/steps/[stepId]/mail-send).
import { useState } from "react"
import { toast } from "sonner"
import { HugeiconsIcon } from "@hugeicons/react"
import { Attachment01Icon, CheckmarkCircle02Icon, Mail01Icon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"
import type { AgentCard as Card } from "@/lib/agent/service"
import type { Addr } from "@/lib/mail/compose"
import { MAIL_RESUME_PARAM, mailConnectHref } from "@/lib/mail/connect-return"

const shell =
  "glass mt-3 ml-[38px] max-w-[min(34rem,calc(100%-38px))] overflow-hidden rounded-2xl text-foreground in-data-[messenger]:mt-4 in-data-[messenger]:ml-[50px] in-data-[messenger]:max-w-[min(36rem,calc(100%-50px))]"

const addrText = (list: Addr[]) => list.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(", ")

/** 연결하기 — 메일 탭 연결 단계로. 연결이 끝나면 지금 보던 대화로 돌아와 이어 간다(lib/mail/connect-return.ts) */
export function MailConnectCard({ card }: { card: Card }) {
  function go() {
    const here = new URL(window.location.href)
    here.searchParams.set(MAIL_RESUME_PARAM, card.id)
    window.location.assign(mailConnectHref(`${here.pathname}${here.search}`))
  }
  return (
    <section aria-label="웍스 메일 연결" data-mail-connect-card className={cn(shell, "flex items-center gap-3 px-4 py-3 in-data-[messenger]:px-[18px] in-data-[messenger]:py-[14px]")}>
      <span className="glass-pill flex size-9 shrink-0 items-center justify-center rounded-full in-data-[messenger]:size-11">
        <HugeiconsIcon icon={Mail01Icon} size={18} aria-hidden />
      </span>
      <span className="min-w-0 flex-1 text-[14px] font-semibold in-data-[messenger]:text-[16.5px]">웍스 메일</span>
      {card.canDecide !== false && (
        <Button size="sm" data-mail-connect-go className="touch-target rounded-full px-4 in-data-[messenger]:h-11 in-data-[messenger]:text-[15px]" onClick={go}>
          연결하기
        </Button>
      )}
    </section>
  )
}

/** 초안 — 받는 사람 · 참조 · 제목 · 첨부 · 본문, 「보내기」 */
export function MailDraftCard({ card }: { card: Card }) {
  const d = card.preview.mailDraft!
  const [sent, setSent] = useState(card.result === "sent")
  const [sending, setSending] = useState(false)
  const [open, setOpen] = useState(false)
  const long = d.text.length > 360 || d.text.split("\n").length > 8

  async function send() {
    setSending(true)
    try {
      const r = await fetch(`/api/agent/steps/${card.id}/mail-send`, { method: "POST" })
      const j = (await r.json().catch(() => ({}))) as { error?: string }
      if (r.ok || r.status === 409) setSent(true)
      else toast.error(j.error ?? "보내지 못했어요")
    } catch {
      toast.error("보내지 못했어요")
    } finally {
      setSending(false)
    }
  }

  const rows: [string, string][] = [
    ["받는 사람", addrText(d.to)],
    ...(d.cc.length ? ([["참조", addrText(d.cc)]] as [string, string][]) : []),
    ["제목", d.subject],
  ]
  return (
    <section aria-label={`메일 초안: ${d.subject}`} data-mail-draft-card={sent ? "sent" : "draft"} className={shell}>
      <dl className="divide-y divide-[var(--glass-edge)] text-[13px] in-data-[messenger]:text-[15px]">
        {rows.map(([k, v]) => (
          <div key={k} className="grid grid-cols-[5.5em_minmax(0,1fr)] gap-x-2 px-4 py-2 in-data-[messenger]:px-[18px] in-data-[messenger]:py-[11px]">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="min-w-0 break-keep font-medium [overflow-wrap:anywhere]" data-mail-draft-field={k}>
              {v}
            </dd>
          </div>
        ))}
        {d.files.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-4 py-2 in-data-[messenger]:px-[18px] in-data-[messenger]:py-[11px]" data-mail-draft-files>
            {d.files.map((f) => (
              <span key={f.id} className="glass-pill inline-flex max-w-full items-center gap-1 rounded-full px-2.5 py-1 text-[12px] in-data-[messenger]:text-[14px]">
                <HugeiconsIcon icon={Attachment01Icon} size={13} aria-hidden className="shrink-0" />
                <span className="truncate">{f.name}</span>
              </span>
            ))}
          </div>
        )}
        <div className="px-4 py-2.5 in-data-[messenger]:px-[18px] in-data-[messenger]:py-[13px]">
          <p
            data-mail-draft-body
            className={cn("whitespace-pre-wrap break-keep text-[13px] leading-[1.6] [overflow-wrap:anywhere] in-data-[messenger]:text-[15px]", long && !open && "line-clamp-[8]")}
          >
            {d.text}
          </p>
          {long && (
            <button type="button" className="mt-1 text-[12.5px] text-muted-foreground in-data-[messenger]:text-[14px]" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              {open ? "접기" : "펼치기"}
            </button>
          )}
        </div>
      </dl>
      <div className="flex items-center justify-end gap-2 border-t border-[var(--glass-edge)] px-3 py-2.5 in-data-[messenger]:px-[14px] in-data-[messenger]:py-[12px]">
        {sent ? (
          <span data-mail-draft-sent className="inline-flex items-center gap-1.5 text-[13px] font-medium text-emerald-700 dark:text-emerald-300 in-data-[messenger]:text-[15px]">
            <HugeiconsIcon icon={CheckmarkCircle02Icon} size={16} aria-hidden />
            보냄
          </span>
        ) : (
          card.canDecide !== false && (
            <Button size="sm" data-mail-draft-send className="touch-target rounded-full px-5 in-data-[messenger]:h-11 in-data-[messenger]:text-[15px]" disabled={sending} onClick={() => void send()}>
              {sending && <Spinner />}
              보내기
            </Button>
          )
        )}
      </div>
    </section>
  )
}
