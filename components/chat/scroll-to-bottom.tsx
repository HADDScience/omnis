"use client"

import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowDown01Icon } from "@hugeicons/core-free-icons"
import { SPRING_SOFT } from "@/lib/motion-springs"
import { unseenLabel } from "@/lib/chat-follow"
import { cn } from "@/lib/utils"

/**
 * 맨 아래로 — 전사 · 사람 방(message-list), 업무 스레드(task-sidebar), 옴니스 방이 같이 쓰는 원형 유리 단추.
 * 맨 아래에서 떨어져 있을 때 입력창 위 가운데에 뜨고, 떨어져 있는 동안 붙은 글이 있으면 숫자 배지를 단다(Claude 앱처럼).
 * 나타날 때 투명도 + 크기 0.9→1 을 SPRING_SOFT 로. 움직임 줄이기에서는 투명도만 바뀐다.
 * 위치는 부모(relative)가 정한다 — 폰 메신저는 떠 있는 입력창 높이(--room-bottom-h) 위에 둔다.
 */
export function ScrollToBottom({
  show,
  count = 0,
  onClick,
  className,
}: {
  show: boolean
  /** 떨어져 있는 동안 붙은 글 수 — 0 이면 배지 없음 */
  count?: number
  onClick: () => void
  className?: string
}) {
  const reduce = useReducedMotion()
  const label = count > 0 ? `${unseenLabel(count)} — 맨 아래로` : "맨 아래로"
  return (
    <div
      className={cn(
        "pointer-events-none absolute bottom-3 left-1/2 z-[3] -translate-x-1/2 max-md:in-data-[messenger]:bottom-[calc(var(--room-bottom-h,0px)+12px)]",
        className,
      )}
    >
      {/* 위로 올려 읽는 중에 붙은 글 — 화면 읽기 도구에는 수로 알린다(단추는 그대로 조용히) */}
      <span className="sr-only" aria-live="polite">
        {count > 0 ? unseenLabel(count) : ""}
      </span>
      <AnimatePresence>
        {show && (
          <motion.button
            type="button"
            data-scroll-bottom
            aria-label={label}
            title="맨 아래로"
            onClick={onClick}
            initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1, transition: reduce ? { duration: 0.12 } : { ...SPRING_SOFT, opacity: { duration: 0.12 } } }}
            exit={reduce ? { opacity: 0, transition: { duration: 0.1 } } : { opacity: 0, scale: 0.9, transition: { duration: 0.12 } }}
            className="glass pointer-events-auto relative flex size-11 items-center justify-center rounded-full text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <HugeiconsIcon icon={ArrowDown01Icon} size={20} aria-hidden />
            <AnimatePresence>
              {count > 0 && (
                <motion.span
                  key="badge"
                  aria-hidden
                  initial={reduce ? { opacity: 0 } : { scale: 0 }}
                  animate={reduce ? { opacity: 1 } : { scale: 1, transition: SPRING_SOFT }}
                  exit={{ opacity: 0, transition: { duration: 0.1 } }}
                  className="absolute -top-1 -right-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-primary px-[5px] text-[11px] font-bold tabular-nums text-primary-foreground"
                >
                  {count > 99 ? "99+" : count}
                </motion.span>
              )}
            </AnimatePresence>
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  )
}
