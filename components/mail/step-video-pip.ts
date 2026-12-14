"use client"

/**
 * 폰용 동영상 PiP 안내(시제품) — Document PiP 가 없는 폰에서, 지금 단계를 canvas 에 그려
 * canvas.captureStream() → <video> → PiP 로 띄운다. 웍스 탭으로 넘어가도 작은 창에 단계가 남게 하려는 것.
 * - iOS Safari: video.webkitSetPresentationMode("picture-in-picture"), 그 밖: video.requestPictureInPicture()
 * - 둘 다 사용자 동작(클릭) 안에서 동기로 불러야 한다 — 그래서 video 는 미리 준비해 재생해 둔다(무음 · playsinline)
 * - 단계가 바뀌면 canvas 를 다시 그려 PiP 안 내용이 바뀐다
 * 탭을 옮겨도 PiP 창이 남는지는 공식 문서에 없다 — 실제 기기로 확인한다.
 */
import { LAST_STEP, MAIL_APP_NAME, STEPS, videoPipMode, type StepId, type VideoPipEnv } from "@/lib/mail/connect-steps"

type WebkitVideo = HTMLVideoElement & {
  webkitSetPresentationMode?: (mode: "inline" | "picture-in-picture" | "fullscreen") => void
  webkitSupportsPresentationMode?: (mode: string) => boolean
  webkitPresentationMode?: string
}

