/**
 * 웍스 메일 연결 안내 — 단계 · 안내 창(Document Picture-in-Picture) 쓸지 · 웍스 화면 여는 법 · 이어하기 저장.
 * 화면(components/mail/mail-connect.tsx)과 떼어 두어 node 단위 시험으로 분기를 본다.
 */

/** 웍스의 외부 앱 비밀번호 발급 화면 — 웍스는 X-Frame-Options SAMEORIGIN 이라 iframe 으로 열 수 없다 */
export const WORKS_APP_PASSWORD_URL = "https://common.worksmobile.com/security-settings/app-password"
/** 웍스에 적을 앱 이름 */
export const MAIL_APP_NAME = "옴니스"
/** 웍스 화면은 이보다 좁으면 왼쪽 글이 잘리고 가로 스크롤이 생긴다 */
export const ISSUER_MIN_WIDTH = 1000
/** 안내 창 크기 — 웍스에서 할 일 네 줄과 붙여넣기 칸이 한 번에 보이게 */
export const PIP_SIZE = { width: 380, height: 600 } as const
export const STATE_KEY = "omnis:mail-connect"

export type StepId = "login" | "create" | "name" | "generate" | "copy" | "paste"
export const STEPS: readonly { id: StepId; title: string }[] = [
  // 폰 사파리는 웍스 앱과 로그인을 나눠 쓰지 않아 처음엔 웍스 로그인이 나온다. 웍스가 로그인 주소에
  // accessUrl=외부 앱 비밀번호 화면을 스스로 붙여 보낸다(2026-12-14 실측: auth.worksmobile.com/login/login?accessUrl=…)
  { id: "login", title: "웍스 로그인(처음 한 번)" },
  { id: "create", title: "「새 비밀번호 생성」 누르기" },
  { id: "name", title: `앱 이름에 「${MAIL_APP_NAME}」 넣기` },
  { id: "generate", title: "「비밀번호 생성」 누르기" },
  { id: "copy", title: "나온 비밀번호 복사" },
  { id: "paste", title: "여기 붙여 넣고 연결" },
]
export const LAST_STEP = STEPS.length - 1
/** 웍스에서 하는 단계(로그인~복사) — 사용자는 웍스에서 이것을 끝까지 하고 옴니스로 한 번만 돌아온다 */
export const WORKS_STEPS = STEPS.slice(0, LAST_STEP)

/**
 * 클립보드 값이 외부 앱 비밀번호처럼 보이는가 — 맞으면 마지막 단계로 건너뛴다.
 * 웍스가 형식을 공개하지 않아, 공백 없는 ASCII 8~64자이고 주소 · 링크 · 앱 이름이 아닌 것으로 넓게 본다.
 * 틀린 값이어도 연결 시험이 「비밀번호가 맞지 않습니다」 로 알려 준다.
 */
export function looksLikeAppPassword(text: string | null | undefined): boolean {
  const t = (text ?? "").trim()
  if (t.length < 8 || t.length > 64) return false
  if (!/^[\x21-\x7e]+$/.test(t)) return false
  if (t.includes("@") || /^https?:/i.test(t) || t.includes("://")) return false
  return true
}

type WinLike = {
  documentPictureInPicture?: unknown
  isSecureContext?: boolean
  matchMedia?: (q: string) => { matches: boolean }
}

/** 넓은 화면 · 보안 컨텍스트 · documentPictureInPicture 가 있을 때만 안내 창(Chrome · Edge 데스크톱 116+) */
export function canUsePip(win: WinLike): boolean {
  if (!win.documentPictureInPicture || win.isSecureContext === false) return false
  return win.matchMedia?.("(min-width: 768px)").matches ?? false
}

type ScreenLike = { availWidth: number; availHeight: number; availLeft?: number; availTop?: number }

/**
 * 웍스 화면 여는 법 — 폰 · 좁은 화면은 새 탭, 그 밖은 화면 오른쪽에 1000px 이상 폭의 팝업.
 * 안내 창이 없을 때는 왼쪽에 옴니스 단계 카드가 보이도록 440px 을 남긴다.
 */
export function issuerTarget(wide: boolean, screen: ScreenLike): { kind: "tab" } | { kind: "popup"; features: string } {
  if (!wide || screen.availWidth < ISSUER_MIN_WIDTH) return { kind: "tab" }
  const w = Math.max(ISSUER_MIN_WIDTH, Math.min(1100, screen.availWidth - 440))
  const h = Math.max(600, Math.min(860, screen.availHeight - 40))
  const left = (screen.availLeft ?? 0) + screen.availWidth - w
  const top = (screen.availTop ?? 0) + 20
  return { kind: "popup", features: `popup=yes,width=${w},height=${h},left=${left},top=${top}` }
}

/** 이어하기 — 안내를 시작했는가(값이 있으면) · 웍스로 넘어갔는가(left: 돌아오면 붙여넣기부터) · 적던 주소 */
export type Saved = { address: string; left: boolean }

