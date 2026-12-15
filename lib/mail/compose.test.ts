/** 회신 · 전달 만들기 · 숨은참조. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"
import nodemailer from "nodemailer"

import { envelopeRecipients, outgoingParts, quotedOriginal, type ReplySource } from "./compose"

const ME = "me@hadd.example"
const src: ReplySource = {
  messageId: "<m1@x>",
  references: ["<m0@x>"],
  subject: "견적 문의",
  fromAddress: "kim@ganabio.example",
  fromName: "김민수",
  to: [{ address: ME }, { name: "이지영", address: "jiyoung@ganabio.example" }],
  cc: [{ address: "boss@ganabio.example" }],
  date: new Date("2026-12-15T01:00:00Z"),
  text: "견적 부탁드립니다.",
}

test("받는 사람을 고치지 않은 회신 — 원 메일에서 만들고 인용을 붙인다", () => {
  const p = outgoingParts(src, ME, { kind: "reply", text: "보내 드리겠습니다." })
  assert.deepEqual(p.to, [{ name: "김민수", address: "kim@ganabio.example" }])
  assert.deepEqual(p.cc, [])
  assert.equal(p.subject, "RE: 견적 문의")
  assert.equal(p.text, `보내 드리겠습니다.\n\n${quotedOriginal(src)}`)
  assert.deepEqual(p.headers, { inReplyTo: "<m1@x>", references: ["<m0@x>", "<m1@x>"] })
})

test("전체답장 기본값 — 나를 빼고 원 받는 사람 · 참조를 참조로", () => {
  const p = outgoingParts(src, ME, { kind: "reply", all: true, text: "네" })
  assert.deepEqual(p.cc.map((a) => a.address), ["jiyoung@ganabio.example", "boss@ganabio.example"])
})

test("패널에서 고친 받는 사람 · 제목 · 본문(인용 포함)을 그대로 쓴다 — 인용을 두 번 붙이지 않는다", () => {
  const body = `확인했습니다.\n\n${quotedOriginal(src)}`
  const p = outgoingParts(src, ME, { kind: "reply", to: [{ address: "a@b.example" }], cc: [], subject: "RE: 견적 문의 (수정)", text: body, quoted: true })
  assert.deepEqual(p.to, [{ address: "a@b.example" }])
  assert.equal(p.subject, "RE: 견적 문의 (수정)")
  assert.equal(p.text, body)
  assert.equal(p.text.split("-----Original Message-----").length, 2)
})

test("전달 — 스레드 머리 없이 FW: 제목, 빈 제목은 기본값", () => {
  const p = outgoingParts(src, ME, { kind: "forward", to: [{ address: "x@y.example" }], cc: [], subject: "  ", text: "전달합니다" })
  assert.equal(p.subject, "FW: 견적 문의")
  assert.deepEqual(p.headers, {})
})

test("봉투 — 받는 사람 · 참조 · 숨은참조를 겹치지 않게 모두", () => {
  assert.deepEqual(
    envelopeRecipients([{ address: "a@x.example" }], [{ address: "A@x.example" }, { address: "b@x.example" }], [{ address: "secret@x.example" }]),
    ["a@x.example", "b@x.example", "secret@x.example"],
  )
})

test("숨은참조를 nodemailer 에 넘기면 머리에 남는다 — 그래서 봉투에만 넣는다(service.ts sendOnce)", async () => {
  const build = (extra: object) =>
    nodemailer.createTransport({ streamTransport: true, buffer: true }).sendMail({ from: ME, to: "a@x.example", subject: "s", text: "t", ...extra })
  // streamTransport 는 Bcc 머리를 지우지 않는다 — 넘기면 받는 사람 모두가 숨은참조를 본다
  const leaky = ((await build({ bcc: "secret@x.example" })).message as Buffer).toString("utf8")
  assert.equal(/^bcc:/im.test(leaky), true)
  // 보내는 방식: 머리에는 없고, 봉투에만
  const raw = ((await build({})).message as Buffer).toString("utf8")
  assert.equal(raw.includes("secret@x.example"), false)
  assert.ok(envelopeRecipients([{ address: "a@x.example" }], [], [{ address: "secret@x.example" }]).includes("secret@x.example"))
})
