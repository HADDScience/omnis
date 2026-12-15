import { test } from "node:test"
import assert from "node:assert/strict"
import { FILL_VERSION, fillGaps, mergeListed, nextChunk, remainingOf, withoutDone } from "./sync-plan"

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

test("빈 UID 메우기 — 서버에 있는데 캐시에 없는 것을 받을 목록에 더한다(lastUid 뒤 새 메일은 다음 목록이 맡는다)", () => {
  const s = { uidValidity: "0", lastUid: 10, pending: [9] }
  const filled = fillGaps(s, [2, 3, 5, 8, 9, 10, 11], [3, 8, 10])
  assert.deepEqual(filled.pending, [9, 5, 2])
  assert.equal(filled.filled, FILL_VERSION)
  // 빠진 것이 없으면 목록은 그대로, 판만 남긴다
  assert.deepEqual(fillGaps({ uidValidity: "0", lastUid: 3, pending: [] }, [1, 2, 3], [1, 2, 3]), { uidValidity: "0", lastUid: 3, pending: [], filled: FILL_VERSION })
})

test("처음 상한 — 90일치가 상한보다 많으면 최근 상한 통만(상한은 서비스가 넉넉히 준다)", () => {
  const uids = Array.from({ length: 900 }, (_, i) => i + 1)
  assert.equal(mergeListed(undefined, { uidValidity: "0", uids }, 5000).state.pending!.length, 900)
})

test("메우기 판은 다음 목록에도 남는다 — 매번 다시 메우지 않는다", () => {
  const { state } = mergeListed({ uidValidity: "0", lastUid: 5, pending: [], filled: FILL_VERSION }, { uidValidity: "0", uids: [6] }, 10)
  assert.equal(state.filled, FILL_VERSION)
})
