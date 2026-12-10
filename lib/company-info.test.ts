import { test } from "node:test"
import assert from "node:assert/strict"
import { browseHref, customScreen, defaultType, detailHref, filterOpsFor, MEETING_SCREEN, parseBrowseQuery, sortToggle } from "./company-info"
import { OBJECT_TYPES } from "./objects"

test("주소 → 읽기 입력 — f:<칸>:<연산> 만 거르기로, 빈 값 · 모르는 연산 · 이상한 키는 버린다", () => {
  const q = parseBrowseQuery({ type: "record", sort: "-starts_on", cursor: "40", "f:kind:eq": "award", "f:starts_on:gte": "2025-01-01", "f:title:contains": "", "f:x:drop": "1", "f:Bad:eq": "1", other: "z" })
  assert.deepEqual(q, {
    type: "record",
    sort: "-starts_on",
    cursor: 40,
    filters: [
      { field: "kind", op: "eq", value: "award" },
      { field: "starts_on", op: "gte", value: "2025-01-01" },
    ],
  })
  assert.deepEqual(parseBrowseQuery({}), { type: null, sort: null, cursor: 0, filters: [] })
  assert.equal(parseBrowseQuery({ cursor: "-3" }).cursor, 0)
})

test("읽기 입력 → 주소 — 되읽으면 같고, 무엇을 바꾸면 쪽은 처음으로", () => {
  const q = parseBrowseQuery({ type: "quote", sort: "quoted_at", cursor: "20", "f:status:eq": "sent" })
  const href = browseHref(q)
  assert.equal(href, "/omnis?type=quote&f%3Astatus%3Aeq=sent&sort=quoted_at&cursor=20")
  const back = parseBrowseQuery(Object.fromEntries(new URLSearchParams(href.split("?")[1])))
  assert.deepEqual(back, q)
  assert.ok(!browseHref(q, { sort: "-quoted_at" }).includes("cursor="))
  assert.ok(browseHref(q, { cursor: 70 }).endsWith("cursor=70"))
  assert.equal(browseHref({ type: null, filters: [], sort: null, cursor: 0 }), "/omnis")
})

test("정렬 머리 — 같은 칸을 다시 누르면 내림차순, 다른 칸이면 오름차순", () => {
  assert.equal(sortToggle(null, "title"), "title")
  assert.equal(sortToggle("title", "title"), "-title")
  assert.equal(sortToggle("-title", "title"), "title")
  assert.equal(sortToggle("title", "kind"), "kind")
})

test("칸 자료형마다 거르기 연산 — 선택지 · 예/아니오는 같다, 날짜 · 숫자 · 금액은 범위, 나머지는 포함", () => {
  assert.deepEqual(filterOpsFor({ dataType: "option" }), ["eq"])
  assert.deepEqual(filterOpsFor({ dataType: "bool" }), ["eq"])
  assert.deepEqual(filterOpsFor({ dataType: "date" }), ["gte", "lte"])
  assert.deepEqual(filterOpsFor({ dataType: "money_krw" }), ["gte", "lte"])
  assert.deepEqual(filterOpsFor({ dataType: "text" }), ["contains"])
})

test("등록 유형마다 화면 자리가 있다 — 회의록은 전용 화면으로만, 기본 유형은 지식 카드", () => {
  for (const t of OBJECT_TYPES) assert.ok(customScreen(t.key) !== undefined, t.key)
  assert.equal(customScreen("meeting"), MEETING_SCREEN)
  assert.equal(customScreen("card", "c-1"), "/omnis/c-1")
  assert.equal(customScreen("quote", "q 1"), "/crm/quotes/q%201")
  assert.equal(defaultType(["record", "card"]), "card")
  assert.equal(defaultType(["meeting", "record"]), "record")
  assert.equal(defaultType([]), null)
  assert.equal(detailHref("org", "a/b"), "/omnis/types/org/a%2Fb")
})
