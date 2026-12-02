"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { HugeiconsIcon } from "@hugeicons/react"
import { LinkSquare02Icon } from "@hugeicons/core-free-icons"
import { LinkPendingMark } from "@/components/ui/pending-link"
import { cn } from "@/lib/utils"
import { ARCHIVE_ITEMS } from "@/lib/archive-tabs"

type Item = {
  href: string
  label: string
  isActive?: (pathname: string) => boolean
  external?: boolean
}

/** 하위 탭 목록은 lib/archive-tabs.ts 한 곳 — 폰 아래 막대(archive-tab-bar.tsx)와 같다 */
const ITEMS: readonly Item[] = ARCHIVE_ITEMS

/**
 * 아카이브 탭 안에서 화면을 오간다 — 회사가 가진 것(지식·국가과제·인증·파일·권리·거래처)을 한 탭에 모았다.
 * 각 화면은 원래 경로 그대로고, 이 띠는 HADD DB(/omnis)와 CRM(/crm) 레이아웃이 함께 얹는다.
 */
export function ArchiveNav() {
  const pathname = usePathname()
  return (
    <nav
      aria-label="아카이브"
      // 폰에서는 그리지 않는다 — 아래 떠 있는 막대가 아카이브에 들어가면 하위 탭 막대로 바뀐다(floating-nav.tsx · archive-tab-bar.tsx)
      className="flex shrink-0 [scrollbar-width:none] gap-1 overflow-x-auto border-b bg-background px-3 max-md:hidden"
    >
      {ITEMS.map((item) => {
        const active = !item.external && (item.isActive?.(pathname) ?? false)
        const className = cn(
          "touch-target inline-flex shrink-0 items-center gap-1 border-b-2 px-3 py-2 text-[12.5px] transition-colors",
          "has-data-[pending]:bg-muted has-data-[pending]:text-foreground",
          active
            ? "border-primary font-semibold text-foreground"
            : "border-transparent text-muted-foreground hover:text-foreground"
        )
        if (item.external) {
          return (
            <a
              key={item.href}
              href={item.href}
              target="_blank"
              rel="noopener noreferrer"
              className={className}
            >
              {item.label}
              <HugeiconsIcon
                icon={LinkSquare02Icon}
                size={11}
                className="opacity-50"
                aria-label="새 탭에서 열림"
              />
            </a>
          )
        }
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={className}
          >
            {item.label}
            <LinkPendingMark />
          </Link>
        )
      })}
    </nav>
  )
}
