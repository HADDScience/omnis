/**
 * 채팅 목록의 커서 두 개와 세대 — 폴링과 점프(날짜로 가기 · 검색 결과 · `#m-` 링크)가 서로를 덮지 않게 한다.
 *
 * 예전에는 커서가 하나(`lastFetchedAt`)였다. 점프 직전에 출발한 폴링이 점프가 끝난 뒤 도착하면
 * 최신 글을 점프 목록 끝에 붙이고 커서를 최신으로 옮겼다. 그러면 아래로 굴릴 때 `loadNewer` 가 최신 뒤부터 찾아
 * 0건을 받고 「다 따라잡았다」 며 점프를 끝냈다 — 점프 목록 끝과 최신 사이의 글은 다시 불러올 길이 없었다
 * (2026-12-08 전사방 11/24 13:58 → 12/7 17:16, 233건).
 *
 * 그래서
 * - 목록을 갈아 끼울 때마다 세대(`gen`)를 올린다. 요청은 출발할 때의 세대를 들고 가고, 돌아왔을 때 다르면 버린다
 * - 점프 중에는 `loadNewer` 가 폴링 커서가 아니라 점프 목록의 끝(`jumpEnd`)에서 잇는다.
 *   한 페이지가 안 차게 왔을 때(서버 최신까지 이었을 때)만 점프를 끝내고, 폴링은 그 끝에서 잇는다
 */
import { laterOf } from "./chat-cursor"

export type Edge = { createdAt: string; id: string }

export interface FeedCursors {
  /** 목록을 갈아 끼운 횟수 */
  gen: number
  /** 폴링 커서 — 마지막으로 받은 글. 비어 있으면 다음 폴링이 최신 한 페이지로 갈아 끼운다 */
  poll: Edge | null
  /** 점프 중이면 점프 목록의 끝. 점프 중이 아니면 null */
  jumpEnd: Edge | null
}

export const startCursors = (last: Edge | null): FeedCursors => ({ gen: 0, poll: last, jumpEnd: null })

export const isJumped = (c: FeedCursors) => c.jumpEnd !== null

/** 처음부터 다시 받는다(최신으로 · 업무 바꿈 · 점프 중 보내기 · 저장본이 너무 낡음) — 떠 있는 요청은 버려진다 */
export const restart = (c: FeedCursors): FeedCursors => ({ gen: c.gen + 1, poll: null, jumpEnd: null })

/** 점프 요청을 보낼 때 — 응답을 기다리는 사이에 도착하는 폴링도 버리도록 바로 세대를 올린다 */
export const beginJump = (c: FeedCursors): FeedCursors => ({ ...c, gen: c.gen + 1 })

/** 점프 응답을 목록에 반영한 뒤. 뒤가 더 있으면 점프 중이다 — 폴링을 쉬고 `loadNewer` 가 끝에서 잇는다 */
export function landJump(c: FeedCursors, last: Edge | null, hasMoreNewer: boolean): FeedCursors {
  if (!last) return { gen: c.gen + 1, poll: c.poll, jumpEnd: null }
  return { gen: c.gen + 1, poll: last, jumpEnd: hasMoreNewer ? last : null }
}

/** 출발할 때 세대 `started` 를 들고 간 응답을 지금 목록에 반영해도 되는가 */
export const sameGen = (c: FeedCursors, started: number) => c.gen === started

/** 폴링 응답 — 같은 세대이고 점프 중이 아닐 때만 받는다 */
export const pollAccepted = (c: FeedCursors, started: number) => sameGen(c, started) && !isJumped(c)

/** 폴링으로 받은 글 뒤 — 커서는 앞으로만 간다 */
export function afterPoll(c: FeedCursors, incoming: Edge[]): FeedCursors {
  const last = incoming.at(-1)
  return last ? { ...c, poll: laterOf(c.poll, last) } : c
}

/** `loadNewer` 가 이을 자리 — 점프 목록의 끝 */
export const newerCursor = (c: FeedCursors): Edge | null => c.jumpEnd

/**
 * `loadNewer` 응답 뒤. 한 페이지가 다 차면 아직 뒤가 있다 — 끝만 옮긴다.
 * 덜 차면 서버 최신까지 이은 것이다 — 점프를 끝내고 폴링이 그 끝에서 잇는다.
 */
export function afterNewer(c: FeedCursors, newer: Edge[], pageSize: number): { cursors: FeedCursors; ended: boolean } {
  const end = newer.at(-1) ?? c.jumpEnd
  if (newer.length < pageSize) return { cursors: { ...c, poll: laterOf(c.poll, end), jumpEnd: null }, ended: true }
  return { cursors: { ...c, poll: end, jumpEnd: end }, ended: false }
}
