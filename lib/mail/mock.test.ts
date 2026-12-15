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
  const listed = await mockTransport.list(ok, "INBOX", { since: new Date(0) })
  assert.deepEqual(listed.uids, [1, 2, 3, 4])
  assert.deepEqual((await mockTransport.list(ok, "INBOX", { afterUid: 4 })).uids, [])
  const first = await mockTransport.fetchUids(ok, "INBOX", listed.uids)
  assert.equal(first.messages.length, 4)
  assert.deepEqual((await mockTransport.fetchUids(ok, "INBOX", [2])).messages.map((m) => m.uid), [2])

  // 받은함 · 보낸함 견본이 스레드 둘로 묶인다(헤더로 하나, 헤더 없이 제목 + 상대로 하나)
  const sent = await mockTransport.fetchUids(ok, "SENT", (await mockTransport.list(ok, "SENT", { since: new Date(0) })).uids)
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
  assert.deepEqual((await mockTransport.list(ok, "SENT", { afterUid: 2 })).uids, [3])
  await assert.rejects(() => mockTransport.send({ ...ok, password: "x" }, Buffer.from(""), { from: "", to: [] }))
})

test("session — 한 로그인 안에서 두 폴더 목록과 원문을 받는다", async () => {
  const c = { address: "session-test@haddscience.example", password: "mock-ok" }
  const got = await mockTransport.session(c, async (s) => {
    const inbox = await s.list("INBOX", { since: new Date(0) })
    const sent = await s.list("SENT", { since: new Date(0) })
    const f = await s.fetchUids("INBOX", inbox.uids)
    return { inbox: inbox.uids.length, sent: sent.uids.length, fetched: f.messages.length, tried: f.tried.length }
  })
  assert.equal(got.fetched, got.inbox)
  assert.equal(got.tried, got.inbox)
  assert.ok(got.sent > 0)
  await assert.rejects(mockTransport.session({ ...c, password: "wrong" }, async () => 1))
})

test("읽음 — 받을 때 FLAGS 가 같이 오고, FLAGS 만 읽기 · 바꾸기(store)가 된다", async () => {
  const c = { address: "seen-test@haddscience.example", password: "mock-ok" }
  await mockTransport.session(c, async (s) => {
    const f = await s.fetchUids("INBOX", [1, 2])
    assert.deepEqual(f.messages.map((m) => [m.uid, m.seen]), [[1, true], [2, false]])
    assert.deepEqual(await s.flags("INBOX", { uids: [1, 2, 3] }), { seen: [1], unseen: [2, 3], modseq: null, condstore: false })
    await s.store("INBOX", [2], true)
    await s.store("INBOX", [1], false)
    const all = await s.flags("INBOX", { since: new Date(0) })
    assert.deepEqual([all.seen, all.unseen], [[2], [1, 3, 4]])
    // 보낸함은 모두 읽음
    assert.deepEqual((await s.flags("SENT", {})).unseen, [])
  })
  // store-down — 읽음 바꾸기만 실패한다
  const down = { address: "store-down-test@haddscience.example", password: "mock-ok" }
  await assert.rejects(mockTransport.session(down, (s) => s.store("INBOX", [2], true)))
  assert.equal((await mockTransport.session(down, (s) => s.flags("INBOX", { uids: [2] }))).unseen[0], 2)
})
