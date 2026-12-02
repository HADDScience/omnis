// 질문 경로 도구 고르기(옴니스 코어 P6) — 「핵심 + 검색 상위 N」 · 전부 싣기로 물러서기 · 도구 수 상한. 실행: pnpm test:unit
import { test } from "node:test"
import assert from "node:assert/strict"
import { coreSet, DEFAULT_SELECT_BUDGET_MS, pickRouteTools, rankTools, SEARCH_TOP_N, selectBudgetMs, selectRouteTools, startQueryEmbed, toolSelectionMode, toolVectorKey } from "./ask-tools"
import { routeToolDeclarations, ROUTE_PREVIEW_TOOLS } from "./omnis-ask"
import { OMNIS_TOOLS } from "./omnis-mcp"
import { ASK_CORE_NAMES, ASK_PREVIEW_NAMES, ASK_READ_NAMES, TOOL_POLICY, type ToolPolicy } from "./tools/registry"

const ALL = routeToolDeclarations(OMNIS_TOOLS)

test("ASK_TOOL_SELECTION — 기본은 all, core_search 만 켠다", () => {
  assert.equal(toolSelectionMode({}), "all")
  assert.equal(toolSelectionMode({ ASK_TOOL_SELECTION: "all" }), "all")
  assert.equal(toolSelectionMode({ ASK_TOOL_SELECTION: "core_search" }), "core_search")
  assert.equal(toolSelectionMode({ ASK_TOOL_SELECTION: "bogus" }), "all")
})

test("핵심은 여덟 — 질문 경로 도구 중에서만, 옴니스 코어 일반 읽기는 없다(회귀 시험 결과) · 웹 검색 · 페이지 읽기는 늘 싣는다", () => {
  assert.deepEqual([...ASK_CORE_NAMES].sort(), ["company_profile", "get_context", "ip_overview", "list_calendar", "list_tasks", "search_knowledge", "web_fetch", "web_search"])
  for (const [name, p] of Object.entries(TOOL_POLICY) as [string, ToolPolicy][])
    if (p.askTier) assert.notEqual(p.ask, false, `${name}: 질문 경로 밖 도구에 askTier`)
  const offered = new Set(ALL.map((t) => t.name))
  for (const n of ASK_CORE_NAMES) assert.ok(offered.has(n), `${n} 가 질문 경로 선언에 없다`)
  for (const n of ["describe_type", "list_objects", "get_object"]) assert.ok(!offered.has(n), n)
})

test("질문 경로 선언 = 레지스트리 ask 도구 전부(all 이 싣는 것)", () => {
  assert.deepEqual(ALL.map((t) => t.name).sort(), [...ASK_READ_NAMES, ...ASK_PREVIEW_NAMES].sort())
  for (const t of ALL.filter((x) => ROUTE_PREVIEW_TOOLS.has(x.name))) assert.match(t.description, /미리보기만/)
  assert.ok((ALL[0].parameters as { properties: Record<string, unknown> }).properties.types, "search_knowledge 에 types")
})

test(`core_search 가 싣는 수 = 핵심 + ${SEARCH_TOP_N} ≤ 24(계획 §2-6)`, () => {
  const ranking = [...ALL.map((t) => t.name)].reverse()
  const picked = pickRouteTools(ALL, coreSet(), ranking)
  assert.equal(picked.length, ASK_CORE_NAMES.length + SEARCH_TOP_N)
  assert.ok(picked.length <= 24)
  for (const n of ASK_CORE_NAMES) assert.ok(picked.some((t) => t.name === n), n)
})

test("고르기 — 핵심은 늘, 나머지는 순위 상위 N, 원래 순서를 지킨다 · 순위가 없으면 전부", () => {
  const all = ["a", "b", "c", "d", "e"].map((name) => ({ name }))
  const picked = pickRouteTools(all, new Set(["b"]), ["e", "b", "a", "d"], 2)
  assert.deepEqual(picked.map((t) => t.name), ["a", "b", "e"])
  assert.equal(pickRouteTools(all, new Set(["b"]), null).length, 5)
  // 순위에 없는 이름 · 선언 밖 핵심은 무시한다
  assert.deepEqual(pickRouteTools(all, new Set(["zz"]), ["yy", "c"], 1).map((t) => t.name), ["c"])
})

test("순위 — 코사인 가까운 순, 벡터가 없는 도구는 뒤로", () => {
  const v = new Map([["x", [1, 0]], ["y", [0, 1]], ["z", [0.7, 0.7]]])
  assert.deepEqual(rankTools([1, 0.1], v, ["y", "none", "z", "x"]), ["x", "z", "y", "none"])
})

const decls = ["search_knowledge", "list_tasks", "a1", "a2", "a3"].map((name) => ({ name, description: name }))
const core = new Set(["search_knowledge", "list_tasks"])

