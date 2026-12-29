// 업무방에서 처음 쓴 글은 전사방 화면에서 뺀다(2026-12-17, ChatMessage.threadOnly) — 소스 감시
// chat-rooms.ts 는 prisma 를 불러 단위 시험에서 직접 import 하지 않는다. 규칙은 e2e(tests/feature/task-thread-off-company.spec.ts)가 본다
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8")

test("roomViewWhere — 업무방이면 그 업무 글, 아니면 threadOnly 를 뺀다", () => {
  const s = src("lib/chat-rooms.ts")
  // 업무 스레드는 전사방(옛 글) · 업무방(새 글)에 걸친다 — roomId 를 덮고 두 방 종류로 거른다(2026-12-28)
  assert.match(s, /export function roomViewWhere\(taskId\?: string \| null\) \{\s*return taskId \? \{ roomId: undefined, taskId, \.\.\.TASK_THREAD_WHERE \} : \{ threadOnly: false \}/)
})

test("업무에 쓰는 길은 모두 threadOnly 를 켠다 — 화면 업무방 · MCP · 업무 만들기 · 회의록 · 고친 뒤 재구성(2026-12-28)", () => {
  // 업무를 준 글(또는 업무방에 쓴 글)은 업무방(roomId = 업무 id)에 저장하고 threadOnly 를 켠다(2단계, 2026-12-28)
  const route = src("app/api/chat/messages/route.ts")
  assert.match(route, /threadOnly: !!taskRef/)
  assert.match(route, /roomId: targetRoomId/)
  const mcp = src("lib/omnis-mcp.ts")
  // create_task 의 지시 원문 · 카드 둘, post_message(task) 하나
  assert.equal((mcp.match(/threadOnly: true/g) ?? []).length, 3, "MCP create_task 원문 · 카드 · post_message")
  assert.equal((src("app/api/tasks/route.ts").match(/threadOnly: true/g) ?? []).length, 2, "POST /api/tasks 원문 · 카드")
  assert.match(src("lib/meeting-notes.ts"), /roomId: taskId \?\? roomId, content, taskId, fileIds, pushText, threadOnly: !!taskId/)
  // 업무 만들기 · MCP 는 업무방에 저장한다
  assert.match(src("app/api/tasks/route.ts"), /const roomId = task\.id/)
  assert.match(mcp, /const roomId = task\.id/)
  assert.match(mcp, /roomId: taskId \?\? "default-room"/)
  assert.match(src("app/api/chat/messages/[messageId]/route.ts"), /threadOnly: message\.threadOnly/)
  const post = src("lib/chat-post.ts")
  // taskId 없이 #슬러그 로 이은 글(원래 전사방 대화)은 켜지 않는다
  assert.match(post, /threadOnly: !!\(input\.threadOnly && linkedTaskId\)/)
  // 재구성 결과 글(🤖)도 따라간다 — 성공 · 실패 두 곳
  assert.equal((post.match(/threadOnly: !!job\.threadOnly/g) ?? []).length, 2)
})

test("전사방 서버 첫 화면 · 방 서랍도 threadOnly 를 뺀다(2026-12-28)", () => {
  assert.match(src("app/(main)/chat/[roomId]/page.tsx"), /where: \{ roomId, threadOnly: false \}/)
  assert.match(src("lib/room-drawer-server.ts"), /const NORMAL_MESSAGE = \{ kind: "NORMAL" as const, deletedAt: null, threadOnly: false \}/)
})

test("전사방 화면 읽기 — 목록 · 폴링 · 검색 · 미리보기 · 안 읽음이 threadOnly 를 뺀다", () => {
  const route = src("app/api/chat/messages/route.ts")
  // 범위는 한 번 만든다(업무 스레드면 하위 업무까지 — lib/task-thread-scope.ts) — 업무가 아닌 방은 roomViewWhere(taskId) 그대로
  assert.match(route, /const view = thread \? \{ \.\.\.roomViewWhere\(taskId\), \.\.\.threadTaskWhere\(thread\.ids\) \} : roomViewWhere\(taskId\)/)
  assert.equal((route.match(/\.\.\.view\b/g) ?? []).length, 4, "around · at · 목록 · 바뀐 글")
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
