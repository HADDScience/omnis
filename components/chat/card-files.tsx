"use client"

import { HugeiconsIcon } from "@hugeicons/react"
import { Attachment01Icon } from "@hugeicons/core-free-icons"
import { apiUrl } from "@/lib/base-path"
import { isChatAlbumImage } from "@/lib/photo-album"
import { thumbSrcSet, thumbUrl } from "@/lib/thumb"
import { usePhotoViewer } from "@/components/photo-viewer/context"

export interface CardFile {
  id: string
  name: string
  path: string
  size: number
  mimeType: string
}

const THUMB = 64

/** 카드(회의록 · 주간보고) 안의 첨부 줄 — 사진은 썸네일, 누르면 사진 뷰어. 그 밖의 파일은 이름 칸 */
export function CardFiles({ files, messageId, marker }: { files: CardFile[]; messageId: string; marker: `data-${string}` }) {
  const viewer = usePhotoViewer()
  const isImage = isChatAlbumImage
  if (files.length === 0) return null
  return (
        <div {...{ [marker]: true }} className="flex gap-1.5 overflow-x-auto border-t pt-2.5">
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
  )
}
