import { test } from "node:test"
import assert from "node:assert/strict"
import { chunks, dropStored, FLAGS_EVERY_MS, FLAGS_VERSION, flagsPlan, queueStore, seenDiff, uidRanges } from "./flags"
import { mergeListed, type FolderState } from "./sync-plan"

test("FLAGS 읽기 계획 — 처음엔 전부, 1분 안엔 쉬고, CONDSTORE 값이 있으면 바뀐 것만", () => {
  const now = 1_000_000
  assert.equal(flagsPlan({}, now), "full")
  assert.equal(flagsPlan({ flagsFull: FLAGS_VERSION - 1, flagsAt: now }, now), "full")
  assert.equal(flagsPlan({ flagsFull: FLAGS_VERSION, flagsAt: now - 1000 }, now), null)
  assert.equal(flagsPlan({ flagsFull: FLAGS_VERSION, flagsAt: now - FLAGS_EVERY_MS - 1 }, now), "recent")
  assert.equal(flagsPlan({ flagsFull: FLAGS_VERSION, flagsAt: now - FLAGS_EVERY_MS - 1, modseq: "42" }, now), "changed")
})

test("읽음 견주기 — 서버가 답한 것만 바꾸고, 옴니스에서 방금 바꾼 것은 건너뛴다", () => {
  const cached = [
    { uid: 1, seen: false },
    { uid: 2, seen: true },
    { uid: 3, seen: false },
    { uid: 4, seen: true },
    { uid: 5, seen: false },
  ]
  // 1: 웍스에서 읽음 → 읽음, 2: 웍스에서 안 읽음으로 → 안 읽음, 3·4: 같음, 5: 서버가 답하지 않음 → 그대로
  assert.deepEqual(seenDiff(cached, { seen: [1, 4], unseen: [2, 3] }), { toSeen: [1], toUnseen: [2] })
  // 2 는 옴니스에서 방금 읽음으로 바꿨다(웍스에 아직 안 닿음) — 되돌리지 않는다
  assert.deepEqual(seenDiff(cached, { seen: [1, 4], unseen: [2, 3] }, [2]), { toSeen: [1], toUnseen: [] })
})

test("웍스에 남길 읽음 — 같은 UID 는 나중 것만, 남긴 것만 뺀다", () => {
  const base: FolderState = { uidValidity: "0", lastUid: 9 }
  let s = queueStore(base, [3, 4], true)
  s = queueStore(s, [4], false)
  assert.deepEqual(s.storeQueue, [
    { uid: 3, seen: true },
    { uid: 4, seen: false },
  ])
  // 4 를 「읽음」 으로 남겼다는 결과는 지금 바람(안 읽음)과 달라 남긴다
  const after = dropStored(s, [
    { uid: 3, seen: true },
    { uid: 4, seen: true },
  ])
  assert.deepEqual(after.storeQueue, [{ uid: 4, seen: false }])
  // 다 남기면 칸이 없어진다
  assert.equal("storeQueue" in dropStored(after, [{ uid: 4, seen: false }]), false)
  assert.equal(dropStored(s, []), s)
})

test("읽음 칸은 다음 가져오기에도 남는다(폴더가 새로 만들어지면 처음부터)", () => {
  const prev = { uidValidity: "0", lastUid: 5, pending: [], flagsFull: FLAGS_VERSION, flagsAt: 1, storeQueue: [{ uid: 5, seen: true }] }
  assert.deepEqual(mergeListed(prev, { uidValidity: "0", uids: [6] }, 10).state.storeQueue, [{ uid: 5, seen: true }])
  assert.equal(mergeListed(prev, { uidValidity: "1", uids: [1] }, 10).state.flagsFull, undefined)
})

test("UID 범위 — 이어진 것은 a:b 로, 나눠 묻기", () => {
  assert.equal(uidRanges([7, 1, 2, 3, 3, 9, 10]), "1:3,7,9:10")
  assert.equal(uidRanges([5]), "5")
  assert.equal(uidRanges([]), "")
  assert.deepEqual(chunks([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]])
})
