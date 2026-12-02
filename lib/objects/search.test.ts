// 옴니스 코어 조각 검색 준비(P6) — types 검사 · 공개 범위 SQL · 검색 직전 처리 · 교집합 보는 사람. 실행: pnpm test:unit
import { test } from "node:test"
import assert from "node:assert/strict"
import { checkSearchTypes, PRE_SEARCH_BUDGET_MS, PRE_SEARCH_LIMIT, processBeforeSearch } from "./search"
import { EXTERNAL_VIEWER, intersectViewers, viewerFrom } from "./access"
import { defineType } from "./define"
import { OBJECT_TYPES } from "./index"
import { chunkScope } from "../embeddings"

const member = viewerFrom({ userId: "m", active: true, admin: false, ip: false, hr: false, roomIds: ["a"] })
const ipType = defineType({ ...OBJECT_TYPES[0], key: "t_ip_only", visibilityPolicy: "fixed", visibilityFixed: ["group:ip"], fields: OBJECT_TYPES[0].fields.filter((f) => f.frame !== "visibility") })

test("types — 등록 · 볼 수 있는 유형만, 못 보는 유형은 없는 유형과 같은 말", () => {
  assert.deepEqual(checkSearchTypes(undefined, member), {})
  assert.deepEqual(checkSearchTypes([], member), {})
  assert.deepEqual(checkSearchTypes(["record", "org", "record"], member), { types: ["record", "org"] })
  assert.match(checkSearchTypes(["nope"], member).error!, /「nope」 유형이 없습니다/)
  const hidden = checkSearchTypes(["t_ip_only"], member, [...OBJECT_TYPES, ipType]).error!
  const none = checkSearchTypes(["zzz"], member, [...OBJECT_TYPES, ipType]).error!
  assert.equal(hidden.replace("t_ip_only", "?"), none.replace("zzz", "?"))
  assert.ok(!hidden.includes("t_ip_only, ") && !hidden.endsWith("t_ip_only"), "찾을 수 있는 유형 목록에 못 보는 유형이 없다")
  assert.match(checkSearchTypes("record", member).error!, /배열/)
})

test("검색 SQL 범위 — 기본은 OBJECT 없이, types 는 OBJECT · typeKey 로, visibleTo 는 <@", () => {
  const sql = (o: Parameters<typeof chunkScope>[0]) => {
    const s = chunkScope(o)
    return { text: s.sql.replace(/\s+/g, " "), values: s.values }
  }
  const base = sql({})
  assert.match(base.text, /"source" = ANY\(\?::"EmbeddingSource"\[\]\) OR FALSE/)
  assert.ok(!(base.values[0] as string[]).includes("OBJECT"))
  assert.doesNotMatch(base.text, /visibility/)
  const typed = sql({ types: ["record"] })
  assert.match(typed.text, /\(FALSE OR \("source" = 'OBJECT'::"EmbeddingSource" AND "typeKey" = ANY\(\?::text\[\]\)\)\)/)
  const both = sql({ sources: ["TASK", "OBJECT"], types: ["org"], visibleTo: ["internal"] })
  assert.deepEqual(both.values[0], ["TASK"]) // sources 의 OBJECT 는 버린다 — OBJECT 는 types 로만
  assert.match(both.text, /AND "visibility" <@ \?::text\[\]/)
  assert.deepEqual(both.values.at(-1), ["internal"])
})

test("검색 직전 처리 — 50건 · 2초, 늦으면 기다리지 않고, 실패해도 던지지 않는다", async () => {
  let got: unknown
  const fast = await processBeforeSearch(async (o) => (got = o))
  assert.deepEqual(got, { limit: PRE_SEARCH_LIMIT, budgetMs: PRE_SEARCH_BUDGET_MS })
  assert.equal(fast.waited, true)
  const slow = await processBeforeSearch(() => new Promise((r) => setTimeout(r, 300)), 40)
  assert.equal(slow.waited, false)
  assert.ok(slow.ms < 200, `${slow.ms}ms`)
  const broken = await processBeforeSearch(async () => {
    throw new Error("임베딩 402")
  })
  assert.equal(broken.waited, true)
})

test("교집합 보는 사람 — 모두가 가진 토큰만, 퇴사자는 빼고 센다, 아무도 없으면 못 본다", () => {
  const a = viewerFrom({ userId: "a", active: true, admin: true, ip: true, hr: true, roomIds: ["x", "y"] })
  const b = viewerFrom({ userId: "b", active: true, admin: false, ip: true, hr: false, roomIds: ["y"] })
  const gone = viewerFrom({ userId: "g", active: false, admin: false, ip: false, hr: false, roomIds: [] })
  const v = intersectViewers([a, b, gone])
  assert.equal(v.active, true)
  assert.deepEqual([...v.tokens].sort(), ["group:ip", "internal", "room:y"])
  assert.equal(intersectViewers([gone]).active, false)
  assert.equal(intersectViewers([]).active, false)
  assert.equal(intersectViewers([EXTERNAL_VIEWER, a]).tokens.size, 0)
})
