"use client"

/**
 * 폰용 동영상 PiP 안내 — Document PiP 가 없는 폰에서, 웍스에서 할 단계(로그인~복사) 그림을 담은 무음 mp4
 * (public/mail-steps/works-steps.mp4)를 <video> 로 반복 재생해 두고 PiP 로 띄운다.
 * 사용자는 웍스에서 이 작은 창을 보며 복사까지 끝내고 옴니스로 한 번만 돌아온다 — 단계는 영상이 저절로 넘긴다.
 * - canvas.captureStream 을 PiP 에 넣으면 아이폰에서 빈 창이 떠서(2026-12-14 정우창 실기기) 진짜 영상 파일로 바꿨다
 * - iOS Safari: video.webkitSetPresentationMode("picture-in-picture"), 그 밖: video.requestPictureInPicture()
 * - 둘 다 사용자 동작(클릭) 안에서 동기로 불러야 한다 — 그래서 video 는 미리 준비해 재생해 둔다(무음 · playsinline)
 * 영상은 scripts/mail-step-videos.ts 로 만든다(단계 문구를 바꾸면 다시 만든다).
 */
import { STEP_VIDEO, videoPipMode, type VideoPipEnv } from "@/lib/mail/connect-steps"

type WebkitVideo = HTMLVideoElement & {
  webkitSetPresentationMode?: (mode: "inline" | "picture-in-picture" | "fullscreen") => void
  webkitSupportsPresentationMode?: (mode: string) => boolean
  webkitPresentationMode?: string
}

export function readVideoPipEnv(): VideoPipEnv {
  const v = document.createElement("video") as WebkitVideo
  let webkitSupportsPip = false
  try {
    webkitSupportsPip = typeof v.webkitSupportsPresentationMode === "function" && v.webkitSupportsPresentationMode("picture-in-picture")
  } catch {}
  return {
    wide: window.matchMedia("(min-width: 768px)").matches,
    canPlayMp4: v.canPlayType('video/mp4; codecs="avc1.42E01E"') !== "",
    hasRequestPip: typeof v.requestPictureInPicture === "function",
    pictureInPictureEnabled: (document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled === true,
    hasWebkitPresentation: typeof v.webkitSetPresentationMode === "function",
    webkitSupportsPip,
    standalone:
      (navigator as Navigator & { standalone?: boolean }).standalone === true ||
      window.matchMedia("(display-mode: standalone)").matches ||
      window.matchMedia("(display-mode: fullscreen)").matches,
  }
}

export type VideoPip = {
  mode: "webkit" | "standard"
  /** 클릭 핸들러 안에서 동기로 부른다. 띄우기 요청을 했으면 true */
  open: () => boolean
  close: () => void
  isOpen: () => boolean
  destroy: () => void
}

/**
 * 미리 준비 — 안내 영상을 무음 video 로 틀어 둔다(PiP 는 재생 중이고 크기를 아는 video 만 띄운다).
 * 이 기기에서 쓸 수 없으면 null.
 */
export function prepareVideoPip(onChange: (open: boolean) => void): VideoPip | null {
  const mode = videoPipMode(readVideoPipEnv())
  if (!mode) return null
  const video = document.createElement("video") as WebkitVideo
  video.muted = true
  video.playsInline = true
  video.autoplay = true
  video.preload = "auto"
  video.setAttribute("muted", "")
  video.setAttribute("playsinline", "")
  video.setAttribute("aria-hidden", "true")
  video.dataset.mailVideoPip = mode
  // 화면에는 안 보이게 두되 DOM 에는 붙인다(iOS 는 DOM 밖 video 재생을 막는 경우가 있다)
  Object.assign(video.style, { position: "fixed", left: "0", bottom: "0", width: "2px", height: "2px", opacity: "0.01", pointerEvents: "none", zIndex: "-1" })

  video.loop = true
  video.src = STEP_VIDEO.src
  document.body.appendChild(video)
  void video.play().catch(() => {})

  const isOpen = () =>
    mode === "webkit" ? video.webkitPresentationMode === "picture-in-picture" : (document as Document & { pictureInPictureElement?: Element | null }).pictureInPictureElement === video
  const changed = () => {
    // PiP 를 오가며 멈췄으면 다시 튼다(멈춘 영상은 PiP 에서 재생 단추가 보인다)
    if (video.paused) void video.play().catch(() => {})
    onChange(isOpen())
  }
  video.addEventListener("enterpictureinpicture", changed)
  video.addEventListener("leavepictureinpicture", changed)
  video.addEventListener("webkitpresentationmodechanged", changed)

  return {
    mode,
    open() {
      try {
        if (video.paused) void video.play().catch(() => {})
        if (mode === "webkit") {
          video.webkitSetPresentationMode!("picture-in-picture")
          return true
        }
        void video.requestPictureInPicture().catch(() => onChange(false))
        return true
      } catch {
        return false
      }
    },
    close() {
      try {
        if (mode === "webkit") {
          if (isOpen()) video.webkitSetPresentationMode!("inline")
        } else if (isOpen()) void document.exitPictureInPicture().catch(() => {})
      } catch {}
    },
    isOpen,
    destroy() {
      this.close()
      video.pause()
      video.removeAttribute("src")
      video.load()
      video.remove()
    },
  }
}
