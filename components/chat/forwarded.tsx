"use client"

import type { ReactNode } from "react"
import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowTurnForwardIcon } from "@hugeicons/core-free-icons"
import { fullTimeLabel } from "@/lib/chat-layout"
import type { ForwardView } from "@/lib/chat-forward-rules"

/**
 * 전달한 글의 머리 — 「전달됨 · 원래 쓴 사람 · 시각」. 원래 방 이름은 보는 사람이 그 글을 읽을 수 있을 때만 온다(서버가 정한다).
 * 말풍선(p) 안에도 들어가므로 span 만 쓴다. 색은 말풍선 글자색을 따른다
 */
export function ForwardMark({ forward }: { forward: ForwardView }) {
  return (
    <span data-forward-mark className="block text-[11.5px] leading-[1.5] opacity-75 in-data-[messenger]:text-[12.5px]">
      <span className="flex flex-wrap items-center gap-x-1">
        <HugeiconsIcon icon={ArrowTurnForwardIcon} size={12} aria-hidden className="shrink-0" />
        <span className="font-medium">전달됨</span>
        <span>· {forward.authorName}</span>
        <time dateTime={forward.sentAt} suppressHydrationWarning>
          · {fullTimeLabel(new Date(forward.sentAt))}
        </time>
      </span>
      {forward.source && (
        <Link
          href={forward.source.href}
          data-forward-source
          onClick={(e) => e.stopPropagation()}
          className="touch-hit relative inline-block max-w-full truncate align-bottom font-medium underline underline-offset-2"
        >
          {forward.source.title}
        </Link>
      )}
    </span>
  )
}

/** 말풍선 안 — 한마디, 그 아래 원문. body 는 부르는 쪽이 링크 · 멘션까지 그려 넘긴다 */
export function ForwardedBody({ forward, comment, body }: { forward: ForwardView; comment: ReactNode; body: ReactNode }) {
  return (
    <>
      {forward.comment && <span data-forward-comment className="mb-2 block">{comment}</span>}
      <span data-forwarded className="block border-l-2 border-current/25 pl-2.5">
        <ForwardMark forward={forward} />
        {forward.body && <span data-forward-body className="mt-1 block">{body}</span>}
      </span>
    </>
  )
}
