// nav 「채팅」 칸이 채팅 · 메일 가운데 어느 쪽을 가리키는지. 순수 함수 + 기기 저장(localStorage, 사람별). 시험: lib/chat-mail-side.test.ts

export type Side = "chat" | "mail"

export const sideKey = (userId: string) => `omnis:chat-mail-side:${userId}`
export const mailSeenKey = (userId: string) => `omnis:mail-seen:${userId}`
/** 메일 화면이 「여기까지 봤다」 를 남기면 nav 가 점을 다시 본다 */
export const MAIL_SEEN_EVENT = "omnis:mail-seen"

/** 지금 주소가 정하면 그쪽, 아니면 마지막으로 고른 쪽 */
export function sideFor(pathname: string, stored: string | null): Side {
  if (pathname === "/mail" || pathname.startsWith("/mail/")) return "mail"
  if (pathname === "/" || pathname === "/chat" || pathname.startsWith("/chat/")) return "chat"
  return stored === "mail" ? "mail" : "chat"
}

/** 목록 맨 위(방 · 스레드 · 쓰기를 열지 않은 화면)인가 — 여기서 칸을 다시 누르면 지금은 아무 일도 없다 */
export function atSideRoot(pathname: string, search: string): boolean {
  if (pathname === "/chat" || pathname === "/") return true
  if (pathname !== "/mail") return false
  const q = new URLSearchParams(search)
  return !q.get("t") && !q.get("compose")
}

/** 메일 점 — 본 때보다 새 받은 메일이 있으면. 본 적이 없으면(처음) 점을 달지 않는다 */
export function mailUnread(latestAt: string | null, seenAt: string | null): boolean {
  if (!latestAt || !seenAt) return false
  return latestAt > seenAt
}

/** 채팅 점 — 알림을 끈 방은 빼고 안 읽은 방이 하나라도 있으면 */
export function chatUnread(rooms: { unread: number; muted?: boolean }[]): boolean {
  return rooms.some((r) => r.unread > 0 && !r.muted)
}

export function readStore(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}
export function writeStore(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // 사생활 보호 모드 등 — 기억하지 못할 뿐이다
  }
}

/** 메일 화면에서 — 이 날짜까지 봤다. 더 늦은 값만 남긴다 */
export function markMailSeen(userId: string | null, latestAt: string | null) {
  if (!userId || !latestAt) return
  const prev = readStore(mailSeenKey(userId))
  if (prev && prev >= latestAt) return
  writeStore(mailSeenKey(userId), latestAt)
  window.dispatchEvent(new Event(MAIL_SEEN_EVENT))
}
