/**
 * 도구 수 상한(옴니스 코어 P5, 계획 §2-6 · §7) — 유형을 등록해도 도구 수는 늘지 않고, 질문 경로는 모델 상한 안에 있다.
 * 실행: pnpm test:unit
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { TOOLS } from "../omnis-mcp"
import { ROUTE_PREVIEW_TOOLS, ROUTE_READ_TOOLS } from "../omnis-ask"
import { OBJECT_TYPES, PLANNED_TYPES } from "../objects/index"
import { OBJECT_TOOLS } from "./defs-objects"
import { AGENT_READ_NAMES, ASK_PREVIEW_NAMES, ASK_READ_NAMES, MCP_TOOL_NAMES, toolPolicy } from "./registry"

/**
 * 질문 경로(Gemini)에 한 번에 싣는 도구 — Vertex 요청당 128개 상한에 여유 8.
 * P6 의 「핵심 + 검색」 이 켜지면 실제로 싣는 것은 20개 안팎이고, 이 상한은 「전부 싣기(all)」 로 돌아갈 때의 값이다.
 */
export const ASK_ALL_MAX = 120
const CORE = ["describe_type", "list_objects", "get_object"]

test("일반 읽기 도구는 셋 — MCP · 앱 AI 읽기에 있고 질문 경로에는 없다(P6 회귀 시험으로 정함)", () => {
  assert.deepEqual(OBJECT_TOOLS.map((t) => t.name), CORE)
  for (const n of CORE) {
    assert.ok(MCP_TOOL_NAMES.includes(n), `${n} MCP`)
    assert.ok(AGENT_READ_NAMES.includes(n), `${n} 앱 AI 읽기`)
    assert.ok(!ASK_READ_NAMES.includes(n) && !ASK_PREVIEW_NAMES.includes(n), `${n} 질문 경로`)
    assert.ok(!ROUTE_READ_TOOLS.has(n) && !ROUTE_PREVIEW_TOOLS.has(n), `${n} 질문 경로 실제 목록`)
    assert.equal(toolPolicy(n)?.agent, "read")
  }
})

test("유형은 도구가 아니라 type 인자 값으로만 는다 — 유형 키를 스키마에 적지 않는다", () => {
  const keys = [...OBJECT_TYPES.map((t) => t.key), ...Object.keys(PLANNED_TYPES)]
  for (const t of OBJECT_TOOLS) {
    const typeProp = (t.inputSchema.properties as Record<string, { enum?: unknown }>).type
    assert.equal(typeProp.enum, undefined, `${t.name}.type 에 enum 이 있다 — 유형을 등록할 때마다 스키마가 바뀐다`)
  }
  // 유형마다 찍어 낸 도구(list_record · get_org …)가 없다
  const names = new Set<string>(TOOLS.map((t) => t.name))
  for (const k of OBJECT_TYPES.map((t) => t.key))
    for (const verb of ["list", "get", "describe", "search"]) assert.ok(!names.has(`${verb}_${k}`), `${verb}_${k}`)
  assert.ok(keys.length > OBJECT_TOOLS.length)
})

test(`질문 경로 전체 목록 ≤ ${ASK_ALL_MAX}(Vertex 요청당 128개 상한 − 여유 8)`, () => {
  const ask = ROUTE_READ_TOOLS.size + ROUTE_PREVIEW_TOOLS.size + 2 // + search_knowledge · ip_overview(경로 안 정의)
  assert.equal(ask, ASK_READ_NAMES.length + ASK_PREVIEW_NAMES.length)
  assert.ok(ask <= ASK_ALL_MAX, `질문 경로 도구 ${ask}개 > ${ASK_ALL_MAX}`)
})
