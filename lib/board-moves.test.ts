/** 업무 보드에서 옮긴 카드. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"

import { addMove, applyMoves, dropMove, pruneMoves } from "./board-moves"

type S = "TODO" | "IN_PROGRESS" | "REVIEW" | "DONE"
const t = (id: string, status: S) => ({ id, status })

// 서버 순서(최근 바뀐 순) — 완료가 앞에 많이 있고 옮길 카드 x 는 뒤에 있다
const server = [...Array.from({ length: 40 }, (_, i) => t(`d${i}`, "DONE")), t("x", "TODO"), t("y", "TODO")]
const column = (list: { id: string; status: S }[], s: S) => list.filter((c) => c.status === s).map((c) => c.id)

test("옮긴 카드는 받은 열의 맨 앞 — 앞 30장 안에 든다", () => {
  const shown = applyMoves(server, addMove<S>({}, "x", "DONE"))
  assert.equal(column(shown, "DONE")[0], "x")
  assert.deepEqual(column(shown, "TODO"), ["y"])
  // 옮기지 않은 카드는 서버 순서 그대로
  assert.deepEqual(column(shown, "DONE").slice(1, 4), ["d0", "d1", "d2"])
})

test("여러 장 — 가장 최근에 옮긴 것이 맨 앞, 다시 옮기면 그 상태로 맨 앞", () => {
  let m = addMove<S>({}, "x", "DONE")
  m = addMove(m, "y", "DONE")
  assert.deepEqual(column(applyMoves(server, m), "DONE").slice(0, 2), ["y", "x"])
  m = addMove(m, "x", "REVIEW")
  const shown = applyMoves(server, m)
  assert.deepEqual(column(shown, "REVIEW"), ["x"])
  assert.equal(column(shown, "DONE")[0], "y")
})

test("다른 카드의 응답 뒤 새로고침이 먼저 와도(서버가 아직 옛 상태) 옮긴 자리를 지킨다", () => {
  const m = addMove(addMove<S>({}, "x", "DONE"), "y", "DONE")
  // y 는 저장돼 서버가 DONE 을 내렸고, x 는 아직 응답 전이라 TODO 그대로
  const refreshed = [t("y", "DONE"), ...server.filter((c) => c.id !== "y")]
  const kept = pruneMoves(m, refreshed)
  assert.deepEqual(kept, { x: "DONE" })
  assert.equal(column(applyMoves(refreshed, kept), "DONE")[0], "x")
  assert.deepEqual(column(applyMoves(refreshed, kept), "TODO"), [])
})

test("서버가 따라오면 걷고, 바뀐 게 없으면 같은 객체", () => {
  const m = addMove<S>({}, "x", "DONE")
  assert.equal(pruneMoves(m, server), m)
  assert.deepEqual(pruneMoves(m, [t("x", "DONE")]), {})
  // 서버 목록에서 사라진(보관 · 필터 밖) 카드도 걷는다
  assert.deepEqual(pruneMoves(m, [t("y", "TODO")]), {})
  const none = {}
  assert.equal(pruneMoves(none, server), none)
})

test("실패하면 그 카드만 서버 자리 · 상태로 돌아간다", () => {
  const m = addMove(addMove<S>({}, "x", "DONE"), "y", "REVIEW")
  const after = applyMoves(server, dropMove(m, "x"))
  assert.deepEqual(column(after, "TODO"), ["x"])
  assert.deepEqual(column(after, "REVIEW"), ["y"])
  const same = {}
  assert.equal(dropMove(same, "x"), same)
})

test("상태와 함께 바뀌는 값은 move 가 채운다 — 완료 시각", () => {
  type T = { id: string; status: "TODO" | "DONE"; completedAt: string | null }
  const tasks: T[] = [{ id: "a", status: "TODO", completedAt: null }]
  const out = applyMoves(tasks, addMove<"TODO" | "DONE">({}, "a", "DONE"), (t, status) => ({ ...t, status, completedAt: status === "DONE" ? "now" : null }))
  assert.deepEqual(out, [{ id: "a", status: "DONE", completedAt: "now" }])
})
