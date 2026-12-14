// 로그인이 끝난 채 화면을 쓰다 API 가 401 을 받을 때 — 순수 규칙(브라우저 감시는 components/layout/session-expiry-watch.tsx).
//
// 2026-12-14 09:41 운영: 앱을 다시 열었을 때 이미 세션이 비어 있었는데 화면은 업무 보드를 그대로 보여 줬고, 카드를 「완료」 로
// 옮기자 PATCH 가 401 을 받아 「상태 변경 실패」 만 떴다(mydocs/troubleshootings/session-expired-401.md).
// 이제 화면이 부른 앱 API 가 401 이면 세션을 한 번 물어보고, 정말 비었으면 한 번만 로그인 화면으로 보낸다.
//
// 401 이 곧 「로그인 끝남」 은 아니다 — 인턴은 닫힌 API 에서 401 을 받는다(lib/auth.ts auth()). 그래서 세션을 확인한다.

/** 이 응답이 「로그인이 끝났나」 를 물어볼 만한가 — 같은 오리진의 앱 API 가 401 일 때만. 로그인 자체(/api/auth)는 뺀다 */
export function shouldProbeSession(status: number, requestUrl: string, origin: string, basePath: string): boolean {
  if (status !== 401) return false
  let url: URL
  try {
    url = new URL(requestUrl, origin)
  } catch {
    return false
  }
  if (url.origin !== origin) return false
  const api = `${basePath}/api/`
  if (!url.pathname.startsWith(api)) return false
  return !url.pathname.startsWith(`${basePath}/api/auth/`)
}

/** /api/auth/session 의 답이 빈 세션인가 — 사람(user.id)이 없으면 비었다. 답을 못 읽었으면(네트워크) 비었다고 보지 않는다 */
export function sessionIsEmpty(body: unknown): boolean {
  if (body === null) return true
  if (typeof body !== "object") return false
  const user = (body as { user?: { id?: unknown } }).user
  return !user || typeof user.id !== "string" || user.id.length === 0
}

/**
 * 여러 요청이 한꺼번에 401 이어도 확인 · 이동은 한 번만. `probe` 는 세션이 비었는지 돌려주고, `expire` 는 알림 뒤 이동한다.
 * 확인했는데 세션이 살아 있으면(인턴의 닫힌 API 등) 다음 401 에 다시 확인한다.
 */
export function createSessionExpiryGate(probe: () => Promise<boolean>, expire: () => void) {
  let state: "idle" | "probing" | "expired" = "idle"
  return async function onUnauthorized(): Promise<void> {
    if (state !== "idle") return
    state = "probing"
    let empty = false
    try {
      empty = await probe()
    } catch {
      empty = false
    }
    if (!empty) {
      state = "idle"
      return
    }
    state = "expired"
    expire()
  }
}
