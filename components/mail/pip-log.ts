"use client"

/**
 * PiP 시험 기록 — iOS 홈 화면 앱 · Safari 에서 PiP 가 실제로 뜨고 버티는지 폰에서 확인하려고 남긴다.
 * 홈 화면 앱과 Safari 는 저장소를 나눠 쓰므로 기록도 각자 남는다. 개인정보는 담지 않는다(시각 · 사건 이름뿐).
 */
const KEY = "omnis:pip-test-log"
const MAX = 80

export type PipLogLine = { t: string; msg: string }

export function readPipLog(): PipLogLine[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]")
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

export function pipLog(msg: string): PipLogLine[] {
  const d = new Date()
  const t = `${d.toTimeString().slice(0, 8)}.${String(d.getMilliseconds()).padStart(3, "0")}`
  const lines = [...readPipLog(), { t, msg }].slice(-MAX)
  try {
    localStorage.setItem(KEY, JSON.stringify(lines))
  } catch {}
  return lines
}

export function clearPipLog() {
  try {
    localStorage.removeItem(KEY)
  } catch {}
}

type WebkitVideo = HTMLVideoElement & {
  webkitSetPresentationMode?: (mode: "inline" | "picture-in-picture" | "fullscreen") => void
  webkitSupportsPresentationMode?: (mode: string) => boolean
  webkitPresentationMode?: string
}

/** 클릭 핸들러 안에서 동기로 — PiP 요청. 무엇을 불렀는지 돌려준다 */
export function requestVideoPip(video: HTMLVideoElement): string {
  const v = video as WebkitVideo
  try {
    if (v.paused) void v.play().catch(() => {})
    if (typeof v.webkitSetPresentationMode === "function") {
      v.webkitSetPresentationMode("picture-in-picture")
      return "webkitSetPresentationMode"
    }
    if (typeof v.requestPictureInPicture === "function") {
      v.requestPictureInPicture().catch((e: unknown) => pipLog(`requestPictureInPicture 거절: ${e instanceof Error ? e.name : String(e)}`))
      return "requestPictureInPicture"
    }
    return "PiP API 없음"
  } catch (e) {
    return `예외: ${e instanceof Error ? e.name : String(e)}`
  }
}

export function pipOpen(video: HTMLVideoElement): boolean {
  const v = video as WebkitVideo
  return v.webkitPresentationMode === "picture-in-picture" || document.pictureInPictureElement === video
}

/** 영상 · 화면 사건을 기록에 붙인다. 해제 함수를 돌려준다 */
export function watchPip(video: HTMLVideoElement, onLine: (lines: PipLogLine[]) => void): () => void {
  const v = video as WebkitVideo
  const on = (name: string) => () => onLine(pipLog(name === "mode" ? `presentationMode=${v.webkitPresentationMode}` : name))
  const pairs: [EventTarget, string, () => void][] = [
    [video, "enterpictureinpicture", on("PiP 들어감")],
    [video, "leavepictureinpicture", on("PiP 나옴")],
    [video, "webkitpresentationmodechanged", on("mode")],
    [document, "visibilitychange", () => onLine(pipLog(`화면 ${document.visibilityState}`))],
    [window, "pagehide", on("pagehide")],
    [window, "pageshow", on("pageshow")],
  ]
  for (const [t, n, f] of pairs) t.addEventListener(n, f)
  return () => pairs.forEach(([t, n, f]) => t.removeEventListener(n, f))
}

export function pipEnvLines(): string[] {
  const v = document.createElement("video") as WebkitVideo
  let webkitPip = "없음"
  try {
    if (typeof v.webkitSupportsPresentationMode === "function") webkitPip = String(v.webkitSupportsPresentationMode("picture-in-picture"))
  } catch {}
  const ios = /OS (\d+)_(\d+)/.exec(navigator.userAgent)
  return [
    `iOS ${ios ? `${ios[1]}.${ios[2]}` : "아님"}`,
    `홈 화면 앱(navigator.standalone) ${String((navigator as Navigator & { standalone?: boolean }).standalone ?? "없음")}`,
    `display-mode standalone ${window.matchMedia("(display-mode: standalone)").matches}`,
    `pictureInPictureEnabled ${String((document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled ?? "없음")}`,
    `webkitSupportsPresentationMode(pip) ${webkitPip}`,
    `requestPictureInPicture ${typeof v.requestPictureInPicture === "function"}`,
  ]
}