/** 새 탭에서 돌아와 페이지가 다시 읽혀도(로그인을 거쳐도) 안내를 잇는다 — 이상한 값은 버린다. 예전 꼴({ step })도 읽는다 */
export function parseSaved(raw: string | null): Saved | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as { address?: unknown; left?: unknown; step?: unknown }
    if (!v || typeof v !== "object" || Array.isArray(v)) return null
    const address = typeof v.address === "string" ? v.address : ""
    if (typeof v.left === "boolean") return { address, left: v.left }
    if (typeof v.step === "number" && Number.isInteger(v.step) && v.step >= 0 && v.step <= LAST_STEP) return { address, left: v.step > 0 }
    return null
  } catch {
    return null
  }
}

/**
 * 폰 PiP 안내 영상 — 웍스에서 할 단계(로그인~복사) 그림을 perStep 초씩 이어 붙인 무음 mp4(scripts/mail-step-videos.ts 가 만든다).
 * 반복 재생해 사용자가 손대지 않아도 단계가 넘어간다.
 */
export const STEP_VIDEO = { src: "/mail-steps/works-steps.mp4", perStep: 3 } as const

/** 영상 t 초에 보이는 단계(0부터) */
export function videoStepAt(t: number): number {
  const total = STEP_VIDEO.perStep * WORKS_STEPS.length
  const r = ((t % total) + total) % total
  return Math.min(WORKS_STEPS.length - 1, Math.floor(r / STEP_VIDEO.perStep))
}

/**
 * iOS 홈 화면 앱에서 웍스를 진짜 Safari 로 여는가 — 링크(target=_blank)는 앱 안 시트(SFSafariViewController)로 떠서
 * 앱 전환으로 오갈 수 없다(2026-12-14 정우창 실기기). x-safari-https:// 는 문서에 없는 스킴이라 안 열리면 원래 링크로 되돌린다.
 * webkit 프레젠테이션 API 는 iOS WebKit 에만 있어 안드로이드 홈 화면 앱은 여기 걸리지 않는다.
 */
export function opensInSafari(e: Pick<VideoPipEnv, "wide" | "standalone" | "hasWebkitPresentation">): boolean {
  return !e.wide && !!e.standalone && e.hasWebkitPresentation
}

/**
 * Safari 에서 여는 웍스 안내 페이지 — 로그인 없이 열리고, 단추 한 번에 단계 영상 PiP + 웍스 새 탭(components/mail/works-guide.tsx).
 * 홈 화면 앱은 PiP 를 못 띄우니 Safari 쪽에서 띄운다.
 */
export const WORKS_GUIDE_PATH = "/works-guide"

/** https 주소를 Safari 앱으로 여는 스킴으로 — https 가 아니면 그대로 */
export function safariUrl(url: string): string {
  return url.startsWith("https://") ? `x-safari-https://${url.slice("https://".length)}` : url
}

/** 동영상 PiP 로 안내를 띄울 수 있는지 판단하는 재료 — 화면(components/mail/step-video-pip.ts)이 브라우저에서 읽어 넘긴다 */
export type VideoPipEnv = {
  /** 768px 이상 — 데스크톱은 Document PiP · 화면 안 카드를 그대로 쓴다 */
  wide: boolean
  /** video.canPlayType("video/mp4; codecs=avc1.42E01E") — H.264 baseline mp4 를 재생할 수 있는가 */
  canPlayMp4: boolean
  hasRequestPip: boolean
  pictureInPictureEnabled: boolean
  hasWebkitPresentation: boolean
  webkitSupportsPip: boolean
  /**
   * 홈 화면에 설치한 앱(standalone · fullscreen)으로 열었는가. iOS 홈 화면 앱은 PiP API 가 다 있다고 답하지만
   * (pictureInPictureEnabled true) 실제로는 창이 뜨지 않는다 — WebKit 버그 280627 · 303885, 2026-12-14 정우창 실기기
   */
  standalone?: boolean
}

/**
 * 폰에서 동영상 PiP 로 단계 안내를 띄우는 방법 — 미리 만든 무음 mp4(단계 그림)를 PiP 로 띄운다.
 * canvas.captureStream 은 아이폰 PiP 에서 빈 화면이라 쓰지 않는다.
 * iOS Safari 는 webkitSetPresentationMode 를 먼저, 그 밖은 표준 requestPictureInPicture. 둘 다 없거나 mp4 를 못 틀면 null(화면 안 카드).
 */
export function videoPipMode(e: VideoPipEnv): "webkit" | "standard" | null {
  if (e.wide || !e.canPlayMp4) return null
  // iOS 홈 화면 앱 — 지원한다고 답해도 PiP 가 뜨지 않는다(webkit API 가 있는 건 iOS 뿐이라 안드로이드 앱은 그대로 쓴다)
  if (e.standalone && e.hasWebkitPresentation) return null
  if (e.hasWebkitPresentation && e.webkitSupportsPip) return "webkit"
  if (e.hasRequestPip && e.pictureInPictureEnabled) return "standard"
  return null
}
