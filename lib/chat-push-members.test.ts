import assert from "node:assert/strict"
import test from "node:test"

// 「참여자만」 업무의 푸시 받는 사람 — 지시자 · 담당자만. 글을 쓴 사람 · 즐겨찾기 한 사람이라도 참여자가 아니면 뺀다(2026-12-28).
// 가짜 prisma 를 넣고 DB 없이 본다(lib/db 는 globalThis.prisma 를 먼저 쓴다)
let visibility: "PUBLIC" | "MEMBERS" = "MEMBERS"
;(globalThis as unknown as { prisma: unknown }).prisma = {
  task: { findUnique: async () => ({ visibility, instructorId: "lead", assignees: [{ userId: "intern-a" }] }) },
  chatMessage: { findMany: async () => [{ authorId: "lead" }, { authorId: "outsider-author" }] },
  chatRoomPref: { findMany: async () => [{ userId: "intern-a" }, { userId: "outsider-fav" }] },
}

test("「참여자만」 업무 — 글쓴이 · 즐겨찾기에서 참여자가 아닌 사람을 뺀다 (거부되어야 하는 경우)", async () => {
  visibility = "MEMBERS"
  const { audienceOf } = await import("@/lib/chat-push")
  const a = await audienceOf({ kind: "TASK", id: "t1", name: "인적사항" })
  assert.equal(a.kind, "TASK")
  if (a.kind !== "TASK") return
  assert.deepEqual(a.threadAuthorIds, ["lead"])
  assert.deepEqual(a.favoriteUserIds, ["intern-a"])
  const { chatCandidates } = await import("@/lib/notify-rules")
  assert.deepEqual([...new Set(chatCandidates(a))].sort(), ["intern-a", "lead"])
})

test("공개 업무 — 예전처럼 글쓴이 · 즐겨찾기도 받는다", async () => {
  visibility = "PUBLIC"
  const { audienceOf } = await import("@/lib/chat-push")
  const a = await audienceOf({ kind: "TASK", id: "t1", name: "공개" })
  if (a.kind !== "TASK") return assert.fail("TASK")
  assert.deepEqual(a.threadAuthorIds, ["lead", "outsider-author"])
  assert.deepEqual(a.favoriteUserIds, ["intern-a", "outsider-fav"])
})
