import { test } from "node:test"
import assert from "node:assert/strict"
import { LINK_TTL_MS, decodePending, encodePending, linkLoginPath, readCookie } from "./social-link-pending"

const S = "test-secret"
const P = { provider: "kakao" as const, providerAccountId: "123", email: "a@example.com", at: 1_000_000 }

test("서명한 값은 10분 안에만 풀린다", () => {
  const raw = encodePending(P, S)
  assert.deepEqual(decodePending(raw, S, P.at + 1000), P)
  assert.deepEqual(decodePending(raw, S, P.at + LINK_TTL_MS), P)
  assert.equal(decodePending(raw, S, P.at + LINK_TTL_MS + 1), null, "10분이 지나면 끝")
})

test("다른 키 · 고친 본문 · 모양이 틀린 값은 거절한다", () => {
  const raw = encodePending(P, S)
  assert.equal(decodePending(raw, "other", P.at), null)
  const [body, sig] = raw.split(".")
  const forged = Buffer.from(JSON.stringify({ ...P, providerAccountId: "999" })).toString("base64url")
  assert.equal(decodePending(`${forged}.${sig}`, S, P.at), null, "본문을 바꾸면 서명이 안 맞는다")
  assert.equal(decodePending(body, S, P.at), null)
  assert.equal(decodePending("", S, P.at), null)
  assert.equal(decodePending(raw, "", P.at), null, "키가 없으면 아무것도 받지 않는다")
  assert.equal(decodePending(encodePending({ ...P, provider: "github" as never }, S), S, P.at), null)
  assert.equal(decodePending(encodePending({ ...P, at: P.at + 10 * 60_000 }, S), S, P.at), null, "미래 시각")
  assert.throws(() => encodePending(P, ""))
})

test("쿠키 머리에서 한 값만 꺼낸다", () => {
  assert.equal(readCookie("a=1; omnis.social-link=x.y; b=2", "omnis.social-link"), "x.y")
  assert.equal(readCookie("a=1", "omnis.social-link"), null)
  assert.equal(readCookie(null, "x"), null)
})

test("로그인 화면 주소에는 소셜 이름과 돌아갈 곳만", () => {
  assert.equal(linkLoginPath("google", null), "/login?link=google")
  assert.equal(linkLoginPath("kakao", "/tasks?x=1"), "/login?link=kakao&callbackUrl=%2Ftasks%3Fx%3D1")
  assert.doesNotMatch(linkLoginPath("kakao", "/a"), /@|123/)
})
