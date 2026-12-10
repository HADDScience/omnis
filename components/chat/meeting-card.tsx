"use client"

import { useState, type ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Attachment01Icon, ClipboardPenIcon, Download04Icon } from "@hugeicons/core-free-icons"
import { apiUrl } from "@/lib/base-path"
import { safeInlineType } from "@/lib/file-serving"
import { isLargeUpload } from "@/lib/large-upload/rules"
import { MEETING_CARD_AGENDA_PREVIEW, type MeetingCard } from "@/lib/meeting-card"
import { thumbSrcSet, thumbUrl } from "@/lib/thumb"
import { usePhotoViewer } from "@/components/photo-viewer/context"

interface CardFile {
  id: string
  name: string
  path: string
  size: number
  mimeType: string
}

const THUMB = 64

/**
 * 채팅의 회의록 카드 — MeetingNote 와 이어진 글을 말풍선 대신 그린다(components/chat/message-list.tsx).
 * 머리에 종류 배지 · 제목, 그 아래 일시 · 장소 · 상대 기관 · 참석자 한 줄씩, 안건은 처음 몇 개만 보이고 나머지는 펼친다. 사진 · 파일은 카드 안 썸네일 줄.
 * 카드 판은 불투명(업무 카드와 같은 테두리 · 둥근 모서리). 글 본문은 서버에 그대로 남아 검색 · 알림 · AI 가 읽는다.
 */
export function MeetingNoteCard({ meeting, files, messageId }: { meeting: MeetingCard; files: CardFile[]; messageId: string }) {
  const [open, setOpen] = useState(false)
  const viewer = usePhotoViewer()
  const hidden = meeting.agenda.length - MEETING_CARD_AGENDA_PREVIEW
  const agenda = open || hidden <= 0 ? meeting.agenda : meeting.agenda.slice(0, MEETING_CARD_AGENDA_PREVIEW)
  const isImage = (f: CardFile) => !!safeInlineType(f.mimeType)?.startsWith("image/") && !isLargeUpload(f.size)

  return (
    <div
      data-meeting-card={meeting.id}
      className="flex w-[min(380px,calc(var(--app-vw,100vw)*0.78))] flex-col gap-2.5 rounded-2xl border border-primary/25 bg-background px-4 py-3 text-left text-[13.5px] leading-[1.55] text-foreground in-data-[messenger]:text-[14.5px]"
    >
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex w-fit items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11.5px] font-semibold text-primary in-data-[messenger]:text-[12.5px]">
            <HugeiconsIcon icon={ClipboardPenIcon} size={12} aria-hidden />
            회의록 · {meeting.kindLabel}
          </span>
          {/* 회의록 화면(/omnis/meetings)과 같은 PDF · 같은 권한(GET /api/meeting-notes/[id]/pdf — 코어 읽기 층 canSeeRow).
              카드가 보이는 사람은 그 방 글을 보는 사람이고, 회의록 공개 범위가 방을 따르므로 같은 사람만 받는다 */}
          <a
            href={apiUrl(`/api/meeting-notes/${meeting.id}/pdf`)}
            download
            data-meeting-card-pdf
            aria-label="회의록 PDF 내려받기"
            onClick={(e) => e.stopPropagation()}
            className="-my-1 inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-full px-2.5 text-[12px] font-semibold text-primary hover:bg-muted/60 md:min-h-7"
          >
            <HugeiconsIcon icon={Download04Icon} size={13} aria-hidden />
            PDF
          </a>
        </div>
        <span data-meeting-card-title className="text-[15px] font-semibold leading-snug break-keep [overflow-wrap:anywhere] in-data-[messenger]:text-[16.5px]">
          {meeting.title}
        </span>
      </div>

      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
        <Row label="일시">{meeting.when}</Row>
        {meeting.place && <Row label="장소">{meeting.place}</Row>}
        {meeting.orgText && <Row label="기관">{meeting.orgText}</Row>}
        {meeting.attendees.length > 0 && <Row label="참석">{meeting.attendees.join(", ")}</Row>}
        <Row label="기사화">
          <span data-meeting-card-press={meeting.pressPlan}>{meeting.pressLabel}</span>
        </Row>
      </dl>

      {meeting.agenda.length > 0 && (
        <div className="flex flex-col gap-1.5 border-t pt-2.5">
          <ol className="flex flex-col gap-1.5">
            {agenda.map((a, i) => (
              <li key={i} data-meeting-card-agenda={i} className="flex min-w-0 gap-2">
                <span className="w-4 shrink-0 text-right text-muted-foreground tabular-nums">{i + 1}.</span>
                <div className="flex min-w-0 flex-col">
                  <span className="font-medium break-keep [overflow-wrap:anywhere]">
                    {a.owner && <span className="mr-1 text-muted-foreground">[{a.owner}]</span>}
                    {a.title}
                  </span>
                  {a.notes.map((n, j) => (
                    <span key={j} className="text-[12.5px] text-muted-foreground break-keep [overflow-wrap:anywhere] in-data-[messenger]:text-[13.5px]">
                      · {n}
                    </span>
                  ))}
                </div>
              </li>
            ))}
          </ol>
          {hidden > 0 && (
            <button
              type="button"
              data-meeting-card-more
              aria-expanded={open}
              onClick={(e) => {
                e.stopPropagation()
                setOpen((v) => !v)
              }}
              className="-mx-1 min-h-[44px] w-fit rounded-lg px-1 text-[13px] font-medium text-primary hover:bg-muted/60 md:min-h-8"
            >
              {open ? "접기" : `안건 ${hidden}개 더 보기`}
            </button>
          )}
        </div>
      )}

      {meeting.takeaways && (
        <div className="flex flex-col gap-0.5 border-t pt-2.5">
          <span className="text-[12px] text-muted-foreground">참고할 점</span>
          <span className="whitespace-pre-wrap break-keep [overflow-wrap:anywhere]">{meeting.takeaways}</span>
        </div>
      )}

      {files.length > 0 && (
        <div data-meeting-card-files className="flex gap-1.5 overflow-x-auto border-t pt-2.5">
          {files.map((f) =>
            isImage(f) ? (
              <a
                key={f.id}
                href={apiUrl(f.path)}
                target="_blank"
                rel="noopener noreferrer"
                className="size-16 shrink-0 overflow-hidden rounded-lg border bg-muted"
                onClick={(e) => {
                  e.stopPropagation()
                  if (viewer && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
                    e.preventDefault()
                    viewer.open(messageId, f.id)
                  }
                }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- 인증이 필요한 첨부 라우트 */}
                <img src={thumbUrl(f.id, THUMB)} srcSet={thumbSrcSet(f.id, THUMB)} sizes={`${THUMB}px`} alt={f.name} loading="lazy" className="size-full object-cover" />
              </a>
            ) : (
              <a
                key={f.id}
                href={apiUrl(f.path)}
                target="_blank"
                rel="noopener noreferrer"
                title={f.name}
                onClick={(e) => e.stopPropagation()}
                className="flex h-16 w-28 shrink-0 flex-col justify-between rounded-lg border bg-muted/40 p-2 text-[11.5px] hover:bg-muted"
              >
                <HugeiconsIcon icon={Attachment01Icon} size={14} className="text-muted-foreground" aria-hidden />
                <span className="line-clamp-2 break-all leading-tight">{f.name}</span>
              </a>
            )
          )}
        </div>
      )}
    </div>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-keep [overflow-wrap:anywhere]">{children}</dd>
    </>
  )
}
