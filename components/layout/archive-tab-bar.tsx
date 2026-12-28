"use client"

import { startTransition, useEffect, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { HugeiconsIcon } from "@hugeicons/react"
import { UnfoldMoreIcon } from "@hugeicons/core-free-icons"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react"
import { LinkPendingMark } from "@/components/ui/pending-link"
import { POP, PRESS_SCALE, SHEET_STYLE, SPRING_SOFT, SWAP } from "@/lib/motion-springs"
import { tapHaptic } from "@/lib/haptics"
import { cn } from "@/lib/utils"
import { ARCHIVE_ITEMS, archiveItem, displaySlots, replaceSlot, sheetChoices, type ArchiveKey } from "@/lib/archive-tabs"

/**
 * 폰 아래 막대가 아카이브로 들어갔을 때의 칸들(토스 증권 탭처럼 같은 막대가 모양을 바꾼다 — floating-nav.tsx).
 * 칸은 사람마다 고른 하위 탭(hooks/use-archive-slots.ts). 지금 탭에는 ^v(펼쳐 고르기) 표시를 달고,
 * 어느 칸이든 지금 탭이면 한 번 더 누를 때 막대에 없는 탭을 고르는 시트가 올라온다 — 고르면 그 칸만 바뀌고 그 화면으로 간다.
 *
 * 누르는 순간 반응한다: 막대 칸 · 알약 · ^v 는 누른 탭(pressed)을 기준으로 바로 바뀌고, 이동은 같은 순간 transition 으로 시작한다.
 * 화면이 도착하기를 기다렸다 바꾸면(예전) 그 사이 지금 탭이 마지막 칸에 잠시 끼어들어 「마지막 칸만 바뀐다 · 멈춰 있다」 로 보였다.
 */
const MotionLink = motion.create(Link)

export function ArchiveTabs({
  slots,
  keys,
  active: rawActive,
  onSave,
}: {
  slots: ArchiveKey[]
  /** 이 사람이 볼 수 있는 하위 탭(lib/archive-tabs.ts archiveKeysFor) — 시트 · 미리 받기도 이 안에서만 */
  keys: ArchiveKey[]
  /** 지금 화면의 하위 탭(누른 직후면 누른 탭) */
  active: ArchiveKey | null
  onSave: (next: ArchiveKey[]) => void
}) {
  const router = useRouter()
  const reduce = useReducedMotion()
  // 볼 수 없는 탭의 주소로 바로 들어왔으면(채용 담당이 아닌데 지원서함 주소) 막대에 끼워 보이지 않는다
  const active = rawActive && keys.includes(rawActive) ? rawActive : null
  const [pressed, setPressed] = useState<ArchiveKey | null>(null)
  // 도착하면(지금 탭이 바뀌면) 누른 표시를 내려놓는다
  const [seen, setSeen] = useState(active)
  if (seen !== active) {
    setSeen(active)
    setPressed(null)
  }
  const [sheet, setSheet] = useState(false)
  // 누른 탭이 곧 지금 탭이다 — 화면 도착을 기다리지 않는다
  const current = pressed ?? active
  const shown = displaySlots(slots, current)

  // 막대 칸과 시트 후보의 화면을 미리 불러 둔다(운영 빌드에서. dev 는 Next 가 미리 불러오기를 하지 않는다)
  useEffect(() => {
    for (const item of ARCHIVE_ITEMS) if (keys.includes(item.key)) router.prefetch(item.href)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 탭 목록이 바뀔 때만(배열은 그릴 때마다 새로 온다)
  }, [router, keys.join(",")])

  function pick(key: ArchiveKey) {
    // 한 번에: 칸 바꾸기(저장은 뒤에서) · 알약 · ^v 옮기기 · 시트 닫기 시작 — 그리고 같은 순간 이동을 시작한다
    onSave(replaceSlot(slots, current, key))
    setPressed(key)
    setSheet(false)
    tapHaptic()
    startTransition(() => router.push(archiveItem(key).href))
  }

  return (
    <>
      {/* 칸이 바뀌면(시트에서 고름) 새 칸은 흐려졌다 맑아지며 들어오고, 옆 칸은 layout 스프링으로 자리를 잡는다 */}
      <AnimatePresence initial={false} mode="popLayout">
      {shown.map((key) => {
        const item = archiveItem(key)
        const on = key === current
        return (
          <ArchiveSlot
            key={key}
            slot={key}
            href={item.href}
            label={item.label}
            on={on}
            isCurrent={key === current}
            onTap={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
              if (key === current) {
                // 지금 탭을 다시 누르면 고르기 시트
                e.preventDefault()
                setSheet(true)
                return
              }
              tapHaptic()
              setPressed(key)
            }}
          />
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
            {sheetChoices(shown, keys).map((key) => (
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

/**
 * 막대 칸 하나. 바뀌어 나가는 칸(AnimatePresence 의 exit 중)은 흐려지며 잠시 남지만 더는 탭이 아니다 —
 * data-archive-tab · 링크 역할을 떼고 누를 수 없게 한다(느린 기기에서 나가는 칸이 막대 칸으로 세어졌다, CI 2026-12-02)
 */
function ArchiveSlot({
  slot,
  href,
  label,
  on,
  isCurrent,
  onTap,
}: {
  slot: ArchiveKey
  href: string
  label: string
  on: boolean
  isCurrent: boolean
  onTap: (e: React.MouseEvent<HTMLAnchorElement>) => void
}) {
  const present = useIsPresent()
  return (
    <MotionLink
      layout
      {...SWAP}
      whileTap={present ? { scale: PRESS_SCALE } : undefined}
      href={href}
      data-archive-tab={present ? slot : undefined}
      aria-hidden={present ? undefined : true}
      tabIndex={present ? undefined : -1}
      aria-current={present && isCurrent ? "page" : undefined}
      aria-haspopup={present && isCurrent ? "dialog" : undefined}
      onClick={(e) => (present ? onTap(e) : e.preventDefault())}
      className={cn(
        "touch-target relative z-[1] flex min-w-0 flex-1 items-center justify-center gap-0.5 rounded-[20px] px-1.5 text-[13px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        on ? "font-semibold text-foreground" : "text-muted-foreground",
        !present && "pointer-events-none"
      )}
    >
      {on && present && <NavPill />}
      <span className="min-w-0 truncate">{label}</span>
      <AnimatePresence initial={false}>
        {isCurrent && present && (
          <motion.span key="unfold" {...SWAP} className="flex shrink-0">
            <HugeiconsIcon icon={UnfoldMoreIcon} size={13} aria-hidden data-archive-unfold className="opacity-70" />
          </motion.span>
        )}
      </AnimatePresence>
      <LinkPendingMark />
    </MotionLink>
  )
}
