/** 받는 사람 추천. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"

import { suggestContacts, withoutChosen } from "./contacts"

const ME = "me@hadd.example"

test("최근 주고받은 상대가 먼저, 구성원은 뒤에 — 나 · 겹침 · 주소 아닌 것은 뺀다", () => {
  const list = suggestContacts(
    [
      { fromAddress: "kim@ganabio.example", fromName: "김민수", to: [{ address: ME }], cc: [{ address: "boss@ganabio.example" }] },
      { fromAddress: ME, fromName: "나", to: [{ name: "김민수", address: "KIM@ganabio.example" }, { address: "not-an-address" }], cc: [] },
    ],
    [
      { name: "허채정", email: "chj@hadd.example" },
      { name: "김민수", email: "kim@ganabio.example" },
      { name: "메일 없음", email: null },
    ],
    ME,
  )
  assert.equal(list.find((c) => c.address === "kim@ganabio.example")?.member, true)
  assert.deepEqual(
    list.map((c) => [c.address, c.name, c.from]),
    [
      ["kim@ganabio.example", "김민수", "recent"],
      ["boss@ganabio.example", null, "recent"],
      ["chj@hadd.example", "허채정", "member"],
    ],
  )
})

test("상한까지만", () => {
  const mails = Array.from({ length: 30 }, (_, i) => ({ fromAddress: `p${i}@x.example`, fromName: null, to: [], cc: [] }))
  assert.equal(suggestContacts(mails, [], ME, 20).length, 20)
})

test("이미 고른 주소는 추천에서 빠진다 — 「이름 <주소>」 꼴도", () => {
  const list = suggestContacts([{ fromAddress: "a@x.example", fromName: "가", to: [{ address: "b@x.example" }], cc: [] }], [], ME)
  assert.deepEqual(withoutChosen(list, "가 <A@x.example>, ").map((c) => c.address), ["b@x.example"])
})
