// 메일 읽음(\Seen) 맞추기 계획 — 웍스와 옴니스 캐시의 읽음을 맞춘다. 서버 · 시험 공용(입출력 없음).
//   - 가져올 때 FLAGS 를 같이 받아 넣는다(service.ts)
//   - 이미 받은 메일은 FLAGS 만 다시 읽어 맞춘다 — 처음 한 번은 캐시 전부, 그 뒤엔 CONDSTORE 가 되면 바뀐 것만, 아니면 최근 FLAGS_RECENT_DAYS 일
//   - 옴니스에서 열거나 「안 읽음으로 표시」 한 것은 웍스에 STORE — 실패하면 storeQueue 에 두고 다음 가져오기가 다시 한다
// 웍스 IMAP 은 2026-12-15 에 CONDSTORE 를 알리지 않는다(CAPABILITY 에 없고 SELECT 가 NOMODSEQ) — 지금은 최근 N일 길로 돈다.

/** 캐시 전부를 한 번 맞추는 판. 올리면 모든 계정이 다음 가져오기에서 한 번 더 전부 맞춘다. 1: 2026-12-15 읽음 칸을 처음 넣음 */
export const FLAGS_VERSION = 1
/** 이보다 자주 FLAGS 를 다시 읽지 않는다 */
export const FLAGS_EVERY_MS = 60_000
/** CONDSTORE 가 없을 때 다시 읽는 범위 */
export const FLAGS_RECENT_DAYS = 14
/** 한 FETCH 에 묻는 UID 수 — 명령 줄이 길어지지 않게 */
export const FLAGS_CHUNK = 500

export interface FlagsState {
  /** 캐시 전부를 이 판으로 맞췄다(FLAGS_VERSION) */
  flagsFull?: number
  /** 마지막으로 FLAGS 를 읽은 때(ms) */
  flagsAt?: number
  /** CONDSTORE 의 HIGHESTMODSEQ — 있으면 다음엔 이 뒤에 바뀐 것만 묻는다 */
  modseq?: string
  /** 웍스에 아직 남기지 못한 읽음 바꿈 — 나중 것이 앞 것을 덮는다 */
  storeQueue?: { uid: number; seen: boolean }[]
}

export type FlagsPlan = "full" | "changed" | "recent"

/** 이번 가져오기에서 FLAGS 를 어떻게 읽을지 — null 이면 읽지 않는다 */
export function flagsPlan(s: FlagsState, now: number): FlagsPlan | null {
  if (s.flagsFull !== FLAGS_VERSION) return "full"
  if (s.flagsAt && now - s.flagsAt < FLAGS_EVERY_MS) return null
  return s.modseq ? "changed" : "recent"
}

/**
 * 서버 FLAGS 와 캐시를 견줘 바꿀 것 — 서버가 답한 UID 만 본다(답하지 않은 것은 그대로).
 * skip 은 옴니스에서 방금 바꿔 웍스에 아직 닿지 않았을 수 있는 UID — 서버 값으로 되돌리지 않는다
 */
export function seenDiff(cached: { uid: number; seen: boolean }[], server: { seen: number[]; unseen: number[] }, skip: Iterable<number> = []): { toSeen: number[]; toUnseen: number[] } {
  const no = new Set(skip)
  const s = new Set(server.seen)
  const u = new Set(server.unseen)
  const toSeen: number[] = []
  const toUnseen: number[] = []
  for (const r of cached) {
    if (no.has(r.uid)) continue
    if (!r.seen && s.has(r.uid)) toSeen.push(r.uid)
    else if (r.seen && u.has(r.uid)) toUnseen.push(r.uid)
  }
  return { toSeen, toUnseen }
}

/** 웍스에 남길 읽음 바꿈을 쌓는다 — 같은 UID 의 앞 것은 지운다 */
export function queueStore<S extends FlagsState>(s: S, uids: number[], seen: boolean): S {
  const set = new Set(uids)
  return { ...s, storeQueue: [...(s.storeQueue ?? []).filter((q) => !set.has(q.uid)), ...uids.map((uid) => ({ uid, seen }))] }
}

/** 웍스에 남긴 것을 뺀다 — 그 사이 반대로 바뀐 것(seen 이 다른 것)은 남긴다 */
export function dropStored<S extends FlagsState>(s: S, done: { uid: number; seen: boolean }[]): S {
  if (!done.length) return s
  const key = (q: { uid: number; seen: boolean }) => `${q.uid}:${q.seen}`
  const d = new Set(done.map(key))
  const rest = (s.storeQueue ?? []).filter((q) => !d.has(key(q)))
  if (rest.length) return { ...s, storeQueue: rest }
  const next: FlagsState = { ...s }
  delete next.storeQueue
  return next as S
}

/** UID 목록을 IMAP 범위 문자열로 — [1,2,3,7] → "1:3,7" */
export function uidRanges(uids: number[]): string {
  const xs = [...new Set(uids)].sort((a, b) => a - b)
  const out: string[] = []
  for (let i = 0; i < xs.length; ) {
    let j = i
    while (j + 1 < xs.length && xs[j + 1] === xs[j] + 1) j++
    out.push(i === j ? String(xs[i]) : `${xs[i]}:${xs[j]}`)
    i = j + 1
  }
  return out.join(",")
}

/** 목록을 n 개씩 */
export function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n))
  return out
}
