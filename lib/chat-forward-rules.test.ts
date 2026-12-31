// 글 전달 규칙. 실행: pnpm test:unit — DB 를 쓰는 권한 시험은 tests/feature/chat-forward.spec.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { forwardContent, forwardFilePath, forwardRefusal, isSharedFilePath, type ForwardSourceRow } from "./chat-forward-rules"
import { nasPathOf } from "./file-source"

const base: ForwardSourceRow = { content: "안녕하세요", kind: "NORMAL", deletedAt: null, sourceId: null, authorId: "u1", external: false, roomKind: "GROUP", files: 0 }
const refuse = (over: Partial<ForwardSourceRow>, me = "u1") => forwardRefusal({ ...base, ...over }, me, "system")

test("보통 글 · 남의 글 · 카톡 바깥 사람 글 · 첨부만 있는 글은 전달한다", () => {
  assert.equal(refuse({}), null)
  assert.equal(refuse({}, "u2"), null)
  assert.equal(refuse({ authorId: "system", external: true, sourceId: "kakao:a" }), null)
  assert.equal(refuse({ content: "", files: 2 }), null)
  // 옛 화면이 첨부만 보낼 때 넣던 자리글
  assert.equal(refuse({ content: "[파일 1개 첨부]", files: 1 }), null)
})

test("지운 글 · 옴니스 글 · 옴니스 1:1 글 · 빈 글은 전달하지 않는다", () => {
  assert.match(refuse({ deletedAt: new Date() })!, /지운 글/)
  assert.match(refuse({ roomKind: "OMNIS_DM" })!, /옴니스와 나눈/)
  assert.match(refuse({ kind: "TASK_REBUILT" })!, /옴니스가 남긴/)
  assert.match(refuse({ authorId: "system" })!, /옴니스가 남긴/)
  assert.match(refuse({ content: "🤖 갱신" })!, /옴니스가 남긴/)
  assert.match(refuse({ content: "__TASK_CREATED__:t1" })!, /옴니스가 남긴/)
  assert.match(refuse({ content: " " })!, /내용이 없/)
  assert.match(refuse({ content: "Photo", sourceId: "kakao:a" })!, /첨부 원본/)
})

test("주간보고는 낸 사람만 전달한다", () => {
  assert.equal(refuse({ sourceId: "weekly-report:r1" }), null)
  assert.match(refuse({ sourceId: "weekly-report:r1" }, "u2")!, /주간보고/)
})

test("저장하는 글 — 한마디와 원래 쓴 사람이 글 안에 남는다", () => {
  assert.equal(forwardContent({ comment: null, authorName: "팀장", body: "원문" }), "[전달 · 팀장]\n원문")
  assert.equal(forwardContent({ comment: "참고요", authorName: "팀장", body: "원문" }), "참고요\n\n[전달 · 팀장]\n원문")
  assert.equal(forwardContent({ comment: null, authorName: "팀장", body: "" }), "[전달 · 팀장]")
})

test("첨부 주소 — 전달한 첨부만 표시가 있고, NAS 연결로 읽히지 않는다", () => {
  assert.equal(isSharedFilePath(forwardFilePath("f1")), true)
  assert.equal(isSharedFilePath("/api/files/f1/raw"), false)
  assert.equal(nasPathOf(forwardFilePath("f1")), null)
})
