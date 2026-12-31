"use client"

import { useCallback, useSyncExternalStore } from "react"
import { useCurrentUser } from "@/components/layout/current-user"
import { apiUrl } from "@/lib/base-path"
import { CHILDREN_MOVE_KEY, type ChildrenMove } from "@/lib/task-children-move"

/**
 * 보드에서 상위 업무를 옮길 때 하위 업무를 어떻게 할지 — 사람별 선택. 정본은 서버(User.workspaceLayout)라 기기를 바꿔도 같다.
 * 첫 값은 서버가 화면과 함께 내려 준다. 이 창에서 바꾼 값은 여기 들고 있는다 — 뒤로 가기는 바꾸기 전에 받은 화면을 다시 쓴다.
 */
let changed: { userId: string | null; value: ChildrenMove } | null = null
const listeners = new Set<() => void>()
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}

/** 저장. 실패하면 false — 고른 값은 이 창에서만 쓰인다 */
async function store(value: ChildrenMove): Promise<boolean> {
  const res = await fetch(apiUrl("/api/workspace-layout"), {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ patch: { [CHILDREN_MOVE_KEY]: value } }),
  }).catch(() => null)
  return res?.ok === true
}

export function useChildrenMove(initial: ChildrenMove): { choice: ChildrenMove; choose: (next: ChildrenMove) => Promise<boolean> } {
  const { userId } = useCurrentUser()
  const choice = useSyncExternalStore(
    subscribe,
    () => (changed && changed.userId === userId ? changed.value : initial),
    () => initial,
  )
  const choose = useCallback(
    (value: ChildrenMove) => {
      changed = { userId, value }
      listeners.forEach((l) => l())
      return store(value)
    },
    [userId],
  )
  return { choice, choose }
}