export function readVideoPipEnv(): VideoPipEnv {
  const v = document.createElement("video") as WebkitVideo
  const c = document.createElement("canvas")
  let webkitSupportsPip = false
  try {
    webkitSupportsPip = typeof v.webkitSupportsPresentationMode === "function" && v.webkitSupportsPresentationMode("picture-in-picture")
  } catch {}
  return {
    wide: window.matchMedia("(min-width: 768px)").matches,
    hasCaptureStream: typeof c.captureStream === "function",
    hasRequestPip: typeof v.requestPictureInPicture === "function",
    pictureInPictureEnabled: (document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled === true,
    hasWebkitPresentation: typeof v.webkitSetPresentationMode === "function",
    webkitSupportsPip,
  }
}

const W = 640
const H = 360
const FONT = `-apple-system, "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif`
const BLUE = "#2a73e8"

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

/** 웍스 화면 버튼을 흉내 낸 그림 — 로고 · 화면 캡처는 쓰지 않는다 */
function drawPicture(ctx: CanvasRenderingContext2D, id: StepId, cx: number, cy: number) {
  ctx.textAlign = "center"
  ctx.textBaseline = "middle"
  if (id === "create") {
    roundRect(ctx, cx - 150, cy - 30, 300, 60, 10)
    ctx.fillStyle = "#fff"
    ctx.fill()
    ctx.strokeStyle = "#c9ccd3"
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.fillStyle = "#111"
    ctx.font = `bold 26px ${FONT}`
    ctx.fillText("+ 새 비밀번호 생성", cx, cy + 1)
  } else if (id === "name") {
    ctx.textAlign = "left"
    ctx.fillStyle = "#6b7280"
    ctx.font = `20px ${FONT}`
    ctx.fillText("앱 이름", cx - 170, cy - 42)
    roundRect(ctx, cx - 170, cy - 24, 340, 58, 10)
    ctx.fillStyle = "#fff"
    ctx.fill()
    ctx.strokeStyle = BLUE
    ctx.lineWidth = 3
    ctx.stroke()
    ctx.fillStyle = "#111"
    ctx.font = `28px ${FONT}`
    ctx.fillText(MAIL_APP_NAME, cx - 150, cy + 6)
  } else if (id === "generate") {
    roundRect(ctx, cx - 120, cy - 30, 240, 60, 10)
    ctx.fillStyle = BLUE
    ctx.fill()
    ctx.fillStyle = "#fff"
    ctx.font = `bold 26px ${FONT}`
    ctx.fillText("비밀번호 생성", cx, cy + 1)
  } else if (id === "copy") {
    roundRect(ctx, cx - 170, cy - 30, 340, 60, 10)
    ctx.fillStyle = "#fff"
    ctx.fill()
    ctx.strokeStyle = "#c9ccd3"
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.fillStyle = "#6b7280"
    ctx.font = `26px ${FONT}`
    ctx.fillText("●●●● ●●●● ●●●●", cx - 20, cy + 1)
    ctx.fillStyle = "#111"
    ctx.font = `bold 22px ${FONT}`
    ctx.fillText("복사", cx + 128, cy + 1)
  } else {
    ctx.fillStyle = "#111"
    ctx.font = `bold 28px ${FONT}`
    ctx.fillText("옴니스로 돌아오세요", cx, cy + 1)
  }
}

/** 지금 단계를 canvas 한 장에 — 진행 점 · 번호와 짧은 문구 · 버튼 모양 그림 · 다음 할 일 */
export function drawStep(ctx: CanvasRenderingContext2D, step: number) {
  const cur = STEPS[step]
  ctx.clearRect(0, 0, W, H)
  ctx.fillStyle = "#f4f5f7"
  ctx.fillRect(0, 0, W, H)
  // 진행 점
  STEPS.forEach((_, i) => {
    ctx.fillStyle = i === step ? BLUE : i < step ? "#9bbcf3" : "#d5d8de"
    roundRect(ctx, 32 + i * 26 + (i > step ? 22 : 0), 30, i === step ? 40 : 14, 14, 7)
    ctx.fill()
  })
  ctx.textAlign = "right"
  ctx.textBaseline = "middle"
  ctx.fillStyle = "#6b7280"
  ctx.font = `20px ${FONT}`
  ctx.fillText(`옴니스 · 웍스 메일 연결 ${step + 1}/${STEPS.length}`, W - 32, 37)
  // 번호와 문구
  ctx.textAlign = "left"
  ctx.fillStyle = BLUE
  ctx.font = `bold 40px ${FONT}`
  ctx.fillText(String(step + 1), 32, 104)
  ctx.fillStyle = "#111"
  ctx.font = `bold 34px ${FONT}`
  ctx.fillText(cur.title, 66, 104)
  // 그림
  roundRect(ctx, 32, 140, W - 64, 130, 18)
  ctx.fillStyle = "#e9ebef"
  ctx.fill()
  drawPicture(ctx, cur.id, W / 2, 205)
  // 다음 할 일
  ctx.textAlign = "center"
  ctx.fillStyle = "#4b5563"
  ctx.font = `22px ${FONT}`
  ctx.fillText(step === LAST_STEP ? "옴니스에서 붙여 넣고 「연결」" : "하고 나면 옴니스에서 「했어요」", W / 2, 312)
}

export type VideoPip = {
  mode: "webkit" | "standard"
  /** 클릭 핸들러 안에서 동기로 부른다. 띄우기 요청을 했으면 true */
  open: () => boolean
  draw: (step: number) => void
  close: () => void
  isOpen: () => boolean
  destroy: () => void
}

/**
 * 미리 준비 — canvas 에 그리고 스트림을 무음 video 에 넣어 재생해 둔다(PiP 는 재생 중이고 크기를 아는 video 만 띄운다).
 * 이 기기에서 쓸 수 없으면 null.
 */
export function prepareVideoPip(step: number, onChange: (open: boolean) => void): VideoPip | null {
  const mode = videoPipMode(readVideoPipEnv())
  if (!mode) return null
  const canvas = document.createElement("canvas")
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext("2d")
  if (!ctx) return null
  drawStep(ctx, step)
  let stream: MediaStream
  try {
    stream = canvas.captureStream(5)
  } catch {
    return null
  }
  const video = document.createElement("video") as WebkitVideo
  video.muted = true
  video.playsInline = true
  video.autoplay = true
  video.setAttribute("muted", "")
  video.setAttribute("playsinline", "")
  video.setAttribute("aria-hidden", "true")
  video.dataset.mailVideoPip = mode
  // 화면에는 안 보이게 두되 DOM 에는 붙인다(iOS 는 DOM 밖 video 재생을 막는 경우가 있다)
  Object.assign(video.style, { position: "fixed", left: "0", bottom: "0", width: "2px", height: "2px", opacity: "0.01", pointerEvents: "none", zIndex: "-1" })
  video.srcObject = stream
  document.body.appendChild(video)
  void video.play().catch(() => {})
  // 스트림은 canvas 가 바뀔 때만 프레임을 낸다 — 가끔 다시 그려 프레임이 끊기지 않게
  let current = step
  const tick = window.setInterval(() => drawStep(ctx, current), 1000)

  const isOpen = () =>
    mode === "webkit" ? video.webkitPresentationMode === "picture-in-picture" : (document as Document & { pictureInPictureElement?: Element | null }).pictureInPictureElement === video
  const changed = () => onChange(isOpen())
  video.addEventListener("enterpictureinpicture", changed)
  video.addEventListener("leavepictureinpicture", changed)
  video.addEventListener("webkitpresentationmodechanged", changed)

  return {
    mode,
    open() {
      try {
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
    draw(n) {
      current = n
      drawStep(ctx, n)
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
      window.clearInterval(tick)
      stream.getTracks().forEach((t) => t.stop())
      video.remove()
    },
  }
}
