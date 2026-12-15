// 메일 가져오기 계획 — 폴더마다 「아직 받을 UID」(pending)를 남겨 두고 한 번에 몇 통씩 받는다.
// 한 요청이 오래 걸리지 않게(서버리스 시간 제한) 하고, 중간에 끊겨도 다음 요청이 이어 받는다. 서버 · 시험 공용(입출력 없음).
import type { FlagsState } from "./flags"

/** 읽음 맞추기 칸(flagsFull · flagsAt · modseq · storeQueue)은 lib/mail/flags.ts */
export interface FolderState extends FlagsState {
  uidValidity: string
  /** 목록에서 본 가장 큰 UID — 다음엔 이 뒤만 묻는다 */
  lastUid: number
  /** 아직 받지 않은 UID — 최근 것부터 */
  pending?: number[]
  /** 빈 UID 메우기를 이 판으로 마쳤다(FILL_VERSION) — 다르면 한 번 더 메운다 */
  filled?: number
}

/**
 * 빈 UID 메우기 판. 올리면 모든 계정이 다음 가져오기에서 한 번 메운다.
 * 1: 2026-12-15 — 첫 가져오기 200통 상한 · 연결 끊기 경합으로 건너뛴 받은편지함 메일
 */
export const FILL_VERSION = 1

/**
 * 메일 서버에 있는데(listed) 캐시에 없는(have) UID 를 받을 목록에 더한다 — 상한이나 끊기로 건너뛴 것을 다시 받는다.
 * 이미 받을 목록에 있는 것은 그대로, 최근 것부터
 */
export function fillGaps(state: FolderState, listed: number[], have: Iterable<number>): FolderState {
  const h = new Set(have)
  const missing = listed.filter((u) => !h.has(u) && u <= state.lastUid)
  return { ...state, pending: [...new Set([...(state.pending ?? []), ...missing])].sort((a, b) => b - a), filled: FILL_VERSION }
}

/**
 * 새로 본 UID 목록을 상태에 합친다.
 * - 처음이거나 폴더가 새로 만들어졌으면(uidValidity 가 바뀜) 최근 cap 통만 받을 목록으로 — reset 이면 그 폴더 캐시를 버린다
 * - 그 밖엔 새 UID 를 받을 목록 앞에 붙인다
 */
export function mergeListed(prev: FolderState | undefined, listed: { uidValidity: string; uids: number[] }, cap: number): { state: FolderState; reset: boolean } {
  const desc = (xs: number[]) => [...new Set(xs)].sort((a, b) => b - a)
  const reset = !!prev && prev.uidValidity !== listed.uidValidity
  if (!prev || reset) {
    const uids = desc(listed.uids)
    return { state: { uidValidity: listed.uidValidity, lastUid: uids[0] ?? 0, pending: uids.slice(0, cap) }, reset }
  }
  const fresh = listed.uids.filter((u) => u > prev.lastUid)
  return {
    state: { ...prev, lastUid: Math.max(prev.lastUid, ...fresh), pending: desc([...fresh, ...(prev.pending ?? [])]) },
    reset: false,
  }
}

/** 남은 UID 에서 이번에 받을 몇 통 */
export function nextChunk(state: FolderState, size: number): number[] {
  return (state.pending ?? []).slice(0, size)
}

export function withoutDone(state: FolderState, done: number[]): FolderState {
  const d = new Set(done)
  return { ...state, pending: (state.pending ?? []).filter((u) => !d.has(u)) }
}

export function remainingOf(states: (FolderState | undefined)[]): number {
  return states.reduce((n, s) => n + (s?.pending?.length ?? 0), 0)
}
