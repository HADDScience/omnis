// 옴니스 코어 조각 검색 준비(P6) — types 검사 · 공개 범위 SQL · 검색 직전 처리 · 교집합 보는 사람. 실행: pnpm test:unit
import { test } from "node:test"
import assert from "node:assert/strict"
import { checkSearchTypes, PRE_SEARCH_BUDGET_MS, PRE_SEARCH_LIMIT, processBeforeSearch } from "./search"
import { EXTERNAL_VIEWER, intersectViewers, viewerFrom } from "./access"
import { defineType } from "./define"
import { OBJECT_TYPES } from "./index"
import { chunkScopeParams } from "../embeddings"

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

test("검색 범위 값 — 기본은 OBJECT 없이, types 는 OBJECT · typeKey 로, visibleTo 는 <@ 로 넘긴다", () => {
  const base = chunkScopeParams({})
  assert.ok(base.sources.length > 0 && !base.sources.includes("OBJECT"))
  assert.deepEqual(base.types, [])
  assert.equal(base.visibleTo, null)
  const typed = chunkScopeParams({ types: ["record"] })
  assert.deepEqual(typed.sources, []) // types 만 주면 다른 원천은 고르지 않는다
  assert.deepEqual(typed.types, ["record"])
  const both = chunkScopeParams({ sources: ["TASK", "OBJECT"], types: ["org"], visibleTo: ["internal"] })
  assert.deepEqual(both.sources, ["TASK"]) // sources 의 OBJECT 는 버린다 — OBJECT 는 types 로만
  assert.deepEqual(both.types, ["org"])
  assert.deepEqual(both.visibleTo, ["internal"])
  assert.equal(base.intern, null)
  const scope = { taskIds: new Set(["t1"]), rootTaskIds: new Set(["t1"]), cardIds: new Set(["c1"]), roomIds: new Set(["r1"]) }
  const intern = chunkScopeParams({ intern: { userId: "i", scope: scope as never } })
  assert.deepEqual(intern.intern, { tasks: ["t1"], cards: ["c1"], rooms: ["r1"] })
})

test("주간보고 조각 — 묻는 사람이 쓴 것만. 누구인지 모르면 나오지 않는다", async () => {
  assert.equal(chunkScopeParams({}).owner, null)
  assert.equal(chunkScopeParams({ userId: "u1" }).owner, "u1")
  const scope = { taskIds: new Set(), rootTaskIds: new Set(), cardIds: new Set(), roomIds: new Set() }
  assert.equal(chunkScopeParams({ userId: "u1", intern: { userId: "i", scope: scope as never } }).owner, "i")
  // 벡터 · 키워드 두 질의 모두에 있어야 한다
  const { readFileSync } = await import("node:fs")
  const src = readFileSync("lib/embeddings.ts", "utf8")
  assert.equal(src.match(/"source" <> 'WEEKLY_REPORT'::"EmbeddingSource" OR EXISTS/g)?.length, 2)
  assert.equal(src.match(/w\."ownerId" = \$\{s\.owner\}::text/g)?.length, 2)
})

test("검색 SQL — next dev 에서 jsonb 로 바인딩되는 SQL 조각(Prisma.sql · join · empty)을 쓰지 않는다", async () => {
  const { readFileSync } = await import("node:fs")
  const src = readFileSync("lib/embeddings.ts", "utf8")
  const body = src.slice(src.indexOf("export async function retrieveContext"), src.indexOf("const FOLLOW_UP_DAYS"))
  assert.doesNotMatch(body, /Prisma\.(sql|join|empty|raw)/)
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
