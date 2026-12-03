import assert from "node:assert/strict"
import { test } from "node:test"
import { batchQuestion, holdReasonFor, nextBatch, type QueueRow } from "./queue-rules"

const row = (seq: number, userId = "a", heldReason: string | null = null): QueueRow => ({ id: `q${seq}`, seq, userId, heldReason })
const run = (status: string, roomId = "r", userId = "a") => ({ roomId, userId, status })

test("쌓인 글을 순서대로 한 묶음으로 낸다", () => {
  assert.deepEqual(nextBatch("r", [row(3), row(1), row(2)], []), { userId: "a", ids: ["q1", "q2", "q3"] })
})

test("답하는 중 · 승인 대기면 내지 않는다", () => {
  assert.equal(nextBatch("r", [row(1)], [run("RUNNING")]), null)
  assert.equal(nextBatch("r", [row(1)], [run("AWAITING_APPROVAL")]), null)
  // 남의 승인 대기 카드도 버리지 않는다
  assert.equal(nextBatch("r", [row(1)], [run("AWAITING_APPROVAL", "r", "b")]), null)
})

test("보낸 글이 빠지면 다시 내지 않는다 — 한 번만", () => {
  const rows = [row(1), row(2)]
  const first = nextBatch("r", rows, [])!
  assert.equal(nextBatch("r", rows.filter((r) => !first.ids.includes(r.id)), []), null)
})

test("사람별로 나누고 먼저 쌓인 사람부터", () => {
  const rows = [row(1, "b"), row(2, "a"), row(3, "b")]
  assert.deepEqual(nextBatch("r", rows, []), { userId: "b", ids: ["q1", "q3"] })
  assert.deepEqual(nextBatch("r", [row(2, "a")], []), { userId: "a", ids: ["q2"] })
})

test("다른 방에서 답을 받는 사람은 건너뛰고, 다른 방의 승인 대기는 막지 않는다", () => {
  const rows = [row(1, "b"), row(2, "a")]
  assert.equal(nextBatch("r", rows, [run("RUNNING", "x", "b")])!.userId, "a")
  assert.equal(nextBatch("r", [row(1, "b")], [run("RUNNING", "x", "b")]), null)
  assert.equal(nextBatch("r", [row(1, "b")], [run("AWAITING_APPROVAL", "x", "b")])!.userId, "b")
})

test("멈춘 글은 남고, 남의 글은 간다", () => {
  assert.equal(nextBatch("r", [row(1, "a", "STOPPED")], []), null)
  assert.deepEqual(nextBatch("r", [row(1, "a", "STOPPED"), row(2, "b")], []), { userId: "b", ids: ["q2"] })
})

test("멈춤 · 오류 · 상한만 큐를 멈춘다", () => {
  for (const s of ["STOPPED", "FAILED", "LIMIT"]) assert.equal(holdReasonFor(s), s)
  for (const s of ["DONE", "RUNNING", "AWAITING_APPROVAL", "CANCELLED"]) assert.equal(holdReasonFor(s), null)
})

test("묶은 글은 빈 줄로 잇고 첨부 이름을 제 글에 남긴다", () => {
  assert.equal(batchQuestion([{ content: "하나", fileNames: ["a.png"] }]), "하나")
  assert.equal(batchQuestion([{ content: "하나", fileNames: [] }, { content: "둘", fileNames: ["a.png"] }]), "하나\n\n둘\n(이 글의 첨부: a.png)")
})
