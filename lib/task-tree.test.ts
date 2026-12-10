/**
 * 업무 위계 — 고리 판정 · 빵부스러기 · 인턴 옮기기 판정. 실행: pnpm test:unit
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { breadcrumbFor, internMoveError, wouldCreateCycle } from "./task-tree"

// P1 → A → B → C → D, 그리고 옆 업무 X(A 아래)
const parents: Record<string, string | null> = { A: null, B: "A", C: "B", D: "C", E: "D", X: "A" }
const parentOf = (id: string) => parents[id]

test("자기 자신이나 자기 하위 아래로 옮기면 고리다", () => {
  assert.equal(wouldCreateCycle("B", "B", parentOf), true)
  assert.equal(wouldCreateCycle("B", "D", parentOf), true)
  assert.equal(wouldCreateCycle("A", "E", parentOf), true)
})

test("옆 · 위 · 맨 위로 옮기는 것은 고리가 아니다", () => {
  assert.equal(wouldCreateCycle("D", "X", parentOf), false)
  assert.equal(wouldCreateCycle("D", "A", parentOf), false)
  assert.equal(wouldCreateCycle("D", null, parentOf), false)
})

test("이미 고리가 있는 자료에서도 멈춘다", () => {
  const loop: Record<string, string> = { P: "Q", Q: "P" }
  assert.equal(wouldCreateCycle("Z", "P", (id) => loop[id]), true)
})

test("직원은 조상 전부, 인턴은 범위 안 조상만 끝에서부터 이어서", () => {
  const ancestors = ["A", "B", "C", "D"].map((id) => ({ id }))
  assert.deepEqual(breadcrumbFor(ancestors).map((a) => a.id), ["A", "B", "C", "D"])
  const scope = { taskIds: new Set(["D", "E"]) }
  assert.deepEqual(breadcrumbFor(ancestors, scope).map((a) => a.id), ["D"])
  // 범위 밖이 중간에 끼면 그 위는 범위 안이어도 잇지 않는다
  const gap = { taskIds: new Set(["A", "D"]) }
  assert.deepEqual(breadcrumbFor(ancestors, gap).map((a) => a.id), ["D"])
  assert.deepEqual(breadcrumbFor(ancestors, { taskIds: new Set<string>() }), [])
})

test("인턴은 범위 안에서만 옮기고, 맨 위로는 자기 업무만", () => {
  const scope = { taskIds: new Set(["D", "E", "F"]) }
  assert.equal(internMoveError({ scope, taskId: "E", parentId: "F", ownsTask: false }), null)
  assert.match(internMoveError({ scope, taskId: "E", parentId: "C", ownsTask: true }) ?? "", /상위 업무/)
  assert.match(internMoveError({ scope, taskId: "C", parentId: "D", ownsTask: true }) ?? "", /찾을 수 없/)
  assert.equal(internMoveError({ scope, taskId: "E", parentId: null, ownsTask: true }), null)
  assert.match(internMoveError({ scope, taskId: "E", parentId: null, ownsTask: false }) ?? "", /맨 위로/)
})
