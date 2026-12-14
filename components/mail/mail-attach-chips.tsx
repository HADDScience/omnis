"use client"

// 메일 첨부 칩 — 올리는 중이면 비율, 실패면 이유와 다시 시도. 새 메일 · 회신 · 전달이 같이 쓴다
import { HugeiconsIcon } from "@hugeicons/react"
import { Cancel01Icon, Refresh01Icon } from "@hugeicons/core-free-icons"
import { mbLabel } from "@/lib/mail/attach"
import { useLargePercent, type MailAttachItem, type MailAttachments } from "./use-mail-attachments"

function Chip({ item, onRemove, onRetry }: { item: MailAttachItem; onRemove: () => void; onRetry: () => void }) {
  const large = useLargePercent(item)
  const percent = large ?? item.percent
  const error = item.status === "error"
  return (
    <span
      data-mail-attach-chip={item.status}
      title={error ? item.error : undefined}
      className={`relative inline-flex max-w-full items-center gap-1 overflow-hidden rounded-full border py-1 pr-1 pl-2.5 text-[12px] ${error ? "border-destructive/40 bg-destructive/10 text-destructive" : "bg-background/70"}`}
    >
      {item.status === "uploading" && (
        <span aria-hidden className="absolute inset-y-0 left-0 bg-primary/10 transition-[width] duration-300" style={{ width: `${percent}%` }} />
      )}
      <span className="relative truncate">{item.name}</span>
      <span className="relative shrink-0 tabular-nums text-muted-foreground" data-mail-attach-progress>
        {item.status === "uploading" ? `${percent}%` : error ? "실패" : mbLabel(item.size)}
      </span>
      {error && (
        <button type="button" data-mail-attach-retry aria-label={`${item.name} 다시 올리기`} onClick={onRetry} className="relative flex size-5 items-center justify-center rounded-full hover:bg-muted">
          <HugeiconsIcon icon={Refresh01Icon} size={12} aria-hidden />
        </button>
      )}
      <button type="button" aria-label={`${item.name} 빼기`} onClick={onRemove} className="relative flex size-5 items-center justify-center rounded-full hover:bg-muted">
        <HugeiconsIcon icon={Cancel01Icon} size={12} aria-hidden />
      </button>
    </span>
  )
}

export function MailAttachChips({ att }: { att: MailAttachments }) {
  return (
    <>
      {att.items.map((item) => (
        <Chip key={item.key} item={item} onRemove={() => att.remove(item.key)} onRetry={() => att.retry(item.key)} />
      ))}
    </>
  )
}
