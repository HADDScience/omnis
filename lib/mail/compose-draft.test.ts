/** 메일 작성 패널의 초안. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"

import { appendAddr, canSend, draftFrom, emptyDraft, formatAddr, hasContent, parseSavedDraft, sendFields, type SourceMessage } from "./compose-draft"

const ME = "me@hadd.example"
const msg: SourceMessage = {
  id: "m1",
  fromName: "김민수 (가나바이오)",
  fromAddress: "kim@ganabio.example",
  to: [{ address: ME }, { name: "이지영", address: "jiyoung@ganabio.example" }],
  cc: [],
  date: "2026-12-15T01:00:00.000Z",
  subject: "견적 문의",
  body: "견적 부탁드립니다.",
  quoted: "",
  attachments: [{}, {}],
}

test("이름에 쉼표 · 꺾쇠가 있으면 따옴표로 — 서버가 그대로 읽는 꼴", () => {
  assert.equal(formatAddr({ name: "김민수", address: "k@x.example" }), "김민수 <k@x.example>")
  assert.equal(formatAddr({ name: "Kim, Minsu", address: "k@x.example" }), '"Kim, Minsu" <k@x.example>')
  assert.equal(formatAddr({ name: null, address: "k@x.example" }), "k@x.example")
})

test("답장 — 보낸 사람 · RE: 제목 · 인용을 채운다", () => {
  const d = draftFrom("reply", "t1", msg, ME)
  assert.equal(d.to, "김민수 (가나바이오) <kim@ganabio.example>")
  assert.equal(d.cc, "")
  assert.equal(d.subject, "RE: 견적 문의")
  assert.match(d.quote, /^-----Original Message-----/)
  assert.match(d.quote, /견적 부탁드립니다\.$/)
  assert.equal(hasContent(d, d), false)
})

test("전체답장 — 나를 뺀 나머지가 참조로", () => {
  assert.equal(draftFrom("all", "t1", msg, ME).cc, "이지영 <jiyoung@ganabio.example>")
})

test("전달 — 받는 사람은 비우고 FW: 제목, 원 첨부 수", () => {
  const d = draftFrom("forward", "t1", msg, ME)
  assert.equal(d.to, "")
  assert.equal(d.subject, "FW: 견적 문의")
  assert.equal(d.forwardFiles, 2)
})

test("추천을 누르면 받는 사람 칸에 붙는다 — 이미 있으면 그대로", () => {
  const once = appendAddr("", { name: "허채정", address: "chj@hadd.example" })
  assert.equal(once, "허채정 <chj@hadd.example>, ")
  assert.equal(appendAddr(once, { name: "허채정", address: "CHJ@hadd.example" }), once)
  assert.equal(appendAddr("a@x.example", { address: "b@x.example" }), "a@x.example, b@x.example, ")
})

test("보내기 칸 — 회신은 인용을 본문 뒤에 붙여 quoted=1, 숨은참조도 싣는다", () => {
  const d = { ...draftFrom("reply", "t1", msg, ME), text: "보내 드리겠습니다.\n", bcc: "boss@hadd.example" }
  const f = Object.fromEntries(sendFields(d, ["f1"]))
  assert.equal(f.kind, "reply")
  assert.equal(f.quoted, "1")
  assert.equal(f.all, "0")
  assert.equal(f.bcc, "boss@hadd.example")
  assert.equal(f.text, `보내 드리겠습니다.\n\n${d.quote}`)
  assert.equal(f.fileIds, "f1")
  // 인용을 지웠으면 본문만
  assert.equal(Object.fromEntries(sendFields({ ...d, quote: "" }, [])).text, "보내 드리겠습니다.\n")
  // 새 메일은 스레드 칸이 없다
  assert.equal(Object.fromEntries(sendFields(emptyDraft({ to: "a@x.example", subject: "s" }), [])).threadId, undefined)
})

test("보내기 가능 — 받는 사람이 없으면 흐리다", () => {
  assert.equal(canSend(emptyDraft({ subject: "s" })), false)
  assert.equal(canSend(emptyDraft({ to: " , ", subject: "s" })), false)
  assert.equal(canSend(emptyDraft({ to: "a@x.example", subject: "s" })), true)
  assert.equal(canSend(draftFrom("reply", "t", msg, ME)), false)
  assert.equal(canSend({ ...draftFrom("reply", "t", msg, ME), text: "네" }), true)
})

test("쓴 것 — 본문 · 첨부 · 고친 받는 사람", () => {
  assert.equal(hasContent(emptyDraft()), false)
  assert.equal(hasContent(emptyDraft({ text: " " })), false)
  assert.equal(hasContent(emptyDraft({ to: "a@x.example" })), true)
  assert.equal(hasContent(emptyDraft({ files: [{ fileId: "f", name: "a.pdf", size: 1 }] })), true)
})

test("저장본 — 깨졌거나 모양이 다르면 버린다", () => {
  const d = { ...emptyDraft({ to: "a@x.example", text: "안녕하세요" }), files: [{ fileId: "f", name: "a.pdf", size: 3 }] }
  assert.deepEqual(parseSavedDraft(JSON.stringify({ draft: d, open: false })), { draft: { ...d, threadId: undefined, messageId: undefined, forwardFiles: undefined }, open: false })
  assert.equal(parseSavedDraft("{"), null)
  assert.equal(parseSavedDraft(JSON.stringify({ draft: { kind: "evil" } })), null)
  assert.equal(parseSavedDraft(null), null)
})

test("인용을 서버가 붙이는 회신(메일 초안 카드) — quoted 를 보내지 않는다", () => {
  const d = emptyDraft({ kind: "reply", threadId: "t1", messageId: "m1", to: "a@x.example", text: "네", serverQuote: true })
  const f = Object.fromEntries(sendFields(d, []))
  assert.equal(f.kind, "reply")
  assert.equal(f.quoted, undefined)
  assert.equal(f.text, "네")
  assert.equal(parseSavedDraft(JSON.stringify({ draft: d }))?.draft.serverQuote, true)
})

import { addTokens, commitTyping, pastedTokens, pickInto, recipientSummary, removeChip, splitField } from "./compose-draft"

test("칩 — 확정된 칩과 치는 중인 글자를 나눈다", () => {
  assert.deepEqual(splitField(""), { chips: [], typing: "" })
  assert.deepEqual(splitField("김민수 <k@x.example>, b@x.example, 노혜"), { chips: ["김민수 <k@x.example>", "b@x.example"], typing: "노혜" })
  assert.deepEqual(splitField("a@x.example, "), { chips: ["a@x.example"], typing: "" })
})

test("칩 — 확정 · 빼기 · 추천 넣기 · 붙여넣기", () => {
  assert.equal(commitTyping("a@x.example, b@x.example"), "a@x.example, b@x.example, ")
  assert.equal(commitTyping("a@x.example, "), "a@x.example, ")
  assert.equal(removeChip("a@x.example, b@x.example, 치는", 0), "b@x.example, 치는")
  assert.equal(removeChip("a@x.example, ", 0), "")
  assert.equal(pickInto("a@x.example, 노혜", { name: "노혜린", address: "nh@hadd.example" }), "a@x.example, 노혜린 <nh@hadd.example>, ")
  assert.equal(pickInto("nh@hadd.example, 노", { name: "노혜린", address: "NH@hadd.example" }), "nh@hadd.example, ")
  assert.deepEqual(pastedTokens("a@x.example b@y.example; 김민수 <k@x.example>\nc@z.example"), ["a@x.example", "b@y.example", "김민수 <k@x.example>", "c@z.example"])
  assert.equal(addTokens("a@x.example, 치", ["b@y.example"]), "a@x.example, b@y.example, ")
})

test("접힌 받는 사람 한 줄 — 「노혜린 외 3명」", () => {
  assert.equal(recipientSummary({ to: "", cc: "", bcc: "" }), "")
  assert.equal(recipientSummary({ to: "노혜린 <nh@hadd.example>, ", cc: "", bcc: "" }), "노혜린")
  assert.equal(recipientSummary({ to: "노혜린 <nh@hadd.example>, a@x.example, ", cc: "b@x.example, ", bcc: "치는중@x.example" }), "노혜린 외 3명")
})
