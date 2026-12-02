// 옴니스 코어 권한(canSee) — 토큰 계산 · 포함 관계 · 유형 · 행 · 이력 범위. 실행: pnpm test:unit
import { test } from "node:test"
import assert from "node:assert/strict"
import { EXTERNAL_VIEWER, canSee, canSeeRow, canSeeType, historyTokens, rowTokens, typeTokens, viewerFrom, visibleColumnValues } from "./access"
import { defineType } from "./define"
import { recordType } from "./types/record"
import { recordVisibility } from "./options"

const base = { userId: "u", active: true, admin: false, ip: false, hr: false, roomIds: [] as string[] }

test("보는 사람 토큰 — 재직 구성원은 internal, 역할 · IP · 채용 · 방마다 하나씩", () => {
  assert.deepEqual([...viewerFrom(base).tokens].sort(), ["internal"])
  assert.deepEqual(
    [...viewerFrom({ ...base, admin: true, ip: true, hr: true, roomIds: ["a", "b"] }).tokens].sort(),
    ["group:admin", "group:hr", "group:ip", "internal", "room:a", "room:b"]
  )
})

test("퇴사자는 토큰도 없고 빈 범위(전사 공개)도 못 본다", () => {
  const v = viewerFrom({ ...base, active: false, admin: true, ip: true, roomIds: ["a"] })
  assert.equal(v.active, false)
  assert.equal(v.tokens.size, 0)
  assert.equal(canSee(v, []), false)
})

test("canSee — 대상 토큰이 모두 보는 사람에게 있어야 본다(방 A · B 근거면 두 방 모두)", () => {
  const v = viewerFrom({ ...base, roomIds: ["a"] })
  assert.equal(canSee(v, []), true)
  assert.equal(canSee(v, ["internal"]), true)
  assert.equal(canSee(v, ["room:a"]), true)
  assert.equal(canSee(v, ["room:a", "room:b"]), false)
  assert.equal(canSee(v, ["group:ip"]), false)
  assert.equal(canSee(v, ["group:hr"]), false)
  assert.equal(canSee(v, ["group:admin"]), false)
})

test("외부 자료 경로는 빈 범위만 — internal(대외비)은 못 본다", () => {
  assert.equal(canSee(EXTERNAL_VIEWER, []), true)
  assert.equal(canSee(EXTERNAL_VIEWER, ["internal"]), false)
})

test("유형 범위는 fixed 유형만, 행 범위는 column 유형의 visibility 칸", () => {
  const ipType = defineType({ ...recordType, key: "ip_thing", visibilityPolicy: "fixed", visibilityFixed: ["group:ip"], fields: recordType.fields.filter((f) => f.frame !== "visibility") })
  assert.deepEqual(typeTokens(recordType), [])
  assert.deepEqual(typeTokens(ipType), ["group:ip"])
  assert.equal(canSeeType(viewerFrom(base), ipType), false)
  assert.equal(canSeeType(viewerFrom({ ...base, ip: true }), ipType), true)
  assert.deepEqual(rowTokens(recordType, { visibility: "INTERNAL" }), ["internal"])
  assert.deepEqual(rowTokens(recordType, { visibility: "PUBLIC" }), [])
  assert.equal(canSeeRow(EXTERNAL_VIEWER, recordType, { visibility: "INTERNAL" }), false)
})

test("값 이력 · 근거는 늘 internal 이상, 근거의 원천 범위를 더한다", () => {
  assert.deepEqual(historyTokens(recordType, { visibility: "PUBLIC" }), ["internal"])
  assert.deepEqual(historyTokens(recordType, { visibility: "PUBLIC" }, ["room:x"]), ["internal", "room:x"])
})

test("column 유형 미리 거르기 — 외부 경로는 PUBLIC 만, 재직 구성원은 둘 다, column 유형이 아니면 null", () => {
  assert.deepEqual(visibleColumnValues(recordType, EXTERNAL_VIEWER, recordVisibility.options), { column: "visibility", values: ["PUBLIC"] })
  assert.deepEqual(visibleColumnValues(recordType, viewerFrom(base), recordVisibility.options), { column: "visibility", values: ["PUBLIC", "INTERNAL"] })
  assert.deepEqual(visibleColumnValues(recordType, viewerFrom({ ...base, active: false }), recordVisibility.options)?.values, [])
  assert.equal(visibleColumnValues(defineType({ ...recordType, visibilityPolicy: "inherit" }), EXTERNAL_VIEWER, []), null)
})
