/**
 * MCP 도구 — 인턴은 목록에서도, 실행에서도 INTERN_TOOLS 밖을 못 쓴다. 실행: pnpm test:unit
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { runTool, toolsFor, TOOLS, type Caller } from "@/lib/omnis-mcp"
import { INTERN_TOOLS } from "./intern-policy"
import type { InternScope } from "./principal"

const empty = new Set<string>()
const scope: InternScope = { taskIds: empty, rootTaskIds: empty, roomIds: empty, grantedRoomIds: empty, cardIds: empty, categoryIds: empty, nasFolders: [] }
const intern: Caller = { userId: "intern-1", name: "인턴", role: "MEMBER", ip: null, intern: scope }
const staff: Caller = { ...intern, userId: "staff-1", name: "직원", intern: null }

test("인턴 목록은 INTERN_TOOLS 그대로, 직원 목록은 줄지 않는다", () => {
  const names = toolsFor(intern).map((t) => t.name).sort()
  assert.deepEqual(names, TOOLS.map((t) => t.name).filter((n) => INTERN_TOOLS.has(n)).sort())
  assert.ok(names.every((n) => INTERN_TOOLS.has(n)))
  assert.equal(toolsFor(staff).length, TOOLS.length)
})

test("INTERN_TOOLS 의 이름은 모두 실제 MCP 도구다(오타로 조용히 빠지지 않게)", () => {
  const all = new Set<string>(TOOLS.map((t) => t.name))
  assert.deepEqual([...INTERN_TOOLS].filter((n) => !all.has(n)), [])
})

test("목록 밖 도구를 이름으로 불러도 실행 전에 막힌다", async () => {
  for (const name of ["list_ip", "crm_overview", "company_profile", "list_calendar", "list_objects", "write_omnis_card"]) {
    const r = await runTool(name, {}, intern)
    assert.ok("error" in r && r.error.includes("알 수 없는 도구"), name)
  }
})
