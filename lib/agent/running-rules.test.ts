import assert from "node:assert/strict"
import { test } from "node:test"
import { HANDOVER_MS, handoverCutoff, nextRunning, RUNNING_EXPIRE_MS, RUNNING_POLL_MS, RUNNING_STALE_MS, runningCutoff } from "./running-rules"

test("5분 넘게 갱신되지 않은 실행은 기준 시각보다 앞이라 빠진다", () => {
  const now = Date.parse("2026-12-03T00:10:00Z")
  assert.equal(runningCutoff(now).toISOString(), "2026-12-03T00:05:00.000Z")
  assert.equal(RUNNING_STALE_MS, 300_000)
})

test("같은 방들이면 앞 것을 그대로 쓴다", () => {
  const prev = new Set(["a", "b"])
  assert.equal(nextRunning(prev, ["b", "a"]), prev)
  assert.deepEqual([...nextRunning(prev, ["b", "c"])], ["b", "c"])
})

test("끝났거나 답의 모양이 다르면 멈춘 것이다", () => {
  assert.equal(nextRunning(new Set(["a"]), []).size, 0)
  for (const bad of [undefined, null, "a", { a: 1 }, [1, null]]) assert.equal(nextRunning(new Set(["a"]), bad).size, 0)
  const empty = new Set<string>()
  assert.equal(nextRunning(empty, []), empty)
})

test("답이 한두 번 늦어도 꺼지지 않고, 끊기면 꺼진다", () => {
  assert.ok(RUNNING_EXPIRE_MS > RUNNING_POLL_MS * 2)
  assert.ok(RUNNING_EXPIRE_MS < 30_000)
})

test("큐가 넘겨받는 시간은 짧다 — 나가지 못한 글 때문에 오래 켜져 있지 않게", () => {
  const now = Date.parse("2026-12-03T00:10:00Z")
  assert.equal(handoverCutoff(now).toISOString(), "2026-12-03T00:09:45.000Z")
  assert.ok(HANDOVER_MS < RUNNING_STALE_MS / 10)
})
