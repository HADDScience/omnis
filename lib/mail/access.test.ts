import { test } from "node:test"
import assert from "node:assert/strict"
import { mailAllowedFor } from "./access"
import { PEOPLE_DEFS, resolvePeople } from "../flags-rules"

const def = PEOPLE_DEFS.find((d) => d.key === "mail.users")!

test("mail.users — 저장값 · 환경변수가 없으면 아무도 못 쓴다", () => {
  const p = resolvePeople(def, null, {})
  assert.equal(mailAllowedFor(p, { id: "u1", name: "정우창", staff: true }), false)
})

test("mail.users — 환경변수에 든 사람(직원)만", () => {
  const p = resolvePeople(def, null, { MAIL_ALLOW_USER_IDS: "u1" })
  assert.equal(mailAllowedFor(p, { id: "u1", name: "정우창", staff: true }), true)
  assert.equal(mailAllowedFor(p, { id: "u2", name: "사원1", staff: true }), false)
  assert.equal(mailAllowedFor(p, { id: "u1", name: "정우창", staff: false }), false)
})

test("mail.users — Global Config 저장값이 환경변수보다 먼저, * 는 전원", () => {
  const env = { MAIL_ALLOW_USER_IDS: "u1" }
  assert.equal(mailAllowedFor(resolvePeople(def, ["u2"], env), { id: "u1", staff: true }), false)
  assert.equal(mailAllowedFor(resolvePeople(def, ["*"], env), { id: "u9", staff: true }), true)
  assert.equal(mailAllowedFor(resolvePeople(def, null, { MAIL_ALLOW_USER_IDS: "*" }), { id: "u9", staff: true }), true)
})

test("mail.users — 시험 서버는 이름으로도", () => {
  const p = resolvePeople(def, null, { MAIL_ALLOW_USER_IDS: "팀장,부팀장" })
  assert.equal(mailAllowedFor(p, { id: "x", name: "팀장", staff: true }), true)
  assert.equal(mailAllowedFor(p, { id: "y", name: "사원1", staff: true }), false)
})
