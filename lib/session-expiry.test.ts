import { test } from "node:test"
import assert from "node:assert/strict"
import { createSessionExpiryGate, sessionIsEmpty, shouldProbeSession } from "./session-expiry"

const O = "https://omnis.example.com"

test("401 인 같은 오리진 앱 API 만 세션을 물어본다", () => {
  assert.equal(shouldProbeSession(401, "/api/tasks/abc", O, ""), true)
  assert.equal(shouldProbeSession(401, `${O}/api/notifications`, O, ""), true)
  assert.equal(shouldProbeSession(403, "/api/tasks/abc", O, ""), false)
  assert.equal(shouldProbeSession(500, "/api/tasks/abc", O, ""), false)
  assert.equal(shouldProbeSession(401, "/api/auth/session", O, ""), false)
  assert.equal(shouldProbeSession(401, "/api/auth/callback/credentials", O, ""), false)
  assert.equal(shouldProbeSession(401, "https://other.example.com/api/tasks", O, ""), false)
  assert.equal(shouldProbeSession(401, "/tasks", O, ""), false)
})

test("basePath 아래 — /omnis/api/… 만", () => {
  assert.equal(shouldProbeSession(401, "/omnis/api/tasks/abc", O, "/omnis"), true)
  assert.equal(shouldProbeSession(401, "/api/tasks/abc", O, "/omnis"), false)
  assert.equal(shouldProbeSession(401, "/omnis/api/auth/session", O, "/omnis"), false)
})

test("빈 세션 — null · {} · 사람 없는 user 는 비었다, 사람이 있으면 살아 있다", () => {
  assert.equal(sessionIsEmpty(null), true)
  assert.equal(sessionIsEmpty({}), true)
  assert.equal(sessionIsEmpty({ user: {}, expires: "x" }), true)
  assert.equal(sessionIsEmpty({ user: { id: "" } }), true)
  assert.equal(sessionIsEmpty({ user: { id: "u1", role: "INTERN" } }), false)
  assert.equal(sessionIsEmpty(undefined), false)
})

test("동시에 401 이 여럿이어도 확인 · 이동은 한 번", async () => {
  let probes = 0
  let moves = 0
  let release!: () => void
  const wait = new Promise<void>((r) => (release = r))
  const gate = createSessionExpiryGate(async () => {
    probes++
    await wait
    return true
  }, () => moves++)
  const all = Promise.all([gate(), gate(), gate()])
  release()
  await all
  await gate()
  assert.equal(probes, 1)
  assert.equal(moves, 1)
})

test("세션이 살아 있으면(인턴의 닫힌 API) 옮기지 않고, 다음 401 에 다시 확인한다", async () => {
  let probes = 0
  let moves = 0
  const gate = createSessionExpiryGate(async () => {
    probes++
    return false
  }, () => moves++)
  await gate()
  await gate()
  assert.equal(probes, 2)
  assert.equal(moves, 0)
})

test("확인이 실패하면(네트워크) 옮기지 않는다", async () => {
  let moves = 0
  const gate = createSessionExpiryGate(async () => {
    throw new Error("offline")
  }, () => moves++)
  await gate()
  assert.equal(moves, 0)
})
