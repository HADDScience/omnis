// 「옴니스가 지금 실행 중인가」 의 기준 한 곳 — 방 화면(lib/agent/service.ts)과 채팅 목록(lib/agent/running-rooms.ts)이 함께 쓴다.

/** 돌고 있다고 보는 시간. 이보다 오래 RUNNING 이면 죽은 실행으로 보고 새 글을 받는다 */
export const RUNNING_STALE_MS = 5 * 60 * 1000

/** 이 시각 뒤에 갱신된 RUNNING 만 살아 있다 */
export const runningCutoff = (now: number = Date.now()) => new Date(now - RUNNING_STALE_MS)

/** 답이 끝난 뒤 이만큼은 큐(queue.ts)가 쌓인 글을 넘겨받는 중으로 본다 — 푸시 · 첨부 읽기가 끼어 몇 초 걸릴 수 있다 */
export const HANDOVER_MS = 15_000
export const handoverCutoff = (now: number = Date.now()) => new Date(now - HANDOVER_MS)

/** 채팅 목록이 실행 중인 방을 다시 묻는 간격 */
export const RUNNING_POLL_MS = 3_000

/** 이만큼 새 답을 못 받으면(끊김 · 자리 비움) 멈춘 것으로 그린다 — 옛 답으로 테두리가 계속 돌지 않게 */
export const RUNNING_EXPIRE_MS = 12_000

const NONE: ReadonlySet<string> = new Set()

/** 새 답으로 바꾼다. 같은 방들이면 앞 것을 그대로 돌려준다(목록을 다시 그리지 않게). 모양이 다르면 멈춘 것 */
export function nextRunning(prev: ReadonlySet<string>, rooms: unknown): ReadonlySet<string> {
  const ids = Array.isArray(rooms) ? rooms.filter((r): r is string => typeof r === "string") : []
  if (ids.length === 0) return prev.size === 0 ? prev : NONE
  const next = new Set(ids)
  return next.size === prev.size && [...next].every((id) => prev.has(id)) ? prev : next
}
