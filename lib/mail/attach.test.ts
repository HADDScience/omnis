import { test } from "node:test"
import assert from "node:assert/strict"
import { checkMailFiles, MAIL_ATTACH_LIMIT, MAIL_ATTACH_MAX_FILES, parseFileIds, pickWithinLimit, type MailFileRow } from "./attach"

const MB = 1024 * 1024
const f = (name: string, mb: number) => ({ name, size: mb * MB })

test("고르는 순간 — 합계 25MB 안까지만 받고, 넘친 것은 이유와 함께 돌려준다", () => {
  const r = pickWithinLimit({ total: 0, count: 0 }, [f("a", 10), f("b", 10), f("c", 10), f("d", 4)])
  assert.deepEqual(r.accepted.map((x) => x.name), ["a", "b", "d"])
  assert.deepEqual(r.rejected.map((x) => x.name), ["c"])
  assert.equal(r.reason, "size")
  // 이미 붙인 것과 합쳐 센다 · 딱 25MB 는 받는다
  assert.equal(pickWithinLimit({ total: 20 * MB, count: 1 }, [f("e", 5)]).accepted.length, 1)
  assert.equal(pickWithinLimit({ total: 20 * MB, count: 1 }, [f("e", 5.01)]).reason, "size")
  assert.equal(pickWithinLimit({ total: 0, count: 0 }, [f("big", 26)]).rejected.length, 1)
})

test("고르는 순간 — 개수 상한", () => {
  const r = pickWithinLimit({ total: 0, count: MAIL_ATTACH_MAX_FILES - 1 }, [f("a", 0.1), f("b", 0.1)])
  assert.deepEqual(r.accepted.map((x) => x.name), ["a"])
  assert.equal(r.reason, "count")
})

test("파일 id — 문자열 · 형식 · 중복은 하나로 · 상한", () => {
  assert.deepEqual(parseFileIds(["a-1", "a-1", "b"]), ["a-1", "b"])
  assert.equal(parseFileIds([{}]), null)
  assert.equal(parseFileIds(["../x"]), null)
  assert.equal(parseFileIds(Array.from({ length: MAIL_ATTACH_MAX_FILES + 1 }, (_, i) => `id${i}`)), null)
})

const row = (id: string, over: Partial<MailFileRow> = {}): MailFileRow => ({ id, name: `${id}.pdf`, size: MB, mimeType: "application/pdf", privateToUserId: "me", messageId: null, taskId: null, ...over })

test("보내기 — 내가 올린 · 안 붙은 비공개 파일만. 남의 것 · 공개 · 이미 붙은 것 · 없는 것은 같은 404", () => {
  const ok = checkMailFiles(["b", "a"], [row("a"), row("b")], "me")
  assert.ok(ok.ok)
  assert.deepEqual(ok.ok && ok.rows.map((r) => r.id), ["b", "a"])
  for (const bad of [row("a", { privateToUserId: "other" }), row("a", { privateToUserId: null }), row("a", { messageId: "m" }), row("a", { taskId: "t" })]) {
    const r = checkMailFiles(["a"], [bad], "me")
    assert.equal(r.ok, false)
    assert.equal(!r.ok && r.status, 404)
  }
  const missing = checkMailFiles(["zz"], [row("a")], "me")
  assert.equal(!missing.ok && missing.status, 404)
})

test("보내기 — 서버도 합계를 다시 센다", () => {
  const r = checkMailFiles(["a", "b"], [row("a", { size: MAIL_ATTACH_LIMIT }), row("b", { size: 1 })], "me")
  assert.equal(!r.ok && r.status, 400)
})
