// 수집 입구 · 순서 맞추기(2026-12-15 brief A) · 재구성 스위치(D) — 순수 규칙과 소스 감시
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { rebuildPaused } from "./config"

test("재구성 스위치 — 수집이 on 이고 스위치가 off 일 때만 쉰다. 기본은 지금 그대로", () => {
  assert.equal(rebuildPaused("on", "off"), true)
  assert.equal(rebuildPaused("ON", " off "), true)
  assert.equal(rebuildPaused("on", "keep"), false)
  assert.equal(rebuildPaused("on", undefined), false)
  assert.equal(rebuildPaused("dry", "off"), false)
  assert.equal(rebuildPaused("off", "off"), false)
  assert.equal(rebuildPaused(undefined, undefined), false)
})

// 채팅 글을 만드는 길마다 수집 입구가 있어야 한다 — 하나라도 빠지면 그 길의 글은 순서 장치를 거치지 않는다(12/4~12/15 메일 nav 점이 그랬다)
const src = (p: string) => readFileSync(p, "utf8")

test("수집 입구 — 사람이 쓰는 채팅 글 길에 queueCollect 가 있다", () => {
  const post = src("lib/chat-post.ts")
  const body = post.slice(post.indexOf("export async function postChatMessage"), post.indexOf("export async function runTaskRebuild"))
  assert.match(body, /queueCollect\(message\.id\)/)
  const people = src("lib/chat-people.ts")
  const pbody = people.slice(people.indexOf("export async function postPeopleMessage"))
  assert.match(pbody, /queueCollect\(message\.id\)/)
  // 업무 만들기 — 지시 원문 글. 화면 · MCP 가 같은 함수로 올린다
  assert.match(src("lib/task-origin.ts"), /queueCollect\(raw\.id\)/)
  for (const p of ["app/api/tasks/route.ts", "lib/omnis-mcp.ts"]) assert.match(src(p), /await postTaskInstruction\(/)
  // 옴니스에게 묻는 글(옴니스 1:1 — 원천 밖이라 거르기에서 빠지지만 입구는 같다)
  for (const p of ["app/api/agent/rooms/route.ts", "app/api/agent/rooms/[roomId]/route.ts"]) assert.match(src(p), /collectAfterPost\(r\.question\.id\)/)
})

test("수집 입구 — 라우트가 따로 걸던 글마다 처리는 없앴다(두 번 걸리지 않게)", () => {
  for (const p of ["app/api/chat/messages/route.ts", "app/api/meeting-notes/route.ts", "lib/tools/plan-meeting.ts"]) assert.doesNotMatch(src(p), /collectAfterPost/)
})

test("순서 맞추기 — 글 쓰기 뒤 처리는 그 글 하나가 아니라 그 방의 차례를 돈다", () => {
  const idx = src("lib/objects/collect/index.ts")
  assert.match(idx, /collectAfterPost\(messageId: string, run: \(id: string\) => Promise<unknown> = collectRoomOf\)/)
  const q = src("lib/objects/collect/backlog.ts")
  // 방 안은 글 시각 순서, 같은 시각이면 id
  assert.match(q, /orderBy: \[\{ createdAt: "asc" \}, \{ id: "asc" \}\]/)
  // 메일도 사람별 한 실행
  assert.match(src("lib/objects/collect/mail.ts"), /takeLock\(lockId/)
})
