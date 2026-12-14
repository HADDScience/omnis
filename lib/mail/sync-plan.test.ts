import { test } from "node:test"
import assert from "node:assert/strict"
import { mergeListed, nextChunk, remainingOf, withoutDone } from "./sync-plan"

test("처음 — 최근 cap 통만, 최근 것부터 받는다", () => {
  const { state, reset } = mergeListed(undefined, { uidValidity: "7", uids: [3, 1, 5, 4, 2] }, 3)
  assert.equal(reset, false)
  assert.deepEqual(state, { uidValidity: "7", lastUid: 5, pending: [5, 4, 3] })
  assert.deepEqual(nextChunk(state, 2), [5, 4])
  assert.deepEqual(withoutDone(state, [5, 4]).pending, [3])
})

test("다음 — 새 UID 를 앞에 붙이고, 남은 것은 이어서", () => {
  const prev = { uidValidity: "7", lastUid: 5, pending: [3] }
  const { state } = mergeListed(prev, { uidValidity: "7", uids: [6, 7] }, 3)
  assert.deepEqual(state, { uidValidity: "7", lastUid: 7, pending: [7, 6, 3] })
  // 예전 상태(pending 없음)도 읽는다
  assert.deepEqual(mergeListed({ uidValidity: "7", lastUid: 5 }, { uidValidity: "7", uids: [] }, 3).state.pending, [])
})

test("폴더가 새로 만들어지면(uidValidity 바뀜) 처음부터 — 캐시를 버린다", () => {
  const { state, reset } = mergeListed({ uidValidity: "7", lastUid: 9, pending: [] }, { uidValidity: "8", uids: [1, 2] }, 10)
  assert.equal(reset, true)
  assert.deepEqual(state, { uidValidity: "8", lastUid: 2, pending: [2, 1] })
})

test("남은 수 — 폴더 합", () => {
  assert.equal(remainingOf([{ uidValidity: "1", lastUid: 3, pending: [3, 2] }, undefined, { uidValidity: "1", lastUid: 1 }]), 2)
})
