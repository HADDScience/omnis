import { test } from "node:test"
import assert from "node:assert/strict"
import { defaultMailAddress, isPlaceholderEmail, shouldFillAccountEmail } from "./address"

test("시험용 주소 — example.com · .org · .net(하위 도메인 포함)만", () => {
  for (const e of ["user761f65@example.com", "A@EXAMPLE.COM", "x@mail.example.org", " y@example.net "]) assert.equal(isPlaceholderEmail(e), true, e)
  for (const e of [null, undefined, "", "jwoochang@haddscience.com", "a@example.co.kr", "a@notexample.com", "a@example.com.evil.io", "lead@haddscience.example"]) {
    assert.equal(isPlaceholderEmail(e), false, String(e))
  }
})

test("주소 칸 기본값 — 저장한 주소 > 계정 이메일 > 빈칸", () => {
  assert.deepEqual(defaultMailAddress(null, null), { address: "", source: "none" })
  assert.deepEqual(defaultMailAddress(null, "  "), { address: "", source: "none" })
  // 이메일이 가려진 로컬 사본 — 아무 값이나 채우지 않는다
  assert.deepEqual(defaultMailAddress(null, "user761f65@example.com"), { address: "", source: "none" })
  assert.deepEqual(defaultMailAddress(null, "me@haddscience.com"), { address: "me@haddscience.com", source: "account" })
  // 전에 연결한 주소가 있으면 계정 이메일보다 앞선다(다시 묻지 않는다)
  assert.deepEqual(defaultMailAddress("works@haddscience.com", "me@gmail.com"), { address: "works@haddscience.com", source: "saved" })
  assert.deepEqual(defaultMailAddress("", "me@haddscience.com"), { address: "me@haddscience.com", source: "account" })
})

test("계정 이메일은 비어 있을 때만 채운다", () => {
  assert.equal(shouldFillAccountEmail(null), true)
  assert.equal(shouldFillAccountEmail(""), true)
  assert.equal(shouldFillAccountEmail("  "), true)
  assert.equal(shouldFillAccountEmail("other@gmail.com"), false)
  assert.equal(shouldFillAccountEmail("user761f65@example.com"), false) // 있는 값은 시험용이어도 덮어쓰지 않는다
})
