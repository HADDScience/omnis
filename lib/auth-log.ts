// 인증 로그 — 운영에서 「쿠키는 있는데 세션이 비는」 순간을 남긴다(mydocs/troubleshootings/session-expired-401.md).
// 토큰 · 쿠키 값은 남기지 않는다: 오류 메시지에 섞여 와도 지운다. 사람은 id 로만 적는다.

const MAX = 300
/** JWT · JWE(점으로 이은 base64url 덩어리)와 긴 base64 조각 — 토큰 · 쿠키 값일 수 있다 */
const TOKENISH = /[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{4,}){1,4}|[A-Za-z0-9+/_=-]{40,}/g

export function redactSecrets(text: string): string {
  return text.replace(TOKENISH, "[redacted]").slice(0, MAX)
}

/** 오류 한 줄 요약 — 이름 · Auth.js 의 type · 메시지 · 원인 메시지까지만(원인 객체는 통째로 찍지 않는다) */
export function authErrorSummary(err: unknown): string {
  if (!(err instanceof Error)) return redactSecrets(String(err))
  const type = (err as { type?: unknown }).type
  const cause = (err as { cause?: unknown }).cause
  const causeMsg = cause instanceof Error ? `${cause.name}: ${cause.message}` : (cause as { err?: unknown } | undefined)?.err instanceof Error ? String((cause as { err: Error }).err.message) : ""
  const parts = [err.name, typeof type === "string" && type !== err.name ? `(${type})` : "", err.message, causeMsg ? `← ${causeMsg}` : ""]
  return redactSecrets(parts.filter(Boolean).join(" "))
}

/** 세션이 끊긴 까닭 — jwt 콜백이 빈 토큰을 돌려준 경우 */
export type SessionDropReason = "user-missing" | "inactive" | "access-expired"

export function sessionDropReason(user: { isActive: boolean; accessExpired: boolean } | null): SessionDropReason | null {
  if (!user) return "user-missing"
  if (!user.isActive) return "inactive"
  if (user.accessExpired) return "access-expired"
  return null
}
