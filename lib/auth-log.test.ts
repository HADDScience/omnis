import { test } from "node:test"
import assert from "node:assert/strict"
import { authErrorSummary, redactSecrets, sessionDropReason } from "./auth-log"

const JWE = "eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2Q0JDLUhTNTEyIn0..abcDEF1234567890.ZmFrZS1jaXBoZXJ0ZXh0LXZhbHVl.tagTAG12345678"

test("토큰 · 쿠키처럼 보이는 값은 지운다", () => {
  const out = redactSecrets(`decrypt failed for ${JWE} on request`)
  assert.ok(!out.includes("eyJhbGci"))
  assert.ok(out.includes("[redacted]"))
  assert.ok(!redactSecrets("a".repeat(64)).includes("aaaa"))
  assert.equal(redactSecrets("no token here"), "no token here")
})

test("오류 요약 — 이름 · type · 메시지 · 원인, 토큰은 빠진다", () => {
  const cause = new Error(`invalid ${JWE}`)
  const err = Object.assign(new Error("Read more at https://errors.authjs.dev#jwtsessionerror", { cause }), { name: "JWTSessionError", type: "JWTSessionError" })
  const s = authErrorSummary(err)
  assert.ok(s.startsWith("JWTSessionError "))
  assert.ok(s.includes("← Error: invalid"))
  assert.ok(!s.includes("eyJhbGci"))
  assert.ok(s.length <= 300)
})

test("Auth.js 의 원인 { err } 모양도 읽는다", () => {
  const err = Object.assign(new Error("boom"), { cause: { err: new Error("db timeout") } })
  assert.ok(authErrorSummary(err).includes("← db timeout"))
})

test("세션이 끊긴 까닭", () => {
  assert.equal(sessionDropReason(null), "user-missing")
  assert.equal(sessionDropReason({ isActive: false, accessExpired: false }), "inactive")
  assert.equal(sessionDropReason({ isActive: true, accessExpired: true }), "access-expired")
  assert.equal(sessionDropReason({ isActive: true, accessExpired: false }), null)
})
