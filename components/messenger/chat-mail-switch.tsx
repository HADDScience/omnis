"use client"

import Link from "next/link"
import { cn } from "@/lib/utils"

/**
 * 채팅 / 메일 전환 — 목록 칸 맨 위의 유리 알약 하나. 메일은 직원에게만(인턴은 이 단추가 없다).
 * 폰은 제목(「채팅」) 자리, PC 는 목록 칩 줄 위.
 */
export function ChatMailSwitch({ active, className }: { active: "chat" | "mail"; className?: string }) {
  const item = (on: boolean) =>
    cn(
      "touch-target relative inline-flex h-8 min-w-[64px] items-center justify-center rounded-full px-4 text-[14px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 in-data-[messenger]:h-9 in-data-[messenger]:text-[15px]",
      on ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground",
    )
  return (
    <nav aria-label="채팅 · 메일" data-chat-mail-switch className={cn("glass inline-flex items-center gap-0.5 rounded-full p-1", className)}>
      <Link href="/chat" aria-current={active === "chat" ? "page" : undefined} className={item(active === "chat")}>
        채팅
      </Link>
      <Link href="/mail" aria-current={active === "mail" ? "page" : undefined} className={item(active === "mail")}>
        메일
      </Link>
    </nav>
  )
}
