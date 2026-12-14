/**
 * 메일 연결 화면의 주소 칸 — 무엇을 채워 둘지 · 계정 이메일에 옮겨 적을지. DB 를 만지지 않는 판단만 둔다.
 */

/**
 * 시험용 주소인가 — RFC 2606 예약 도메인(example.com · .org · .net). 로컬 DB 는 이메일을 가린 사본이라
 * 계정 이메일이 user761f65@example.com 처럼 되어 있다. 연결 화면에서는 이메일이 없는 것으로 본다.
 */
export function isPlaceholderEmail(email: string | null | undefined): boolean {
  return /@(?:[^@\s]+\.)?example\.(?:com|org|net)$/i.test((email ?? "").trim())
}

export type AddressSource = "saved" | "account" | "none"

/**
 * 주소 칸 기본값 — ① 전에 연결에 성공해 저장해 둔 주소(다시 묻지 않는다) ② 계정 이메일(고칠 수 있게 채워 둠)
 * ③ 없으면 빈칸. 계정 이메일이 비었거나 시험용 주소면 빈칸으로 둔다.
 */
export function defaultMailAddress(saved: string | null | undefined, accountEmail: string | null | undefined): { address: string; source: AddressSource } {
  const s = (saved ?? "").trim()
  if (s) return { address: s, source: "saved" }
  const a = (accountEmail ?? "").trim()
  if (a && !isPlaceholderEmail(a)) return { address: a, source: "account" }
  return { address: "", source: "none" }
}

/** 계정 이메일이 비어 있을 때만 연결한 주소를 채운다 — 이미 다른 이메일이 있으면 덮어쓰지 않는다 */
export function shouldFillAccountEmail(current: string | null | undefined): boolean {
  return !(current ?? "").trim()
}
