import { test } from "node:test"
import assert from "node:assert/strict"
import { epochProof, epochProofMatches, epochStale, tokenEpoch } from "./session-epoch"

test("세대를 싣지 않은 세션은 0 세대 — 기능 전 세션은 그대로 산다", () => {
  assert.equal(tokenEpoch(undefined), 0)
  assert.equal(tokenEpoch("3"), 0)
  assert.equal(tokenEpoch(-1), 0)
  assert.equal(tokenEpoch(2), 2)
  assert.equal(epochStale(undefined, 0), false)
  assert.equal(epochStale(undefined, 1), true, "버튼을 누른 뒤에는 옛 세션이 끊긴다")
  assert.equal(epochStale(1, 1), false)
})

test("증표는 사람 · 세대 · 키가 모두 맞아야 한다", () => {
  const p = epochProof("u1", 3, "k")
  assert.equal(epochProofMatches("u1", 3, p, "k"), true)
  assert.equal(epochProofMatches("u2", 3, p, "k"), false)
  assert.equal(epochProofMatches("u1", 4, p, "k"), false)
  assert.equal(epochProofMatches("u1", 3, p, "other"), false)
  assert.equal(epochProofMatches("u1", 3, undefined, "k"), false)
  assert.equal(epochProofMatches("u1", 3, p, ""), false)
  assert.throws(() => epochProof("u1", 3, ""))
})
