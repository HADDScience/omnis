import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

// 「참여자만」 업무는 검색 · AI 답변의 근거(EmbeddingChunk)에 들어가지 않는다(2026-12-28).
// 색인은 사람을 가리지 않고 찾히므로, 들어가는 순간 참여자가 아닌 사람의 search_knowledge · ask_omnis 답에 섞인다.
// 가짜 prisma 를 넣고 DB 없이 본다(lib/db 는 globalThis.prisma 를 먼저 쓴다)
const deleted: unknown[] = []
let msg: unknown = null
;(globalThis as unknown as { prisma: unknown }).prisma = {
  chatMessage: { findUnique: async () => msg },
  file: { findUnique: async () => null },
  embeddingChunk: {
    deleteMany: async (q: unknown) => { deleted.push(q); return { count: 0 } },
    createMany: async () => { throw new Error("색인하면 안 된다") },
  },
}
const row = (kind: string, visibility: "PUBLIC" | "MEMBERS" | null) => ({
  id: "m1", content: "주민등록번호 900101-1234567 보냅니다 인적사항 첨부합니다", kind: "NORMAL", deletedAt: null, externalSpeakerId: null,
  createdAt: new Date("2026-12-28T05:00:00Z"), author: { name: "인턴" }, room: { kind },
  task: visibility ? { name: "인적사항 받기", visibility } : null,
})

test("색인 대상 — 「참여자만」 업무의 글은 어느 방에 있든 넣지 않는다 (거부되어야 하는 경우)", async () => {
  const { indexableRoom } = await import("@/lib/embeddings")
  assert.equal(indexableRoom("TASK", { visibility: "MEMBERS" }), false)
  assert.equal(indexableRoom("COMPANY", { visibility: "MEMBERS" }), false)
  // 사람끼리 방은 예전처럼 넣지 않는다
  assert.equal(indexableRoom("DM", null), false)
  assert.equal(indexableRoom("GROUP", null), false)
  // 넣는 것 — 전사방 글, 공개 업무의 업무방 글
  assert.equal(indexableRoom("COMPANY", null), true)
  assert.equal(indexableRoom("COMPANY", { visibility: "PUBLIC" }), true)
  assert.equal(indexableRoom("TASK", { visibility: "PUBLIC" }), true)
  assert.equal(indexableRoom("TASK", null), false)
})

test("syncEmbeddings — 「참여자만」 업무방 글은 색인을 지우기만 하고 만들지 않는다 (거부되어야 하는 경우)", async () => {
  const { syncEmbeddings } = await import("@/lib/embeddings")
  msg = row("TASK", "MEMBERS")
  deleted.length = 0
  await syncEmbeddings("CHAT_MESSAGE", "m1")
  assert.deepEqual(deleted, [{ where: { source: "CHAT_MESSAGE", sourceId: "m1" } }])
})

test("업무 카드 색인은 거르는 클라이언트로 읽는다 — 「참여자만」 업무 카드는 읽히지 않아 색인되지 않는다", async () => {
  const { andPublic } = await import("@/lib/db")
  // 기존 AND 를 지우지 않고 PUBLIC 을 더한다
  assert.deepEqual(andPublic({ where: { id: "t1" } }), { where: { id: "t1", AND: [{ visibility: "PUBLIC" }] } })
  assert.deepEqual(andPublic({ where: { AND: [{ archived: false }] } }), { where: { AND: [{ archived: false }, { visibility: "PUBLIC" }] } })
  assert.deepEqual(andPublic({ where: { AND: { archived: false } } }), { where: { AND: [{ archived: false }, { visibility: "PUBLIC" }] } })
  assert.deepEqual(andPublic({}), { where: { AND: [{ visibility: "PUBLIC" }] } })
  const src = readFileSync("lib/embeddings.ts", "utf8")
  const body = src.slice(src.indexOf("async function buildTaskChunks"), src.indexOf("async function", src.indexOf("async function buildTaskChunks") + 10))
  assert.match(body, /await prisma\.task\.findUnique/)
  assert.doesNotMatch(body, /prismaAll/)
  // 기본 클라이언트가 모든 업무 읽기에 andPublic 을 건다
  const db = readFileSync("lib/db.ts", "utf8")
  for (const op of ["findMany", "findFirst", "findFirstOrThrow", "findUnique", "findUniqueOrThrow", "count", "aggregate", "groupBy"]) {
    assert.match(db, new RegExp(`${op}: \\(\\{ args, query \\}\\) => query\\(andPublic\\(args\\)`), op)
  }
})
