// 큰 실행 기록 — 대화에서 부른 도구 이름 · 횟수
import assert from "node:assert/strict"
import { test } from "node:test"
import { toolCounts } from "./big-run"

test("도구 이름 → 횟수 — assistant 의 tool-call 조각만 센다", () => {
  const messages = [
    { role: "user", content: [{ type: "text", text: "질문" }] },
    { role: "assistant", content: [{ type: "tool-call", toolName: "search_knowledge" }, { type: "tool-call", toolName: "list_tasks" }] },
    { role: "tool", content: [{ type: "tool-result", toolName: "search_knowledge" }] },
    { role: "assistant", content: [{ type: "tool-call", toolName: "search_knowledge" }, { type: "text", text: "답" }] },
    { role: "assistant", content: "글만" },
  ]
  assert.deepEqual(toolCounts(messages), { search_knowledge: 2, list_tasks: 1 })
  assert.deepEqual(toolCounts(null), {})
})
