"use client"

import type { OmnisCommand } from "@/lib/omnis-commands"
import { cn } from "@/lib/utils"
import { AnimatePresence, MotionConfig, motion } from "motion/react"
import { POP, PRESS_SCALE, SPRING_SOFT } from "@/lib/motion-springs"

/**
 * 옴니스 입력창 위로 뜨는 / 명령 목록(lib/omnis-commands.ts) — 입력창의 overlay 자리에 그린다.
 * 유리 판 위에 명령(고정폭 글씨)과 기능 이름 한 줄. 눌러도 입력칸 포커스를 뺏지 않는다(폰 키보드가 그대로)
 */
export function OmnisCommandList({ items, active, onPick, onHover }: { items: OmnisCommand[]; active: number; onPick: (c: OmnisCommand) => void; onHover: (i: number) => void }) {
  // 팝업은 아래에서 살짝 떠오르고(스프링), 닫힐 때 흐려지며 내려간다. 목록이 줄면 판 높이가 layout 으로 이어서 바뀐다
  return (
    <MotionConfig reducedMotion="user" transition={SPRING_SOFT}>
    <AnimatePresence>
    {items.length > 0 && (
    <motion.div key="omnis-commands" {...POP} className="pointer-events-none absolute inset-x-0 bottom-full z-20 px-2.5 pb-2 in-data-[messenger]:px-3 in-data-[messenger]:sm:px-6 max-md:in-data-[messenger]:px-[10px]">
      <motion.div
        layout
        style={{ borderRadius: 22 }}
        role="listbox"
        id="omnis-command-list"
        aria-label="명령"
        data-omnis-commands
        className="glass pointer-events-auto mx-auto flex max-h-[min(52vh,420px)] w-full max-w-[760px] flex-col overflow-y-auto p-1.5"
      >
        {items.map((c, i) => (
          <motion.button
            key={c.key}
            layout="position"
            whileTap={{ scale: PRESS_SCALE }}
            type="button"
            role="option"
            id={`omnis-command-${c.key}`}
            aria-selected={i === active}
            data-command={c.key}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => onHover(i)}
            onClick={() => onPick(c)}
            className={cn(
              "flex min-h-[52px] flex-col items-start justify-center gap-0.5 rounded-2xl px-4 py-2 text-left transition-colors",
              i === active ? "bg-foreground/[0.07]" : "hover:bg-foreground/[0.04]",
            )}
          >
            <span className="font-mono text-[15.5px] font-medium text-primary">/{c.key}</span>
            <span className="text-[14px] text-muted-foreground">{c.label}</span>
          </motion.button>
        ))}
      </motion.div>
    </motion.div>
    )}
    </AnimatePresence>
    </MotionConfig>
  )
}
