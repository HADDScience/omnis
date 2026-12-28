"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { MotionConfig, Reorder } from "motion/react"
import { HugeiconsIcon } from "@hugeicons/react"
import { MoreHorizontalIcon, PinIcon, PinOffIcon } from "@hugeicons/core-free-icons"
import { LinkPendingMark } from "@/components/ui/pending-link"
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu"
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"
import { PRESS_SCALE, SPRING } from "@/lib/motion-springs"
import { ARCHIVE_ITEMS, archiveItem, pcTabs, togglePin, type ArchiveKey } from "@/lib/archive-tabs"
import { usePinnedArchiveTabs } from "@/hooks/use-archive-slots"

/**
 * 아카이브 탭 안에서 화면을 오간다 — 회사가 가진 것(지식·국가과제·인증·파일·권리·거래처)을 한 탭에 모았다.
 * 각 화면은 원래 경로 그대로고, 이 띠는 HADD DB(/omnis)와 CRM(/crm) 레이아웃이 함께 얹는다.
 *
 * PC 띠는 그 사람이 볼 수 있는 탭을 모두 보인다(지원서함은 채용 담당에게만). 폰 막대와 같은 「고정한 탭」(hooks/use-archive-slots.ts — 서버의 사람별 설정)을
 * 같은 순서로 앞에 두고, 나머지는 옅게 뒤에 둔다. 고정한 탭은 끌어 순서를 바꾸고, 우클릭 · 끝의 작은 메뉴로 고정 / 고정 해제 한다.
 * 바꾸면 폰 막대에도 그대로 간다(폰은 앞에서부터 칸 수만큼).
 */
export function ArchiveNav() {
  const pathname = usePathname()
  const { pinned, keys, save } = usePinnedArchiveTabs()
  // 끄는 동안의 순서 — 놓으면 저장한다. 저장값이 바뀌면(다른 기기 · 폰 막대) 따라간다
  const [order, setOrder] = useState<ArchiveKey[]>(pinned)
  const pinnedKey = pinned.join(",")
  useEffect(() => setOrder(pinnedKey ? (pinnedKey.split(",") as ArchiveKey[]) : []), [pinnedKey])
  // 끈 뒤에 따라오는 클릭은 이동이 아니다
  const dragged = useRef(false)

  const tabs = pcTabs(order, keys)
  const unpinned = tabs.filter((t) => !t.pinned)

  return (
    <MotionConfig reducedMotion="user" transition={SPRING}>
      <nav
        aria-label="아카이브"
        data-archive-strip
        // 폰에서는 그리지 않는다 — 아래 떠 있는 막대가 아카이브에 들어가면 하위 탭 막대로 바뀐다(floating-nav.tsx · archive-tab-bar.tsx)
        className="flex shrink-0 items-center [scrollbar-width:none] gap-1 overflow-x-auto border-b bg-background px-3 max-md:hidden"
      >
        <Reorder.Group as="div" axis="x" values={order} onReorder={setOrder} className="flex shrink-0 items-center gap-1">
          {order.map((key) => (
            <Reorder.Item
              key={key}
              value={key}
              as="div"
              data-archive-pinned={key}
              whileDrag={{ scale: PRESS_SCALE, zIndex: 1 }}
              onDragStart={() => (dragged.current = true)}
              onDragEnd={() => {
                void save(order)
                setTimeout(() => (dragged.current = false), 0)
              }}
              className="shrink-0 cursor-grab active:cursor-grabbing"
            >
              <StripTab
                k={key}
                pinned
                active={archiveItem(key).isActive(pathname)}
                onTogglePin={() => void save(togglePin(order, key))}
                blockClick={() => dragged.current}
              />
            </Reorder.Item>
          ))}
        </Reorder.Group>
        {unpinned.map((t) => (
          <StripTab
            key={t.key}
            k={t.key}
            pinned={false}
            active={archiveItem(t.key).isActive(pathname)}
            onTogglePin={() => void save(togglePin(order, t.key))}
            blockClick={() => false}
          />
        ))}
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label="고정한 탭"
            data-archive-pin-menu
            className="glass-pill touch-target ml-auto inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:text-foreground"
          >
            <HugeiconsIcon icon={MoreHorizontalIcon} size={15} aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            {ARCHIVE_ITEMS.filter((item) => keys.includes(item.key)).map((item) => (
              <DropdownMenuCheckboxItem
                key={item.key}
                checked={order.includes(item.key)}
                onCheckedChange={() => void save(togglePin(order, item.key))}
                data-archive-pin-option={item.key}
                className="text-[13px]"
              >
                {item.label}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </nav>
    </MotionConfig>
  )
}

/** 띠의 탭 하나 — 우클릭하면 고정 / 고정 해제. 고정하지 않은 탭은 옅게 */
function StripTab({
  k,
  pinned,
  active,
  onTogglePin,
  blockClick,
}: {
  k: ArchiveKey
  pinned: boolean
  active: boolean
  onTogglePin: () => void
  blockClick: () => boolean
}) {
  const item = archiveItem(k)
  return (
    <ContextMenu>
      <ContextMenuTrigger className="flex">
        <Link
          href={item.href}
          aria-current={active ? "page" : undefined}
          data-archive-strip-tab={k}
          data-pinned={pinned ? "" : undefined}
          draggable={false}
          onClick={(e) => {
            if (blockClick()) e.preventDefault()
          }}
          className={cn(
            "touch-target inline-flex shrink-0 select-none items-center gap-1 border-b-2 px-3 py-2 text-[12.5px] transition-colors",
            "has-data-[pending]:bg-muted has-data-[pending]:text-foreground",
            active
              ? "border-primary font-semibold text-foreground"
              : pinned
                ? "border-transparent text-muted-foreground hover:text-foreground"
                : "border-transparent text-muted-foreground/50 hover:text-muted-foreground"
          )}
        >
          {item.label}
          <LinkPendingMark />
        </Link>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-36">
        <ContextMenuItem onClick={onTogglePin} data-archive-pin-toggle={k} className="gap-2 text-[13px]">
          <HugeiconsIcon icon={pinned ? PinOffIcon : PinIcon} size={14} aria-hidden />
          {pinned ? "고정 해제" : "고정"}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
