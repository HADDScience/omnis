import { test } from "node:test"
import assert from "node:assert/strict"
import { MAIL_BACK_TTL_MS, backRecord, mailConnectHref, readBack, safeBack } from "./connect-return"

test("돌아갈 곳은 같은 앱 안의 경로만", () => {
  assert.equal(safeBack("/chat/abc?mailResume=1"), "/chat/abc?mailResume=1")
  for (const bad of ["https://evil.example", "//evil.example", "/\\evil", "chat/abc", "", null, "/" + "a".repeat(600)]) assert.equal(safeBack(bad), null, String(bad))
  assert.equal(mailConnectHref("/chat/abc?mailResume=s1"), "/mail?back=%2Fchat%2Fabc%3FmailResume%3Ds1")
  assert.equal(mailConnectHref("https://evil.example"), "/mail")
})

test("저장한 돌아갈 곳 — 한 시간 안, 틀린 값은 버린다", () => {
  const now = 1_000_000_000
  assert.equal(readBack(backRecord("/chat/a", now), now + 1000), "/chat/a")
  assert.equal(readBack(backRecord("/chat/a", now), now + MAIL_BACK_TTL_MS + 1), null)
  assert.equal(readBack(backRecord("//evil", now), now), null)
  assert.equal(readBack("{", now), null)
  assert.equal(readBack(null, now), null)
})
