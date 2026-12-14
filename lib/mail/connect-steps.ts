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
/** 안내 창 크기 */
export const PIP_SIZE = { width: 360, height: 420 } as const
export const STATE_KEY = "omnis:mail-connect"

export type StepId = "create" | "name" | "generate" | "copy" | "paste"
export const STEPS: readonly { id: StepId; title: string }[] = [
  { id: "create", title: "「새 비밀번호 생성」 누르기" },
  { id: "name", title: `앱 이름에 「${MAIL_APP_NAME}」 넣기` },
  { id: "generate", title: "「비밀번호 생성」 누르기" },
  { id: "copy", title: "나온 비밀번호 복사" },
  { id: "paste", title: "여기 붙여 넣고 연결" },
]
export const LAST_STEP = STEPS.length - 1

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

export type Saved = { step: number; address: string; copied: boolean }

/** 새 탭에서 돌아와 페이지가 다시 읽혀도 같은 단계 — 이상한 값은 버린다 */
export function parseSaved(raw: string | null): Saved | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as Partial<Saved>
    if (typeof v.step !== "number" || !Number.isInteger(v.step) || v.step < 0 || v.step > LAST_STEP) return null
    return { step: v.step, address: typeof v.address === "string" ? v.address : "", copied: v.copied === true }
  } catch {
    return null
  }
}
