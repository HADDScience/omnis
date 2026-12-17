// 업무방에서 처음 쓴 글은 전사방 화면에서 뺀다(2026-12-17, ChatMessage.threadOnly) — 소스 감시
// chat-rooms.ts 는 prisma 를 불러 단위 시험에서 직접 import 하지 않는다. 규칙은 e2e(tests/feature/task-thread-off-company.spec.ts)가 본다
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8")

test("roomViewWhere — 업무방이면 그 업무 글, 아니면 threadOnly 를 뺀다", () => {
  const s = src("lib/chat-rooms.ts")
  assert.match(s, /export function roomViewWhere\(taskId\?: string \| null\) \{\s*return taskId \? \{ taskId \} : \{ threadOnly: false \}/)
})

test("화면 라우트만 threadOnly 를 켠다 — taskId 를 준 글. MCP 는 켜지 않는다", () => {
  assert.match(src("app/api/chat/messages/route.ts"), /threadOnly: typeof taskId === "string" && taskId\.length > 0/)
  assert.doesNotMatch(src("lib/omnis-mcp.ts"), /threadOnly/)
  const post = src("lib/chat-post.ts")
  assert.match(post, /threadOnly: !!\(input\.threadOnly && linkedTaskId\)/)
  // 재구성 결과 글(🤖)도 따라간다 — 성공 · 실패 두 곳
  assert.equal((post.match(/threadOnly: !!job\.threadOnly/g) ?? []).length, 2)
})

test("전사방 화면 읽기 — 목록 · 폴링 · 검색 · 미리보기 · 안 읽음이 threadOnly 를 뺀다", () => {
  const route = src("app/api/chat/messages/route.ts")
  assert.equal((route.match(/roomViewWhere\(taskId\)/g) ?? []).length, 4, "around · at · 목록 · 바뀐 글")
  assert.doesNotMatch(route, /\.\.\.\(taskId \? \{ taskId \} : \{\}\)/)
  const search = src("app/api/chat/search/route.ts")
  assert.match(search, /\.\.\.roomViewWhere\(taskId\)/)
  assert.match(search, /\$\{taskId\}::text IS NOT NULL OR NOT "threadOnly"/)
  assert.equal((src("lib/chat-search-photo.ts").match(/NOT m\."threadOnly"/g) ?? []).length, 2)
  const rooms = src("lib/chat-rooms.ts")
  assert.match(rooms, /where: \{ deletedAt: null, threadOnly: false \}/)
  assert.match(rooms, /AND NOT m\."threadOnly"/)
})

test("AI 근거 · 업무방 쪽은 threadOnly 를 보지 않는다", () => {
  for (const p of ["lib/embeddings.ts", "lib/omnis-ask.ts", "lib/chat-feed.ts", "lib/chat-task-room.ts", "lib/context-graph.ts"]) {
    assert.doesNotMatch(src(p), /threadOnly/, p)
  }
})
