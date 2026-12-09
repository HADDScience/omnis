"use client"

import type { ComponentProps, ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Cancel01Icon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import { useMediaQuery } from "@/hooks/use-media-query"
import { PHONE_TOUCH_QUERY } from "@/lib/keyboard-viewport"
import { cn } from "@/lib/utils"

/**
 * 한 단계씩 묻는 채팅 시트의 공통 틀 — 회의록(meeting-note-sheet) · 업무 지시(task-form-sheet)가 같이 쓴다.
 * PC 는 가운데 창, 터치 폰은 ＋ 시트(composer-plus-sheet)와 같은 아래 서랍. 유리는 바깥 판(크롬)에만 두고, 칸이 놓인 속(StepSheetBody)은 불투명이다.
 * 단계 자체는 CRM 의 Step(components/crm/step.tsx)을 그대로 쓴다 — 마친 단계는 Folded 한 줄로 접고, 다음 · 건너뛰기 단추는 여기 것을 쓴다.
 */
export function StepSheet({
  open,
  onOpenChange,
  title,
  marker,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  /** 시트 바깥 판에 붙는 data- 속성 이름(시험이 시트를 찾는다) — 예: "data-meeting-sheet" */
  marker: `data-${string}`
  children: (opts: { phone: boolean }) => ReactNode
}) {
  const phone = useMediaQuery(PHONE_TOUCH_QUERY)
  const mark = { [marker]: true }
  if (phone) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange} repositionInputs={false} noBodyStyles>
        <DrawerContent
          {...mark}
          aria-describedby={undefined}
          overlayClassName="bg-black/40 supports-backdrop-filter:backdrop-blur-none"
          className="glass max-h-[92dvh] pb-[var(--safe-bottom)] pl-[var(--safe-left)] pr-[var(--safe-right)]"
        >
          <DrawerTitle className="px-4 pt-2 pb-1 text-[16px] font-semibold">{title}</DrawerTitle>
          {children({ phone })}
        </DrawerContent>
      </Drawer>
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        {...mark}
        aria-describedby={undefined}
        className="glass flex max-h-[88vh] w-[calc(var(--app-vw,100vw)-1.5rem)] max-w-lg flex-col gap-0 overflow-hidden rounded-2xl p-0"
      >
        <DialogTitle className="px-5 pt-4 pb-2 text-[16px] font-semibold">{title}</DialogTitle>
        {children({ phone })}
      </DialogContent>
    </Dialog>
  )
}

/** 시트의 속 — 불투명 바탕. 단계들이 세로로 쌓인다 */
export function StepSheetBody({ children, bodyRef, ...rest }: { children: ReactNode; bodyRef?: React.Ref<HTMLDivElement> } & ComponentProps<"div">) {
  return (
    <div ref={bodyRef} className="mx-2 min-h-0 flex-1 overflow-x-hidden overflow-y-auto rounded-xl bg-background px-3.5 py-4" {...rest}>
      <div className="flex min-w-0 flex-col gap-5">{children}</div>
    </div>
  )
}

/** 시트의 아래 단추 줄 — 크롬(유리) 위에 놓인다 */
export function StepSheetFooter({ children }: { children: ReactNode }) {
  return <div className="flex items-center justify-end gap-2 px-4 py-3">{children}</div>
}

/** 마친 단계 — 한 줄로 접혀 남는다. 누르면 다시 펼친다 */
export function Folded({ n, label, text, onOpen }: { n: number; label: string; text: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      data-step-folded={n}
      onClick={onOpen}
      className="-mx-1 flex min-h-[44px] items-center gap-2 rounded-lg px-1 py-1 text-left transition-colors hover:bg-muted/50"
    >
      <span className="shrink-0 text-[12px] font-medium text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 truncate text-[13.5px]">{text}</span>
    </button>
  )
}

/**
 * 다음 — 손가락으로 누르기 넉넉하게 44px 높이(폰은 글자 크기 기준이 13px 이라 rem 이 아니라 px 로 준다).
 * 폰 폭에서는 가로 꽉 차는 주 단추, 넓은 화면에서는 오른쪽
 */
export function NextButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <Button type="button" data-step-next className="mt-1 h-[44px] w-full text-[15px] sm:w-auto sm:min-w-28 sm:self-end" disabled={disabled} onClick={onClick}>
      다음
    </Button>
  )
}

/** 라벨 옆 「건너뛰기」 — CRM recipient-steps 와 같은 자리 · 모양 */
export function SkipButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" data-step-skip onClick={onClick} className="-my-2 px-1 py-2 underline underline-offset-2 hover:text-foreground">
      건너뛰기
    </button>
  )
}

export function Pill({ pressed, small, children, className, ...rest }: { pressed: boolean; small?: boolean; children: ReactNode } & Omit<ComponentProps<"button">, "type">) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={cn(
        "rounded-full border text-left transition-colors",
        small ? "px-3 py-1 text-[13px]" : "min-h-[44px] px-3.5 py-2 text-[14px] font-medium",
        pressed ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted/60",
        className
      )}
      {...rest}
    >
      {children}
    </button>
  )
}

export function Chip({ children, onRemove, removeLabel, ...rest }: { children: ReactNode; onRemove: () => void; removeLabel: string } & ComponentProps<"span">) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border bg-muted/40 py-0.5 pr-0.5 pl-2.5 text-[12.5px]" {...rest}>
      {children}
      <button type="button" aria-label={removeLabel} onClick={onRemove} className="rounded-full p-1 hover:bg-muted">
        <HugeiconsIcon icon={Cancel01Icon} size={11} />
      </button>
    </span>
  )
}
