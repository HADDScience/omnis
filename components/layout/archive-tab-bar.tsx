"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { flushSync } from "react-dom"
import { HugeiconsIcon } from "@hugeicons/react"
import { UnfoldMoreIcon } from "@hugeicons/core-free-icons"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { LinkPendingMark } from "@/components/ui/pending-link"
import { POP, PRESS_SCALE, SHEET_STYLE, SPRING_SOFT, SWAP } from "@/lib/motion-springs"
import { tapHaptic } from "@/lib/haptics"
import { cn } from "@/lib/utils"
import { archiveItem, displaySlots, replaceSlot, sheetChoices, type ArchiveKey } from "@/lib/archive-tabs"

/**
 * 폰 아래 막대가 아카이브로 들어갔을 때의 칸들(토스 증권 탭처럼 같은 막대가 모양을 바꾼다 — floating-nav.tsx).
 * 칸은 사람마다 고른 하위 탭(hooks/use-archive-slots.ts). 지금 탭에는 ^v(펼쳐 고르기) 표시를 달고,
 * 지금 탭을 한 번 더 누르면 막대에 없는 탭을 고르는 시트가 올라온다 — 고르면 그 칸이 바뀌고 그 화면으로 간다.
 */
const MotionLink = motion.create(Link)

export function ArchiveTabs({
  slots,
  active,
  onSave,
}: {
  slots: ArchiveKey[]
  /** 지금 화면의 하위 탭(누른 직후면 누른 탭) */
  active: ArchiveKey | null
  onSave: (next: ArchiveKey[]) => void
}) {
  const router = useRouter()
  const reduce = useReducedMotion()
  const [pressed, setPressed] = useState<ArchiveKey | null>(null)
  // 도착하면(지금 탭이 바뀌면) 누른 표시를 내려놓는다
  const [seen, setSeen] = useState(active)
  if (seen !== active) {
    setSeen(active)
    setPressed(null)
  }
  const [sheet, setSheet] = useState(false)
  const shown = displaySlots(slots, active)
  const current = pressed ?? active

  function pick(key: ArchiveKey) {
    onSave(replaceSlot(slots, active, key))
    flushSync(() => setSheet(false))
    setPressed(key)
    router.push(archiveItem(key).href)
  }

  return (
    <>
      {/* 칸이 바뀌면(시트에서 고름) 새 칸은 흐려졌다 맑아지며 들어오고, 옆 칸은 layout 스프링으로 자리를 잡는다 */}
      <AnimatePresence initial={false} mode="popLayout">
      {shown.map((key) => {
        const item = archiveItem(key)
        const on = key === current
        return (
          <MotionLink
            key={key}
            layout
            {...SWAP}
            whileTap={{ scale: PRESS_SCALE }}
            href={item.href}
            data-archive-tab={key}
            aria-current={key === active ? "page" : undefined}
            aria-haspopup={key === active ? "dialog" : undefined}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
              if (key === active) {
                // 지금 탭을 다시 누르면 고르기 시트
                e.preventDefault()
                setSheet(true)
                return
              }
              tapHaptic()
              setPressed(key)
            }}
            className={cn(
              "touch-target relative z-[1] flex min-w-0 flex-1 items-center justify-center gap-0.5 rounded-[20px] px-1.5 text-[13px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
              on ? "font-semibold text-foreground" : "text-muted-foreground",
            )}
          >
            {on && <NavPill />}
            <span className="min-w-0 truncate">{item.label}</span>
            <AnimatePresence initial={false}>
              {key === active && (
                <motion.span key="unfold" {...SWAP} className="flex shrink-0">
                  <HugeiconsIcon icon={UnfoldMoreIcon} size={13} aria-hidden data-archive-unfold className="opacity-70" />
                </motion.span>
              )}
            </AnimatePresence>
            <LinkPendingMark />
          </MotionLink>
        )
      })}
      </AnimatePresence>
      <Drawer open={sheet} onOpenChange={setSheet} repositionInputs={false} noBodyStyles>
        <DrawerContent
          data-archive-sheet
          aria-describedby={undefined}
          overlayClassName="bg-black/40 supports-backdrop-filter:backdrop-blur-none"
          onCloseAutoFocus={(e) => e.preventDefault()}
          style={reduce ? undefined : SHEET_STYLE}
          className="mx-auto pb-[calc(var(--safe-bottom)+16px)] pl-[var(--safe-left)] pr-[var(--safe-right)] md:max-w-[520px] md:rounded-t-2xl"
        >
          <DrawerTitle className="pt-3 text-center text-[17px] font-semibold">아카이브</DrawerTitle>
          <motion.div {...POP} transition={SPRING_SOFT} className="flex flex-col gap-1.5 px-4 pt-4">
            {sheetChoices(shown).map((key) => (
              <motion.button
                key={key}
                type="button"
                whileTap={{ scale: PRESS_SCALE }}
                data-archive-choice={key}
                onClick={() => pick(key)}
                className="flex min-h-[52px] items-center rounded-2xl bg-muted/50 px-4 text-left text-[16px] active:bg-muted"
              >
                {archiveItem(key).label}
              </motion.button>
            ))}
          </motion.div>
        </DrawerContent>
      </Drawer>
    </>
  )
}

/** 폰 막대의 지금 탭 알약 — 홈 탭 줄과 아카이브 막대가 같은 layoutId 를 써서, 막대가 바뀔 때도 알약이 미끄러져 옮겨 간다 */
export function NavPill() {
  return (
    <motion.span
      layoutId="nav-pill"
      aria-hidden
      style={{ borderRadius: 20 }}
      className="glass-pill pointer-events-none absolute inset-0 -z-[1]"
    />
  )
}
