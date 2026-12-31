/** 보드에서 상위 업무를 옮길 때 하위 업무 — 옮길 것 가르기 · 저장된 선택 · 조사. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"
import { addMove, undoMoves, type BoardMoves } from "@/lib/board-moves"
import { childrenMoveFrom, planChildren, toStatus, type ChildRow } from "@/lib/task-children-move"

const row = (id: string, status: string, extra: Partial<ChildRow> = {}): ChildRow => ({ id, status, archived: false, allowed: true, ...extra })

test("목표와 다른 상태의 하위만 옮긴다 — 이미 그 상태 · 보관 · 완료는 뺀다", () => {
  const rows = [row("a", "TODO"), row("b", "IN_PROGRESS"), row("c", "REVIEW"), row("d", "DONE"), row("e", "TODO", { archived: true })]
  assert.deepEqual(planChildren(rows, "REVIEW"), { ids: ["a", "b"], blocked: 0 })
  assert.deepEqual(planChildren(rows, "DONE"), { ids: ["a", "b", "c"], blocked: 0 })
})

test("완료된 하위는 어느 칸으로 옮겨도 되돌리지 않는다", () => {
  for (const to of ["TODO", "IN_PROGRESS", "REVIEW", "DONE"]) assert.deepEqual(planChildren([row("d", "DONE")], to), { ids: [], blocked: 0 })
})

test("권한 없는 하위는 옮기지 않고 수만 센다 — 옮길 필요가 없던 것은 세지 않는다", () => {
  const no = { allowed: false }
  const rows = [row("a", "TODO"), row("x", "TODO", no), row("y", "REVIEW", no), row("z", "DONE", no), row("w", "TODO", { ...no, archived: true })]
  assert.deepEqual(planChildren(rows, "REVIEW"), { ids: ["a"], blocked: 1 })
})

test("저장된 선택 — 없거나 이상하면 매번 묻기", () => {
  for (const v of [null, undefined, [], "with", {}, { boardMoveChildren: "always" }]) assert.equal(childrenMoveFrom(v), "ask", JSON.stringify(v))
  assert.equal(childrenMoveFrom({ navCollapsed: true, boardMoveChildren: "with" }), "with")
  assert.equal(childrenMoveFrom({ boardMoveChildren: "only" }), "only")
})

test("칸 이름 뒤 조사", () => {
  assert.deepEqual(["할 일", "진행 중", "리뷰", "완료"].map(toStatus), ["할 일로", "진행 중으로", "리뷰로", "완료로"])
})

test("되돌리기 — 그 사이 다시 옮긴 카드는 두고, 앞서 옮겨 둔 값이 있으면 그 값으로", () => {
  const before: BoardMoves<string> = { p: "TODO" }
  let m: BoardMoves<string> = addMove(addMove(before, "c", "DONE"), "p", "DONE")
  assert.deepEqual(undoMoves<string>(m, ["c", "p"], "DONE", before), { p: "TODO" })
  m = addMove(m, "c", "REVIEW")
  assert.deepEqual(undoMoves<string>(m, ["c", "p"], "DONE", {}), { c: "REVIEW" })
})
