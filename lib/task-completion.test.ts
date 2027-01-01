import { test } from "node:test"
import assert from "node:assert/strict"
import { completionPatch, statusPatch, formatCompletedAt } from "./task-completion"

const AT = new Date("2026-12-15T05:20:00Z")

test("완료 시각 — 완료가 아니던 것을 완료로 바꾸면 그 시각, 이미 완료면 그대로, 풀면 비운다", () => {
  for (const before of ["TODO", "IN_PROGRESS", "REVIEW"]) assert.deepEqual(completionPatch(before, "DONE", AT), { completedAt: AT })
  assert.deepEqual(completionPatch("DONE", "DONE", AT), {})
  for (const after of ["TODO", "IN_PROGRESS", "REVIEW"]) assert.deepEqual(completionPatch("DONE", after, AT), { completedAt: null })
  // 상태를 건드리지 않는 저장은 아무것도 바꾸지 않는다
  assert.deepEqual(completionPatch("DONE", undefined, AT), {})
  assert.deepEqual(completionPatch("TODO", null, AT), {})
})

test("완료 시각 표시 — 서울 시각, 올해면 연도를 뺀다", () => {
  const now = new Date("2026-12-15T09:00:00Z")
  assert.equal(formatCompletedAt("2026-12-15T05:20:00Z", now), "12/15 14:20")
  // 서울로 넘어가면 날짜가 바뀐다
  assert.equal(formatCompletedAt("2026-03-01T15:05:00Z", now), "3/2 00:05")
  assert.equal(formatCompletedAt(new Date("2025-12-31T14:59:00Z"), now), "2025/12/31 23:59")
  // 서울 기준으로 해가 바뀐 직후의 올해 판정
  assert.equal(formatCompletedAt("2026-12-31T15:30:00Z", new Date("2026-12-31T16:00:00Z")), "1/1 00:30")
})

test("statusPatch — 완료는 끝난 시각, 진행 중은 시작 시각을 함께. 완료를 풀면 완료 시각을 비운다", () => {
  const at = new Date("2026-12-31T01:00:00Z")
  assert.deepEqual(statusPatch("TODO", "DONE", at), { status: "DONE", workEnd: at, completedAt: at })
  // 이미 완료면 처음 완료한 시각을 지킨다
  assert.deepEqual(statusPatch("DONE", "DONE", at), { status: "DONE", workEnd: at })
  assert.deepEqual(statusPatch("DONE", "IN_PROGRESS", at), { status: "IN_PROGRESS", workStart: at, completedAt: null })
  assert.deepEqual(statusPatch("TODO", "REVIEW", at), { status: "REVIEW", completedAt: null })
})