test("selectRouteTools — all 이면 임베딩을 부르지 않고 전부", async () => {
  let called = 0
  const r = await selectRouteTools("질문", decls, { mode: "all", embed: async () => (called++, [[1]]), tenant: "t", vectors: async () => new Map() })
  assert.equal(r.tools.length, 5)
  assert.equal(called, 0)
})

test("selectRouteTools — core_search 는 핵심 + 질문에 가까운 것", async () => {
  const vectors = async () => new Map([["a1", [1, 0]], ["a2", [0, 1]], ["a3", [0.9, 0.1]], ["search_knowledge", [0, 1]], ["list_tasks", [0, 1]]])
  const r = await selectRouteTools("질문", decls, { mode: "core_search", embed: async () => [[1, 0]], tenant: "t", core, vectors })
  assert.equal(r.fallback, undefined)
  assert.equal(r.tools.length, 5) // 후보가 N 보다 적으면 모두
  const r2 = await selectRouteTools("질문", [...decls, ...Array.from({ length: 20 }, (_, i) => ({ name: `z${i}`, description: "z" }))], { mode: "core_search", embed: async () => [[1, 0]], tenant: "t", core, vectors })
  assert.equal(r2.tools.length, core.size + SEARCH_TOP_N)
  assert.ok(r2.tools.some((t) => t.name === "a1") && r2.tools.some((t) => t.name === "a3"))
})

test("selectRouteTools — 임베딩 실패 · 시간 초과면 전부 싣는다", async () => {
  const failed = await selectRouteTools("질문", decls, { mode: "core_search", embed: async () => { throw new Error("402") }, tenant: "t", core, vectors: async () => new Map() })
  assert.equal(failed.fallback, "embed_failed")
  assert.equal(failed.tools.length, decls.length)
  const slow = await selectRouteTools("질문", decls, {
    mode: "core_search",
    embed: () => new Promise((r) => setTimeout(() => r([[1]]), 300)),
    tenant: "t",
    core,
    budgetMs: 50,
    vectors: async () => new Map(),
  })
  assert.equal(slow.fallback, "timeout")
  assert.equal(slow.tools.length, decls.length)
  assert.ok(slow.ms.total < 250, `${slow.ms.total}ms`)
})

test("selectRouteTools — 미리 시작한 질문 임베딩을 쓰고 다시 부르지 않는다 · 단계별 시간을 남긴다", async () => {
  let called = 0
  const embed = async () => (called++, [[1, 0]])
  const queryEmbed = startQueryEmbed(async () => [1, 0])
  await queryEmbed.vector
  const vectors = async () => new Map([["a1", [1, 0]], ["a2", [0, 1]], ["a3", [0.9, 0.1]]])
  const r = await selectRouteTools("질문", decls, { mode: "core_search", embed, tenant: "t", core, vectors, queryEmbed, budgetMs: 1000 })
  assert.equal(called, 0)
  assert.equal(r.fallback, undefined)
  assert.equal(typeof r.ms.total, "number")
  assert.equal(typeof r.ms.embed, "number")
  assert.equal(typeof r.ms.load, "number")
  assert.equal(typeof r.ms.rank, "number")
})

test("selectRouteTools — 시간 초과면 그때까지 끝난 단계만 남긴다", async () => {
  const queryEmbed = startQueryEmbed(async () => [1, 0])
  await queryEmbed.vector
  const r = await selectRouteTools("질문", decls, {
    mode: "core_search", embed: async () => [[1]], tenant: "t", core, queryEmbed, budgetMs: 20,
    vectors: () => new Promise((res) => setTimeout(() => res(new Map()), 200)),
  })
  assert.equal(r.fallback, "timeout")
  assert.equal(typeof r.ms.embed, "number")
  assert.equal(r.ms.load, undefined)
})

test("도구 벡터 캐시 키 — 회사 · 도구 글이 같으면 같고, 설명이 바뀌면 다르다", () => {
  assert.equal(toolVectorKey(decls, "t"), toolVectorKey(decls.map((d) => ({ ...d })), "t"))
  assert.notEqual(toolVectorKey(decls, "t"), toolVectorKey(decls, "u"))
  assert.notEqual(toolVectorKey(decls, "t"), toolVectorKey([{ ...decls[0], description: "바뀜" }, ...decls.slice(1)], "t"))
})

test("고르기 기준 — 기본 1200ms, env ASK_SELECT_BUDGET_MS 로 덮는다(이상한 값은 기본)", () => {
  assert.equal(DEFAULT_SELECT_BUDGET_MS, 1200)
  assert.equal(selectBudgetMs({}), 1200)
  assert.equal(selectBudgetMs({ ASK_SELECT_BUDGET_MS: " 800 " }), 800)
  assert.equal(selectBudgetMs({ ASK_SELECT_BUDGET_MS: "0" }), 1200)
  assert.equal(selectBudgetMs({ ASK_SELECT_BUDGET_MS: "abc" }), 1200)
})
