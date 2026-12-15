/** 임시보관 MIME — 저장한 것을 그대로 다시 연다. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"

import { emptyDraft } from "./compose-draft"
import { buildDraftMime, parseDraftMime } from "./imap-draft"

const ME = { name: "정우창", address: "me@hadd.example" }

test("새 메일 — 받는 사람 · 참조 · 숨은참조 · 제목 · 본문 · 첨부 id 가 그대로 돌아온다", async () => {
  const d = emptyDraft({
    to: "김민수 (가나바이오) <minsu@ganabio.example>, a@x.example, ",
    cc: "이지영 <jy@ganabio.example>",
    bcc: "secret@partner.example",
    subject: "견적 — 2차",
    text: "안녕하세요.\n견적 보내 드립니다.",
    files: [{ fileId: "f-1", name: "견적서.pdf", size: 3 }],
  })
  const raw = await buildDraftMime(ME, d, [{ filename: "견적서.pdf", contentType: "application/pdf", content: Buffer.from("%PDF") }])
  // 숨은참조도 머리에 남는다 — 보내지 않는 사본이라 다시 열 때 필요하다
  assert.match(raw.toString("utf8"), /^Bcc: secret@partner\.example/m)
  const { draft, fileIds, summary } = await parseDraftMime(raw)
  assert.equal(draft.kind, "new")
  assert.equal(draft.to, "김민수 (가나바이오) <minsu@ganabio.example>, a@x.example, ")
  assert.equal(draft.cc, "이지영 <jy@ganabio.example>, ")
  assert.equal(draft.bcc, "secret@partner.example, ")
  assert.equal(draft.subject, "견적 — 2차")
  assert.equal(draft.text, "안녕하세요.\n견적 보내 드립니다.")
  assert.deepEqual(fileIds, ["f-1"])
  assert.deepEqual(summary.to, ["김민수 (가나바이오)", "a@x.example"])
  assert.equal(summary.attachments, 1)
})

test("답장 — 회신 대상 · 인용을 나눠 돌려준다", async () => {
  const quote = "-----Original Message-----\nFrom: 김민수 <minsu@ganabio.example>\nSubject: 견적\n\n견적 부탁드립니다."
  const d = emptyDraft({ kind: "all", threadId: "t-1", messageId: "m-1", to: "minsu@ganabio.example", subject: "RE: 견적", text: "네, 보내 드리겠습니다.", quote })
  const { draft } = await parseDraftMime(await buildDraftMime(ME, d))
  assert.equal(draft.kind, "all")
  assert.equal(draft.threadId, "t-1")
  assert.equal(draft.messageId, "m-1")
  assert.equal(draft.text, "네, 보내 드리겠습니다.")
  assert.equal(draft.quote, quote)
})

test("웍스에서 만든 임시보관(옴니스 머리 없음) — 새 메일로 연다", async () => {
  const raw = Buffer.from("From: me@hadd.example\nTo: a@x.example\nSubject: 웍스에서 쓴 것\nContent-Type: text/plain; charset=utf-8\n\n본문\n")
  const { draft, fileIds } = await parseDraftMime(raw)
  assert.equal(draft.kind, "new")
  assert.equal(draft.to, "a@x.example, ")
  assert.equal(draft.text, "본문")
  assert.deepEqual(fileIds, [])
})
