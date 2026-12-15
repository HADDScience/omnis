// 메일 도구 — 노출 · 보내기 도구 없음. 실행(권한 · 연결 카드 · 초안 카드 · 보내기)은 tests/feature/omnis-mail-tools.spec.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { MAIL_TOOLS } from "./defs-mail"
import { TOOL_POLICY } from "./registry"
import { internToolAllowed } from "@/lib/access/intern-policy"

test("메일 도구는 찾기 · 읽기 · 초안 셋 — MCP · 앱 AI 읽기, 질문 경로 밖", () => {
  assert.deepEqual(MAIL_TOOLS.map((t) => t.name), ["search_mail", "read_mail_thread", "draft_mail"])
  for (const t of MAIL_TOOLS) {
    const p = (TOOL_POLICY as Record<string, { mcp: boolean; agent: unknown; ask: unknown }>)[t.name]
    assert.equal(p.mcp, true, t.name)
    assert.equal(p.agent, "read", t.name)
    assert.equal(p.ask, false, t.name)
  }
})

test("메일을 보내는 도구는 어디에도 없다", () => {
  const names = Object.keys(TOOL_POLICY)
  for (const n of names) assert.ok(!/(^|_)send_mail|mail_send|send_email/.test(n), n)
})

test("인턴에게는 메일 도구가 열리지 않는다", () => {
  for (const t of MAIL_TOOLS) assert.equal(internToolAllowed(t.name), false, t.name)
})
