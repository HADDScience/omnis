// 옴니스 메일 초안 — 순수 부분. DB 를 쓰는 길은 tests/feature/omnis-mail-tools.spec.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { draftText, parseAddrs } from "./draft"

test("받는 사람 — 「이름 <주소>」 · 주소 · 쉼표 글, 틀린 주소는 그 값을 돌려준다", () => {
  assert.deepEqual(parseAddrs(["김철수 <kim@x.co.kr>", "lee@y.com"]), { ok: true, addrs: [{ name: "김철수", address: "kim@x.co.kr" }, { name: null, address: "lee@y.com" }] })
  assert.deepEqual(parseAddrs("a@b.com; c@d.com"), { ok: true, addrs: [{ name: null, address: "a@b.com" }, { name: null, address: "c@d.com" }] })
  assert.deepEqual(parseAddrs(["김철수"]), { ok: false, bad: "김철수" })
  assert.deepEqual(parseAddrs(undefined), { ok: true, addrs: [] })
})

test("초안 글 — 보내지 않았다는 말이 맨 앞, 받는 사람 · 참조 · 제목 · 첨부 · 본문", () => {
  const t = draftText({ kind: "new", to: [{ name: "김", address: "k@x.com" }], cc: [], subject: "견적", text: "본문입니다", files: [{ id: "f1", name: "견적서.pdf", size: 10 }] })
  assert.equal(t.split("\n")[0], "메일 초안 — 아직 보내지 않았습니다.")
  assert.match(t, /받는 사람: 김 <k@x.com>/)
  assert.match(t, /참조: 없음/)
  assert.match(t, /첨부: 견적서\.pdf/)
  assert.ok(t.endsWith("본문입니다"))
})
