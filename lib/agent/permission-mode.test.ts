/** 권한 모드 — 매번 묻기 · 자동 승인 · 읽기만이 쓰기를 바로 실행 · 카드 · 막음으로 가르는가. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"

import {
  alwaysAskReason,
  AgentPermissionModeSchema,
  modeInstructions,
  parseAgentPermissionMode,
  READ_ONLY_BLOCK_REASON,
  routeWrites,
  toolsForMode,
  WRITE_RULES,
  type AgentPermissionMode,
  type WriteRoute,
} from "./permission-mode"
import { checkExecution, type StepStatus } from "./approval"
import { AGENT_WRITE_NAMES } from "@/lib/tools/registry"

const me = { userName: "정우창" }
const call = (toolName: string, input: Record<string, unknown> = {}, warning?: string) => ({ toolName, input, ...(warning ? { warning } : {}) })

/** lib/agent/store.ts savePass 가 갈 곳을 카드 상태로 바꾸는 규칙과 같다 */
const statusOf = (r: WriteRoute): StepStatus => (r.kind === "run" ? "APPROVED" : r.kind === "card" ? "PENDING" : "BLOCKED")

/** 모드 → 그 쓰기가 실제로 실행되는가(checkExecution 을 지나는가) */
function executes(mode: AgentPermissionMode, c: ReturnType<typeof call>): { route: WriteRoute["kind"]; ran: boolean } {
  const [route] = routeWrites(mode, [c], me)
  const step = { status: statusOf(route), toolName: c.toolName, input: c.input, planHash: "h", blockedReason: route.kind === "block" ? route.reason : null }
  return { route: route.kind, ran: checkExecution(step, { toolName: c.toolName, input: c.input }).ok }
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

test("매번 묻기 — 쓰기는 모두 카드, 카드만으로는 실행되지 않는다", () => {
  for (const name of ["update_checklist", "write_omnis_card", "delete_quote", "post_message"]) {
    assert.deepEqual(executes("ASK", call(name)), { route: "card", ran: false }, name)
  }
})

test("자동 승인 — 위험하지 않은 쓰기는 카드 없이 바로 실행된다", () => {
  for (const name of ["update_checklist", "write_omnis_card", "create_quote", "draft_document", "record_stock"]) {
    assert.deepEqual(executes("AUTO", call(name)), { route: "run", ran: true }, name)
  }
})

test("자동 승인 — 위험 도구는 여전히 카드로 가고, 승인 없이는 실행되지 않는다", () => {
  for (const name of [
    "delete_quote", "delete_tax_invoice", "merge_projects", "post_message", "respond_notification",
    "record_payment", "settle_payments", "set_ai_budget", "start_workbench", "save_website_post",
    "manage_room", "set_calendar_audience", "add_progress", "ip_save_action", "change_application_stage", "send_feedback",
  ]) {
    assert.deepEqual(executes("AUTO", call(name)), { route: "card", ran: false }, name)
  }
})

test("자동 승인 — 입력에 따라 위험해지는 쓰기", () => {
  // 남을 담당자로 넣으면 수락 알림이 간다
  assert.equal(executes("AUTO", call("create_task", { name: "x", assignees: ["윤훈"] })).route, "card")
  assert.equal(executes("AUTO", call("create_task", { name: "x", assignees: ["정우창", "윤훈"] })).route, "card")
  assert.equal(executes("AUTO", call("create_task", { name: "x", assignees: ["정우창"] })).route, "run")
  assert.equal(executes("AUTO", call("update_task", { task: "x", assignees: ["윤훈"] })).route, "card")
  assert.equal(executes("AUTO", call("update_task", { task: "x", status: "DONE" })).route, "run")
  // 알림 지우기는 되돌릴 수 없다 — 읽음 표시는 바로
  assert.equal(executes("AUTO", call("manage_notifications", { action: "delete", all: true })).route, "card")
  assert.equal(executes("AUTO", call("manage_notifications", { action: "read", all: true })).route, "run")
  // 주간보고 제출 · 칼럼 게시
  assert.equal(executes("AUTO", call("write_weekly_report", { markdown: "…", submit: true })).route, "card")
  assert.equal(executes("AUTO", call("write_weekly_report", { markdown: "…" })).route, "run")
  assert.equal(executes("AUTO", call("column_draft_action", { id: "d", action: "publish" })).route, "card")
  assert.equal(executes("AUTO", call("column_draft_action", { id: "d", action: "review" })).route, "run")
})

test("자동 승인 — 카드에 경고가 붙으면(재고가 0 이 됨 등) 사람이 본다", () => {
  assert.equal(executes("AUTO", call("record_shipment", {}, "재고가 0 이 됩니다")).route, "card")
  assert.equal(executes("AUTO", call("record_shipment", {})).route, "run")
})

test("자동 승인 — 한 번에 부른 쓰기 중 하나라도 확인이 필요하면 묶음 전부 카드", () => {
  const mixed = routeWrites("AUTO", [call("update_checklist"), call("delete_quote")], me)
  assert.deepEqual(mixed.map((r) => r.kind), ["card", "card"])
  const safe = routeWrites("AUTO", [call("update_checklist"), call("write_omnis_card")], me)
  assert.deepEqual(safe.map((r) => r.kind), ["run", "run"])
})

test("자동 승인 — 표에 없는 쓰기 도구는 카드로(새 도구가 분류 없이 자동이 되지 않는다)", () => {
  assert.equal(alwaysAskReason("brand_new_write_tool", {}, me), "분류되지 않은 쓰기 도구")
  assert.equal(executes("AUTO", call("brand_new_write_tool")).route, "card")
})

test("읽기만 — 쓰기는 막히고 실행되지 않는다. 막힌 까닭이 모델에게 돌아간다", () => {
  for (const name of ["update_checklist", "draft_document", "delete_quote"]) {
    const r = executes("READ_ONLY", call(name))
    assert.deepEqual(r, { route: "block", ran: false }, name)
  }
  const [route] = routeWrites("READ_ONLY", [call("update_checklist")], me)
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

test("분류표 — 앱 AI 쓰기 도구가 하나도 빠지지 않고, 없는 도구를 적지 않는다", () => {
  const writes = new Set(AGENT_WRITE_NAMES)
  const missing = [...writes].filter((n) => !(n in WRITE_RULES))
  assert.deepEqual(missing, [], `분류되지 않은 쓰기 도구: ${missing.join(", ")}`)
  const extra = Object.keys(WRITE_RULES).filter((n) => !writes.has(n))
  assert.deepEqual(extra, [], `레지스트리에 없는 도구: ${extra.join(", ")}`)
})
