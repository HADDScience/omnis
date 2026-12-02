/** 웹 푸시는 운영에서만(2026-12-02 로컬 서버가 복제 구독으로 실제 푸시를 보낸 일). 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"
import { pushSendAllowed } from "./push-env"

test("Vercel 운영 배포만 보낸다 — 미리보기 · 개발은 OMNIS_PUSH_ENABLED 가 있어도 보내지 않는다", () => {
  assert.equal(pushSendAllowed({ VERCEL_ENV: "production" }), true)
  assert.equal(pushSendAllowed({ VERCEL_ENV: "preview" }), false)
  assert.equal(pushSendAllowed({ VERCEL_ENV: "development" }), false)
  assert.equal(pushSendAllowed({ VERCEL_ENV: "preview", OMNIS_PUSH_ENABLED: "1" }), false)
})

test("Vercel 밖 — 로컬 dev · next start(NODE_ENV=production 이어도) · CI 는 보내지 않고, 일부러 켠 곳만 보낸다", () => {
  assert.equal(pushSendAllowed({}), false)
  assert.equal(pushSendAllowed({ NODE_ENV: "production" }), false)
  assert.equal(pushSendAllowed({ NODE_ENV: "production", NEXT_PUBLIC_VAPID_PUBLIC_KEY: "k", VAPID_PRIVATE_KEY: "p", VAPID_SUBJECT: "mailto:x" }), false)
  assert.equal(pushSendAllowed({ OMNIS_PUSH_ENABLED: "true" }), false)
  assert.equal(pushSendAllowed({ OMNIS_PUSH_ENABLED: "1" }), true)
})
