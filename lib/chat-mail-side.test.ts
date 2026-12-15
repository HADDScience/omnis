import { test } from "node:test"
import assert from "node:assert/strict"
import { atSideRoot, chatUnread, mailUnread, sideFor } from "./chat-mail-side"

test("sideFor — 주소가 먼저, 그 밖에서는 기억한 쪽", () => {
  assert.equal(sideFor("/mail", "chat"), "mail")
  assert.equal(sideFor("/chat/abc", "mail"), "chat")
  assert.equal(sideFor("/", "mail"), "chat")
  assert.equal(sideFor("/tasks", "mail"), "mail")
  assert.equal(sideFor("/tasks", null), "chat")
  assert.equal(sideFor("/tasks", "weird"), "chat")
})

test("atSideRoot — 방 · 스레드 · 쓰기 안에서는 아니다", () => {
  assert.equal(atSideRoot("/chat", ""), true)
  assert.equal(atSideRoot("/chat/r1", ""), false)
  assert.equal(atSideRoot("/mail", ""), true)
  assert.equal(atSideRoot("/mail", "?t=x"), false)
  assert.equal(atSideRoot("/mail", "?compose=1"), false)
  assert.equal(atSideRoot("/tasks", ""), false)
})

test("mailUnread · chatUnread", () => {
  assert.equal(mailUnread(3), true)
  assert.equal(mailUnread(0), false)
  // 예전 서버(배포 사이)가 unread 를 주지 않으면 점을 달지 않는다
  assert.equal(mailUnread(undefined), false)
  assert.equal(chatUnread([{ unread: 0 }, { unread: 2, muted: true }]), false)
  assert.equal(chatUnread([{ unread: 0 }, { unread: 1 }]), true)
})
