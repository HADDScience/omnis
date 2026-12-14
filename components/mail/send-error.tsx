"use client"

/** 보내기 실패 줄 — 이유와 다시 시도. 다시 시도는 같은 보내기 번호로 보내 한 번만 나간다 */
export function SendError({ error, onRetry, disabled }: { error: string; onRetry: () => void; disabled?: boolean }) {
  return (
    <div role="alert" data-mail-send-error className="flex items-center gap-2 rounded-xl bg-destructive/10 px-3 py-2 text-[13px] text-destructive">
      <span className="min-w-0 flex-1">{error}</span>
      <button type="button" data-mail-send-retry onClick={onRetry} disabled={disabled} className="h-[36px] shrink-0 rounded-full bg-background/80 px-3.5 text-[13px] font-semibold text-foreground disabled:opacity-50">
        다시 시도
      </button>
    </div>
  )
}
