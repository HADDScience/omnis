// 회의록 화면의 거르기 — 주소 → 코어 filters · anyOf. 실행: pnpm test:unit
import { test } from "node:test"
import assert from "node:assert/strict"
import { meetingQuery, readMeetingFilter } from "./meeting-notes-view"

test("주소 읽기 — 어긋난 값은 버린다", () => {
  const f = readMeetingFilter({ kind: "bogus", from: "2026-12-01", to: "12/31", author: " u1 ", q: "  기관 ", page: "x" })
  assert.deepEqual(f, { kind: null, from: "2026-12-01", to: null, author: "u1", q: "기관", page: 1 })
  assert.equal(readMeetingFilter({ kind: "event", page: "3" }).kind, "event")
  assert.equal(readMeetingFilter({ page: "3" }).page, 3)
})

test("거르기 → 코어 — 기간은 서울 하루 끝까지, 검색은 제목 · 기관 · 참고할 점 · 본문(겉 글 id) 중 하나", () => {
  const q = meetingQuery({ kind: "consult", from: "2026-12-01", to: "2026-12-31", author: "u1", q: "산학", page: 1 }, ["m1", "m2"])
  assert.deepEqual(q.filters, [
    { field: "kind", op: "eq", value: "consult" },
    { field: "starts_at", op: "gte", value: "2026-12-01T00:00:00+09:00" },
    { field: "starts_at", op: "lte", value: "2026-12-31T23:59:59+09:00" },
    { field: "author", op: "eq", value: "u1" },
  ])
  assert.deepEqual(q.anyOf?.map((x) => x.field), ["title", "org_text", "takeaways", "message_id"])
  assert.equal(q.anyOf?.[3].value, "m1,m2")
  assert.equal(meetingQuery({ kind: null, from: null, to: null, author: null, q: "x", page: 1 }, []).anyOf?.length, 3)
  assert.equal(meetingQuery({ kind: null, from: null, to: null, author: null, q: null, page: 1 }, ["m1"]).anyOf, undefined)
})
