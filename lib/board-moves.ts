// 업무 보드에서 옮긴 카드 — 서버 값이 따라올 때까지 화면이 들고 있는 상태.
//
// 서버는 업무를 최근 바뀐 순(updatedAt desc)으로 내리고, 보드 열은 앞 30장만 그린다(tasks-board.tsx COLUMN_FIRST).
// 옮긴 카드를 받은 자리 그대로 두고 상태만 바꾸면, 완료 열처럼 최근 카드가 많은 열에서는 31번째 뒤로 밀려 그려지지 않았다.
// 끌던 카드가 내려앉을 자리가 없으니 원래 칸으로 날아가 사라졌다가, 응답 뒤 새로 받은 목록(맨 위)에서야 나타났다(2026-12-15).
// 그래서 옮긴 카드는 열 맨 앞에 둔다 — 서버도 방금 바꾼 업무를 맨 앞에 내리므로 응답 뒤에 자리가 튀지 않는다.
// 옮긴 값은 서버 목록과 따로 들고 있다가 서버가 같은 상태를 내리면 걷는다 — 다른 카드의 응답 뒤 새로고침이 먼저 와도 덮이지 않는다.

/** 업무 id → 옮긴 상태. 넣은 순서가 옮긴 순서다 */
export type BoardMoves<S extends string> = Record<string, S>

/** 옮긴 카드를 앞에(최근 옮긴 것이 맨 앞) 그 상태로 두고, 나머지는 서버 순서 그대로. move 는 상태와 함께 바뀌는 값(완료 시각 등)을 채운다 */
export function applyMoves<S extends string, T extends { id: string; status: S }>(
  tasks: T[],
  moves: BoardMoves<S>,
  move: (t: T, status: S) => T = (t, status) => ({ ...t, status }),
): T[] {
  const ids = Object.keys(moves)
  if (ids.length === 0) return tasks
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const moved: T[] = []
  for (const id of ids.reverse()) {
    const t = byId.get(id)
    if (t) moved.push(t.status === moves[id] ? t : move(t, moves[id]))
  }
  return [...moved, ...tasks.filter((t) => !(t.id in moves))]
}

/** 옮긴 것 하나를 더한다 — 다시 옮긴 카드는 맨 뒤(가장 최근)로 */
export function addMove<S extends string>(moves: BoardMoves<S>, id: string, status: S): BoardMoves<S> {
  const next = { ...moves }
  delete next[id]
  next[id] = status
  return next
}

/** 옮기기 전(before)으로 — to 로 옮긴 그대로인 것만. 그 사이 다시 옮긴 카드는 두고, 앞서 옮겨 둔 값이 있었으면 그 값으로 */
export function undoMoves<S extends string>(moves: BoardMoves<S>, ids: readonly string[], to: S, before: BoardMoves<S>): BoardMoves<S> {
  return ids.reduce((next, id) => {
    if (next[id] !== to) return next
    return before[id] && before[id] !== to ? addMove(next, id, before[id]) : dropMove(next, id)
  }, moves)
}

/** 하나를 뺀다 — 실패해서 되돌릴 때 */
export function dropMove<S extends string>(moves: BoardMoves<S>, id: string): BoardMoves<S> {
  if (!(id in moves)) return moves
  const next = { ...moves }
  delete next[id]
  return next
}

/** 서버가 같은 상태를 내린 것(따라온 것) · 서버 목록에서 사라진 것은 걷는다. 바뀐 게 없으면 같은 객체 */
export function pruneMoves<S extends string>(moves: BoardMoves<S>, server: { id: string; status: S }[]): BoardMoves<S> {
  const ids = Object.keys(moves)
  if (ids.length === 0) return moves
  const status = new Map(server.map((t) => [t.id, t.status]))
  const keep = ids.filter((id) => status.has(id) && status.get(id) !== moves[id])
  if (keep.length === ids.length) return moves
  const next: BoardMoves<S> = {}
  for (const id of keep) next[id] = moves[id]
  return next
}
