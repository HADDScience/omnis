"use client"

import { useCallback, useSyncExternalStore } from "react"

/**
 * 업무 묶음의 펼친 상태 — 이 기기에 기억한다. 목록과 보드가 같은 값을 쓴다.
 *
 * 서버와 첫 hydration 은 빈 값(모두 접힘)으로 그리고, 붙은 뒤 저장값으로 바뀐다(useSyncExternalStore).
 * 상세에서 뒤로 올 때는 hydration 이 아니라서 처음부터 저장값으로 그린다 — 줄 수가 바뀌며 보던 자리가 튀지 않는다.
 */
const KEY = "omnis:tasks-tree"
/** 지운 업무의 id 가 끝없이 쌓이지 않게 — 최근 것만 */
const MAX = 300

interface Saved {
  /** 펼친 상위 업무 id */
  open: readonly string[]
  /** 접은 머리 「<열>/<업무 id>」 — 상위가 다른 열에 있는 보드 묶음은 처음에 펼쳐 있다 */
  folded: readonly string[]
}
const EMPTY: Saved = { open: [], folded: [] }

let memo: Saved | null = null
const listeners = new Set<() => void>()

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [])

function read(): Saved {
  if (memo) return memo
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Saved> | null
    memo = { open: strings(raw?.open), folded: strings(raw?.folded) }
  } catch {
    // 저장소를 못 읽으면 모두 접힌 채로 둔다
    memo = EMPTY
  }
  return memo
}

function write(next: Saved) {
  memo = { open: next.open.slice(-MAX), folded: next.folded.slice(-MAX) }
  try {
    localStorage.setItem(KEY, JSON.stringify(memo))
  } catch {
    // 저장 실패는 이번 방문에만 영향이 있다
  }
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void) {
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY && e.key !== null) return
    memo = null
    listener()
  }
  listeners.add(listener)
  window.addEventListener("storage", onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener("storage", onStorage)
  }
}

const flip = (list: readonly string[], key: string) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key])

export function useTaskTreeOpen() {
  const saved = useSyncExternalStore(subscribe, read, () => EMPTY)
  const toggleOpen = useCallback((id: string) => write({ ...read(), open: flip(read().open, id) }), [])
  const toggleFolded = useCallback((key: string) => write({ ...read(), folded: flip(read().folded, key) }), [])
  /** 옮긴 카드가 접힌 묶음 속으로 사라지지 않게 — 그 위를 모두 편다 */
  const reveal = useCallback((open: readonly string[], unfold: readonly string[]) => {
    const now = read()
    const add = open.filter((id) => !now.open.includes(id))
    const folded = now.folded.filter((k) => !unfold.includes(k))
    if (add.length || folded.length !== now.folded.length) write({ open: [...now.open, ...add], folded })
  }, [])
  return { open: saved.open, folded: saved.folded, toggleOpen, toggleFolded, reveal }
}
