// 업무 상세(/tasks/<id>)의 ← 가 갈 곳.
//
// 앱 안에서 들어왔으면 들어온 곳으로 — 채팅 글에서 왔으면 그 글 자리(#m-<글 id>), 목록 · 보드 · 홈이면 그 화면.
// 알림 · 링크로 바로 열었으면(앞에 앱 화면이 없으면) 그 업무의 방, 업무가 없으면 업무 목록.
// 들어온 곳은 탭의 sessionStorage 에 업무 주소별로 적어 둔다 — 새로고침해도 그대로고, 앱 밖 주소는 적지 않는다.

/** 업무 상세 주소면 업무 id. 업무 보드 · 목록 하위 화면(projects · overview)은 아니다 */
export function taskDetailId(pathname: string): string | null {
  const m = /^\/tasks\/([^/?#]+)\/?$/.exec(pathname)
  if (!m || m[1] === "projects" || m[1] === "overview") return null
  return decodeURIComponent(m[1])
}

/** 앱 안의 화면 주소인가 — 바깥 주소 · 프로토콜 상대 주소 · API · 로그인은 아니다 */
export function isInAppHref(href: string | null | undefined): href is string {
  if (!href || !href.startsWith("/") || href.startsWith("//")) return false
  const path = href.split(/[?#]/)[0]
  return !/^\/(api|login|logout)(\/|$)/.test(path)
}

/** ← 가 갈 곳 */
export function taskBackHref(taskId: string | null, from: string | null | undefined): string {
  if (isInAppHref(from) && taskDetailId(from.split(/[?#]/)[0]) !== taskId) return from
  return taskId ? `/chat/task/${encodeURIComponent(taskId)}` : "/tasks"
}

/** 업무 주소 → 들어온 곳 */
export type TaskOrigins = Record<string, string>

/** 너무 쌓이지 않게 — 최근 것만 */
export const MAX_ORIGINS = 30

export type Arrival = {
  /** 도착한 주소(pathname) */
  to: string
  /** 떠나온 화면 — pathname + search + hash. 첫 화면이면 null */
  from: string | null
  /**
   * 누를 때 잡아 둔 자리(채팅 글이면 #m-<id> 까지). to 가 있으면(업무 링크) 같은 주소로 갔을 때만,
   * null 이면(줄을 눌러 router.push 하는 화면) 어디로 갔든 쓴다 — 도착 뒤에 바뀐 주소(?view=…)까지 담는다
   */
  clicked?: { to: string | null; from: string } | null
  /** 뒤로 · 앞으로 가기(브라우저 · ←) — 이미 적힌 들어온 곳을 덮지 않는다 */
  revisit?: boolean
}

/** 도착할 때마다 — 업무 상세에 들어온 곳을 적는다. 바뀌지 않으면 같은 객체를 돌려준다 */
export function recordArrival(origins: TaskOrigins, a: Arrival): TaskOrigins {
  if (!taskDetailId(a.to) || a.revisit) return origins
  const from = a.clicked && (a.clicked.to === null || a.clicked.to === a.to) ? a.clicked.from : a.from
  // 같은 업무 안에서 주소만 바뀐 것(?thread=1 등)은 들어온 곳이 아니다
  if (!isInAppHref(from) || from.split(/[?#]/)[0] === a.to) return origins
  const next = { ...origins }
  delete next[a.to]
  next[a.to] = from
  const keys = Object.keys(next)
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_ORIGINS))) delete next[k]
  return next
}

/** 앱을 새로 열었을 때(새로고침 아님) 첫 화면 — 바로 들어온 것이라 옛 기록을 지운다 */
export function forgetDirect(origins: TaskOrigins, to: string): TaskOrigins {
  if (!(to in origins)) return origins
  const next = { ...origins }
  delete next[to]
  return next
}
