"use client"

// 메일 목록의 임시보관함 — 웍스 IMAP 임시보관함을 그대로 보여 준다(lib/mail/imap-draft.ts). 누르면 작성 패널로 다시 열고,
// 휴지통을 누르면 곧바로 지운다(토스트의 「실행취소」 가 되살린다)
import { useCallback, useEffect, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Attachment01Icon, Delete02Icon } from "@hugeicons/core-free-icons"
import { toast } from "sonner"
import { apiUrl } from "@/lib/base-path"
import type { DraftSummary } from "@/lib/mail/imap-draft"
import { deleteDraftWithUndo, goneDrafts, MAIL_DRAFTS_EVENT, openSavedDraft } from "./compose-store"

export function useMailDrafts(enabled: boolean) {
  const [drafts, setDrafts] = useState<DraftSummary[] | null>(null)
  const load = useCallback(async () => {
    const r = await fetch(apiUrl("/api/mail/drafts"), { cache: "no-store" }).catch(() => null)
    const j = r?.ok ? ((await r.json().catch(() => null)) as { drafts?: DraftSummary[] } | null) : null
    if (j?.drafts) setDrafts(j.drafts.filter((d) => !goneDrafts.has(d.uid)))
  }, [])
  useEffect(() => {
    if (!enabled) return
    const reload = () => void load()
    reload()
    window.addEventListener(MAIL_DRAFTS_EVENT, reload)
    return () => window.removeEventListener(MAIL_DRAFTS_EVENT, reload)
  }, [enabled, load])
  return { drafts, setDrafts }
}

export function MailDraftRows({ drafts, onRemove, when }: { drafts: DraftSummary[]; onRemove: (uid: number) => void; when: (iso: string) => string }) {
  if (!drafts.length) return <p className="px-4 py-16 text-center text-[14px] text-muted-foreground">임시보관 메일이 없습니다</p>
  return drafts.map((t) => (
    <div key={t.uid} data-mail-draft-row={t.uid} className="group relative flex items-stretch border-b border-border/50 transition-colors hover:bg-muted/50">
      <button
        type="button"
        onClick={async () => {
          if (!(await openSavedDraft(t.uid))) toast.error("임시보관 메일을 열지 못했습니다")
        }}
        className="flex min-w-0 flex-1 flex-col gap-0.5 py-3 pl-4 text-left"
      >
        <div className="flex items-baseline gap-2">
          <span className="shrink-0 text-[12.5px] font-semibold text-destructive">임시보관</span>
          <span className="min-w-0 flex-1 truncate text-[14.5px] font-medium">{t.to.join(", ")}</span>
          <span className="shrink-0 text-[12px] text-muted-foreground tabular-nums">{when(t.date)}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-[13.5px]">{t.subject.trim() || "(제목 없음)"}</span>
          {t.attachments > 0 && <HugeiconsIcon icon={Attachment01Icon} size={13} aria-label="첨부 있음" className="shrink-0 text-muted-foreground" />}
        </div>
        {t.preview && <p className="truncate text-[12.5px] text-muted-foreground">{t.preview}</p>}
      </button>
      <button
        type="button"
        data-mail-draft-delete
        onClick={() => void deleteDraftWithUndo(t.uid, () => onRemove(t.uid))}
        aria-label="삭제"
        className="flex w-[48px] shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
      >
        <HugeiconsIcon icon={Delete02Icon} size={18} aria-hidden />
      </button>
    </div>
  ))
}
