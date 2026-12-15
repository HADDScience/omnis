// nav 「채팅」 칸이 채팅 · 메일 가운데 어느 쪽을 가리키는지. 순수 함수 + 기기 저장(localStorage, 사람별). 시험: lib/chat-mail-side.test.ts

export type Side = "chat" | "mail"

export const sideKey = (userId: string) => `omnis:chat-mail-side:${userId}`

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

/**
 * 메일 점 — 받은함에 안 읽은 메일(웍스의 읽음과 맞춘 값)이 하나라도 있으면. 스레드 목록의 굵은 줄과 같은 기준이다.
 * 2026-12-15 까지는 「이 기기에서 본 날짜」 보다 새 메일이 있으면 켰다 — 웍스에서 읽은 메일에도 켜지고, 열지 않은 메일에도 꺼졌다
 */
export function mailUnread(unread: number | null | undefined): boolean {
  return (unread ?? 0) > 0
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
