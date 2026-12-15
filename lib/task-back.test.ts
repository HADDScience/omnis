/** 업무 상세 ← 가 갈 곳. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"

import { MAX_ORIGINS, forgetDirect, isInAppHref, recordArrival, taskBackHref, taskDetailId } from "./task-back"

test("업무 상세 주소만 — 업무 하위 화면 · 다른 화면은 아니다", () => {
  assert.equal(taskDetailId("/tasks/t1"), "t1")
  assert.equal(taskDetailId("/tasks/t1/"), "t1")
  assert.equal(taskDetailId("/tasks"), null)
  assert.equal(taskDetailId("/tasks/projects"), null)
  assert.equal(taskDetailId("/tasks/overview"), null)
  assert.equal(taskDetailId("/tasks/t1/edit"), null)
  assert.equal(taskDetailId("/chat/task/t1"), null)
})

test("앱 밖 주소는 들어온 곳이 아니다", () => {
  assert.equal(isInAppHref("/tasks?view=board"), true)
  assert.equal(isInAppHref("/chat/r1#m-m9"), true)
  for (const bad of [null, "", "https://evil.example/", "//evil.example/x", "javascript:alert(1)", "/api/tasks", "/login?next=/x"])
    assert.equal(isInAppHref(bad), false, String(bad))
})

test("← — 들어온 곳이 있으면 그곳, 없으면 그 업무의 방", () => {
  assert.equal(taskBackHref("t1", "/tasks?view=board"), "/tasks?view=board")
  assert.equal(taskBackHref("t1", "/chat/r1#m-m9"), "/chat/r1#m-m9")
  assert.equal(taskBackHref("t1", "/chat"), "/chat")
  assert.equal(taskBackHref("t1", null), "/chat/task/t1")
  assert.equal(taskBackHref("t1", "https://evil.example/"), "/chat/task/t1")
  // 자기 자신으로는 돌아가지 않는다
  assert.equal(taskBackHref("t1", "/tasks/t1?thread=1"), "/chat/task/t1")
  // 업무가 없으면 업무 목록
  assert.equal(taskBackHref(null, null), "/tasks")
})

test("도착 — 업무 상세만 적고, 링크를 누른 자리(채팅 글)가 앞선다", () => {
  const a = recordArrival({}, { to: "/tasks/t1", from: "/tasks?view=board" })
  assert.deepEqual(a, { "/tasks/t1": "/tasks?view=board" })
  const b = recordArrival({}, { to: "/tasks/t1", from: "/chat/r1", clicked: { to: "/tasks/t1", from: "/chat/r1#m-m9" } })
  assert.deepEqual(b, { "/tasks/t1": "/chat/r1#m-m9" })
  // 다른 업무를 누른 자리는 쓰지 않는다
  const c = recordArrival({}, { to: "/tasks/t2", from: "/chat/r1", clicked: { to: "/tasks/t1", from: "/chat/r1#m-m9" } })
  assert.deepEqual(c, { "/tasks/t2": "/chat/r1" })
  // 링크가 아닌 줄을 눌러 옮긴 화면 — 누를 때의 주소(?view=…)를 쓴다
  const d = recordArrival({}, { to: "/tasks/t3", from: "/tasks", clicked: { to: null, from: "/tasks?view=board" } })
  assert.deepEqual(d, { "/tasks/t3": "/tasks?view=board" })
  // 업무 상세가 아닌 곳 · 첫 화면 · 같은 업무 안의 주소 바뀜은 적지 않는다
  const same = {}
  assert.equal(recordArrival(same, { to: "/tasks", from: "/chat" }), same)
  assert.equal(recordArrival(same, { to: "/tasks/t1", from: null }), same)
  assert.equal(recordArrival(same, { to: "/tasks/t1", from: "/tasks/t1?thread=1" }), same)
})

test("뒤로 · 앞으로 가기로 다시 온 업무는 처음 들어온 곳을 지킨다", () => {
  // 목록 → 업무 A → 하위 업무 B → (뒤로) A: A 의 ← 는 여전히 목록이다. B 로 덮이면 A ↔ B 를 맴돈다
  let o = recordArrival({}, { to: "/tasks/a", from: "/tasks" })
  o = recordArrival(o, { to: "/tasks/b", from: "/tasks/a" })
  o = recordArrival(o, { to: "/tasks/a", from: "/tasks/b", revisit: true })
  assert.equal(taskBackHref("a", o["/tasks/a"]), "/tasks")
  assert.equal(taskBackHref("b", o["/tasks/b"]), "/tasks/a")
})

test("바로 열면(알림 · 링크) 옛 기록을 지워 업무의 방으로", () => {
  const o = forgetDirect({ "/tasks/t1": "/tasks" }, "/tasks/t1")
  assert.equal(taskBackHref("t1", o["/tasks/t1"]), "/chat/task/t1")
  const same = { "/tasks/t2": "/tasks" }
  assert.equal(forgetDirect(same, "/tasks/t1"), same)
})

test("기록은 최근 것만 남는다", () => {
  let o = {}
  for (let i = 0; i < MAX_ORIGINS + 5; i++) o = recordArrival(o, { to: `/tasks/t${i}`, from: "/tasks" })
  assert.equal(Object.keys(o).length, MAX_ORIGINS)
  assert.equal("/tasks/t0" in o, false)
  assert.equal(`/tasks/t${MAX_ORIGINS + 4}` in o, true)
})
