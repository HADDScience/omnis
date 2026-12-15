// 옴니스 대화 → 메일 연결 → 그 대화로 돌아오기. 순수(브라우저 저장소는 부르는 쪽이 준다). 시험: lib/mail/connect-return.test.ts
// 홈 화면 앱(iOS PWA)은 연결 단계 중에 Safari 로 나갔다가 돌아오며 화면을 다시 그릴 수 있다(#371) — 돌아갈 곳을 localStorage 에 둔다.

/** 돌아온 대화 주소에 붙는 값 — 연결 카드 id. 그 대화가 하던 요청을 이어 간다 */
export const MAIL_RESUME_PARAM = "mailResume"
/** 메일 탭 주소의 돌아갈 곳 */
export const MAIL_BACK_PARAM = "back"
export const MAIL_BACK_KEY = "omnis:mail-connect-back"
/** 이만큼 지나면 돌아가지 않는다(연결을 그만두고 다른 날 메일 탭을 연 경우) */
export const MAIL_BACK_TTL_MS = 60 * 60_000

/** 같은 앱 안의 경로만 — 「/」 로 시작하고 「//」 · 「/\」 가 아닌 것 */
export function safeBack(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim()
  if (!s.startsWith("/") || s.startsWith("//") || s.startsWith("/\\") || s.length > 500) return null
  return s
}

export function mailConnectHref(back: string): string {
  const b = safeBack(back)
  return b ? `/mail?${MAIL_BACK_PARAM}=${encodeURIComponent(b)}` : "/mail"
}

/** 저장할 값 */
export function backRecord(back: string, now: number): string {
  return JSON.stringify({ back, at: now })
}

/** 저장한 값 → 돌아갈 곳(지났거나 틀리면 null) */
export function readBack(raw: string | null, now: number): string | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as { back?: unknown; at?: unknown }
    if (typeof v.at !== "number" || now - v.at > MAIL_BACK_TTL_MS || now < v.at - 60_000) return null
    return safeBack(typeof v.back === "string" ? v.back : null)
  } catch {
    return null
  }
}

/** 이어 갈 때 옴니스에게 보내는 글 */
export const MAIL_RESUME_TEXT = "메일 연결했어요. 하던 거 이어서 해 주세요."
