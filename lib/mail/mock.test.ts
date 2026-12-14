import { test } from "node:test"
import assert from "node:assert/strict"
import { simpleParser } from "mailparser"
import { mockStore, mockTransport } from "./mock"
import { buildThreads } from "./thread"
import { classifyError } from "./transport"

const ok = { address: "me@haddscience.example", password: "mock-ok" }

test("목 서버 — 연결 시험의 세 가지 실패 이유", async () => {
  assert.deepEqual(await mockTransport.verify(ok), { ok: true })
  const reasons = await Promise.all(["틀림", "mock-imap-off", "mock-down"].map(async (p) => {
    const r = await mockTransport.verify({ ...ok, password: p })
    return r.ok ? "ok" : r.reason
  }))
  assert.deepEqual(reasons, ["auth", "imap-off", "network"])
})

test("오류 분류 — 웍스 · nodemailer 의 흔한 응답", () => {
  assert.equal(classifyError({ authenticationFailed: true, responseText: "Invalid credentials" }).reason, "auth")
  assert.equal(classifyError({ response: "535 5.7.8 Authentication failed" }).reason, "auth")
  assert.equal(classifyError({ code: "ETIMEDOUT", message: "timeout" }).reason, "network")
  assert.equal(classifyError({ responseText: "IMAP access is disabled" }).reason, "imap-off")
})

test("목 서버 — 처음엔 견본 전부, 다음엔 lastUid 뒤만. 보낸 메일은 보낸함에 붙는다", async () => {
  const first = await mockTransport.fetch(ok, "INBOX", { since: new Date(0), limit: 100 })
  assert.equal(first.messages.length, 4)
  const again = await mockTransport.fetch(ok, "INBOX", { uidValidity: first.uidValidity, lastUid: 4, since: new Date(0), limit: 100 })
  assert.equal(again.messages.length, 0)

  // 받은함 · 보낸함 견본이 스레드 둘로 묶인다(헤더로 하나, 헤더 없이 제목 + 상대로 하나)
  const sent = await mockTransport.fetch(ok, "SENT", { since: new Date(0), limit: 100 })
  const parsed = await Promise.all([...first.messages, ...sent.messages].map(async (m, i) => {
    const p = await simpleParser(m.source)
    const refs = Array.isArray(p.references) ? p.references : p.references ? [p.references] : []
    const addrs = (a: typeof p.to) => (Array.isArray(a) ? a : a ? [a] : []).flatMap((o) => o.value).map((v) => ({ address: v.address ?? "" }))
    return { id: `x${i}`, messageId: p.messageId ?? null, inReplyTo: typeof p.inReplyTo === "string" ? p.inReplyTo : null, references: refs, subject: p.subject ?? "", fromAddress: addrs(p.from)[0]?.address ?? "", to: addrs(p.to), cc: addrs(p.cc), date: p.date ?? new Date() }
  }))
  assert.equal(new Set(buildThreads(parsed, ok.address).values()).size, 2)

  await mockTransport.send(ok, Buffer.from("Subject: hi\r\n\r\nbody"), { from: ok.address, to: ["a@b.c"] })
  await mockTransport.appendSent(ok, Buffer.from("Subject: hi\r\n\r\nbody"))
  assert.equal(mockStore().outbox.length, 1)
  const after = await mockTransport.fetch(ok, "SENT", { uidValidity: sent.uidValidity, lastUid: 2, since: new Date(0), limit: 100 })
  assert.equal(after.messages.length, 1)
  await assert.rejects(() => mockTransport.send({ ...ok, password: "x" }, Buffer.from(""), { from: "", to: [] }))
})
