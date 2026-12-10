import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { test } from "node:test"

import { compareSync } from "bcryptjs"
import { hashInviteToken, inviteState, inviteUrl, isInviteTokenShape, newInviteToken, redeemInvite, unusableHash } from "./invite"

test("링크 원문 — 43글자 base64url, 해시는 원문의 sha256, 매번 다르다", () => {
  const a = newInviteToken()
  const b = newInviteToken()
  assert.match(a.token, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(a.tokenHash, createHash("sha256").update(a.token).digest("hex"))
  assert.equal(hashInviteToken(a.token), a.tokenHash)
  assert.notEqual(a.token, b.token)
  assert.notEqual(a.tokenHash, a.token)
})

test("링크 모양 — 다른 길이 · 다른 글자 · 문자열 아님은 거절", () => {
  assert.equal(isInviteTokenShape(newInviteToken().token), true)
  for (const bad of ["", "abc", "a".repeat(42), "a".repeat(44), `${"a".repeat(42)}=`, `${"a".repeat(42)}/`, `${"a".repeat(42)}.`, null, undefined, 42])
    assert.equal(isInviteTokenShape(bad), false, String(bad))
})

test("링크 주소 — 끝 / 를 걷고 /invite/<원문>", () => {
  assert.equal(inviteUrl("TOK", "https://omnis.haddscience.com/"), "https://omnis.haddscience.com/invite/TOK")
  assert.equal(inviteUrl("TOK", "http://localhost:3000"), "http://localhost:3000/invite/TOK")
})

test("링크 상태 — 없음 · 씀 · 만료 · 계정 끝남 · 쓸 수 있음", () => {
  const now = new Date("2026-12-10T00:00:00Z")
  const later = new Date("2026-12-17T00:00:00Z")
  const user = { accessUntil: new Date("2027-02-24T15:00:00Z") }
  assert.equal(inviteState(null, now), "missing")
  assert.equal(inviteState({ usedAt: null, expiresAt: later, user: null }, now), "missing")
  assert.equal(inviteState({ usedAt: now, expiresAt: later, user }, now), "used")
  assert.equal(inviteState({ usedAt: null, expiresAt: now, user }, now), "expired")
  assert.equal(inviteState({ usedAt: null, expiresAt: later, user: { accessUntil: now } }, now), "ended")
  assert.equal(inviteState({ usedAt: null, expiresAt: later, user }, now), "ok")
  assert.equal(inviteState({ usedAt: null, expiresAt: later, user: { accessUntil: null } }, now), "ok")
})

test("받기 — 모양이 틀린 링크 · 규칙에 안 맞는 비밀번호는 DB 를 열기 전에 거절", async () => {
  assert.deepEqual(await redeemInvite("short", "long-enough-password"), { ok: false, reason: "invalid" })
  const r = await redeemInvite(newInviteToken().token, "short")
  assert.equal(r.ok, false)
  assert.equal(!r.ok && r.reason, "password")
})

test("쓸 수 없는 비밀번호 — 해시는 bcrypt, 흔한 값과 맞지 않는다", () => {
  const h = unusableHash()
  assert.match(h, /^\$2[aby]\$10\$/)
  assert.equal(compareSync("", h), false)
  assert.equal(compareSync("password", h), false)
})
