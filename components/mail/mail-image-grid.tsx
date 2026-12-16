"use client"

// 메일 이미지 첨부 — 썸네일 격자. 칸은 처음부터 자리를 잡고 그림은 화면에 들어올 때 받는다(?w=240 WebP).
// 누르면 채팅과 같은 사진 뷰어(components/photo-viewer)로 크게 본다. 그리지 못한 그림(HEIC 등)은 이름 칸으로
import { useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Image01Icon } from "@hugeicons/core-free-icons"
import { PhotoViewer } from "@/components/photo-viewer/photo-viewer"
import { apiUrl } from "@/lib/base-path"
import type { ViewerPhoto } from "@/lib/photo-viewer"

export interface MailImage {
  index: number
  filename: string
}

export function MailImageGrid({ messageId, images }: { messageId: string; images: MailImage[] }) {
  const [open, setOpen] = useState<number | null>(null)
  const url = (i: number, w?: number) => apiUrl(`/api/mail/attachments/${messageId}/${i}?inline=1${w ? `&w=${w}` : ""}`)
  const photos: ViewerPhoto[] = images.map((a) => ({ fileId: `${messageId}:${a.index}`, name: a.filename, original: url(a.index), preview: url(a.index, 960), thumb: url(a.index, 120) }))
  return (
    <>
      <div data-mail-images className="grid w-full max-w-[520px] grid-cols-3 gap-1.5 sm:grid-cols-4">
        {images.map((a, i) => (
          <Tile key={a.index} src={url(a.index, 240)} name={a.filename} onOpen={() => setOpen(i)} />
        ))}
      </div>
      <PhotoViewer photos={photos} index={open} onIndex={setOpen} onClose={() => setOpen(null)} title={(p) => p.name} />
    </>
  )
}

function Tile({ src, name, onOpen }: { src: string; name: string; onOpen: () => void }) {
  const [state, setState] = useState<"loading" | "ok" | "failed">("loading")
  return (
    <button
      type="button"
      data-mail-image
      data-state={state}
      onClick={onOpen}
      aria-label={name}
      title={name}
      className="relative aspect-square overflow-hidden rounded-xl bg-foreground/[0.05] ring-1 ring-foreground/[0.06] transition-transform duration-150 ring-inset active:scale-[0.97]"
    >
      {state === "failed" ? (
        <span className="flex size-full flex-col items-center justify-center gap-1 px-2 text-muted-foreground">
          <HugeiconsIcon icon={Image01Icon} size={22} aria-hidden />
          <span className="line-clamp-2 text-[11px] leading-tight break-all">{name}</span>
        </span>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element -- 인증이 필요한 첨부 라우트
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={() => setState("ok")}
          onError={() => setState("failed")}
          className={`size-full object-cover transition-opacity duration-200 ${state === "ok" ? "opacity-100" : "opacity-0"}`}
        />
      )}
    </button>
  )
}
