/** 권한 모드 — 매번 묻기 · 자동 승인 · 읽기만이 쓰기를 카드 · 바로 실행 · 막음으로 가르는가. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"

import {
  AgentPermissionModeSchema,
  modeInstructions,
  parseAgentPermissionMode,
  READ_ONLY_BLOCK_REASON,
  routeWrites,
  toolsForMode,
  type AgentPermissionMode,
  type WriteRoute,
} from "./permission-mode"
import { checkExecution, type StepStatus } from "./approval"
import { AGENT_WRITE_NAMES } from "@/lib/tools/registry"

/** lib/agent/store.ts savePass 가 갈 곳을 카드 상태로 바꾸는 규칙과 같다 */
const statusOf = (r: WriteRoute): StepStatus => (r.kind === "run" ? "APPROVED" : r.kind === "card" ? "PENDING" : "BLOCKED")

/** 모드 → 그 쓰기가 실제로 실행되는가(checkExecution 을 지나는가) */
function executes(mode: AgentPermissionMode, toolName: string, input: Record<string, unknown> = {}): { route: WriteRoute["kind"]; ran: boolean } {
  const [route] = routeWrites(mode, [{ toolName }])
  const step = { status: statusOf(route), toolName, input, planHash: "h", blockedReason: route.kind === "block" ? route.reason : null }
  return { route: route.kind, ran: checkExecution(step, { toolName, input }).ok }
}

test("모드 값 — 모르는 값 · 빈 값은 매번 묻기로(느슨한 쪽으로 넘어가지 않는다)", () => {
  assert.equal(parseAgentPermissionMode("AUTO"), "AUTO")
  assert.equal(parseAgentPermissionMode("READ_ONLY"), "READ_ONLY")
  assert.equal(parseAgentPermissionMode(undefined), "ASK")
  assert.equal(parseAgentPermissionMode("auto"), "ASK")
  assert.equal(parseAgentPermissionMode("YOLO"), "ASK")
  assert.equal(AgentPermissionModeSchema.safeParse({ mode: "AUTO" }).success, true)
  assert.equal(AgentPermissionModeSchema.safeParse({ mode: "YOLO" }).success, false)
  assert.equal(AgentPermissionModeSchema.safeParse({}).success, false)
})

test("매번 묻기 — 모든 쓰기 도구가 카드로 가고, 카드만으로는 실행되지 않는다", () => {
  for (const name of AGENT_WRITE_NAMES) assert.deepEqual(executes("ASK", name), { route: "card", ran: false }, name)
})

test("자동 승인 — 예외 없이 모든 쓰기 도구가 카드 없이 바로 실행된다(삭제 · 돈 · 알림 · 공개 · 지식재산권 포함)", () => {
  for (const name of AGENT_WRITE_NAMES) assert.deepEqual(executes("AUTO", name), { route: "run", ran: true }, name)
  for (const name of ["delete_quote", "record_payment", "post_message", "save_website_post", "add_progress", "change_application_stage"]) {
    assert.ok((AGENT_WRITE_NAMES as readonly string[]).includes(name), `${name} 가 앱 AI 쓰기 도구에 없다`)
  }
})

test("자동 승인 — 입력이 달라도, 레지스트리에 없는 새 도구여도 바로 실행된다", () => {
  assert.deepEqual(executes("AUTO", "create_task", { name: "x", assignees: ["윤훈"] }), { route: "run", ran: true })
  assert.deepEqual(executes("AUTO", "manage_notifications", { action: "delete", all: true }), { route: "run", ran: true })
  assert.deepEqual(executes("AUTO", "brand_new_write_tool"), { route: "run", ran: true })
  const many = routeWrites("AUTO", [{ toolName: "update_checklist" }, { toolName: "delete_quote" }])
  assert.deepEqual(many.map((r) => r.kind), ["run", "run"])
})

test("자동 승인 — 서버가 승인해 둔 카드도 실행 규칙(checkExecution)은 그대로 지킨다", () => {
  const input = { quote_id: "q1" }
  const step = { status: "APPROVED" as const, toolName: "delete_quote", input, planHash: "h", blockedReason: null }
  // 승인한 것과 다른 도구 · 입력이면 실행하지 않는다
  assert.equal(checkExecution(step, { toolName: "delete_sample", input }).ok, false)
  assert.equal(checkExecution(step, { toolName: "delete_quote", input: { quote_id: "q2" } }).ok, false)
  // 한 번 실행한 카드는 다시 쓰지 않는다
  assert.equal(checkExecution({ ...step, status: "EXECUTED" }, { toolName: "delete_quote", input }).ok, false)
  // 막힌 카드(비밀 · 대상 없음)는 모드와 상관없이 실행하지 않는다
  assert.equal(checkExecution({ ...step, status: "BLOCKED", blockedReason: "비밀" }, { toolName: "delete_quote", input }).ok, false)
})

test("읽기만 — 모든 쓰기가 막히고 실행되지 않는다. 막힌 까닭이 모델에게 돌아간다", () => {
  for (const name of AGENT_WRITE_NAMES) assert.deepEqual(executes("READ_ONLY", name), { route: "block", ran: false }, name)
  const [route] = routeWrites("READ_ONLY", [{ toolName: "update_checklist" }])
  assert.deepEqual(route, { kind: "block", reason: READ_ONLY_BLOCK_REASON })
})

test("읽기만 — 모델에 쓰기 도구를 주지 않는다. 다른 모드는 그대로", () => {
  const specs = [{ name: "list_tasks", risk: "read" }, { name: "create_task", risk: "write" }, { name: "draft_document", risk: "write" }]
  assert.deepEqual(toolsForMode(specs, "READ_ONLY").map((s) => s.name), ["list_tasks"])
  assert.deepEqual(toolsForMode(specs, "AUTO").map((s) => s.name), ["list_tasks", "create_task", "draft_document"])
  assert.deepEqual(toolsForMode(specs, "ASK").map((s) => s.name), ["list_tasks", "create_task", "draft_document"])
})

test("지시문 — 매번 묻기는 덧붙이지 않고, 읽기만 · 자동 승인은 모드를 알린다", () => {
  assert.equal(modeInstructions("ASK"), "")
  assert.match(modeInstructions("READ_ONLY"), /읽기만/)
  assert.match(modeInstructions("AUTO"), /자동 승인/)
})
