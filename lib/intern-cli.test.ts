import assert from "node:assert/strict"
import { test } from "node:test"

import { grantSpec, inviteSpec, lastDayOf, normalizeTarget, parseArgv, parseDuration, revokeSpec, type Flags } from "./intern-cli"
import { untilFromSeoulDate } from "./access/intern-policy"

test("인자 — 명령 · --키 값 · --키=값 · 켜는 인자", () => {
  const p = parseArgv(["grant", "--user", "김인턴", "--kind=task", "--target", "abc", "--apply"])
  assert.deepEqual(p.errors, [])
  assert.equal(p.cmd, "grant")
  assert.deepEqual(p.flags, { user: "김인턴", kind: "task", target: "abc", apply: true })
  // pnpm run x -- … 의 -- 는 건너뛴다
  assert.equal(parseArgv(["--", "list"]).cmd, "list")
})

test("인자 — 모르는 인자 · 값 빠짐 · 두 번 · 켜는 인자에 값은 거절", () => {
  assert.match(parseArgv(["grant", "--force"]).errors.join(), /알 수 없는 인자: --force/)
  assert.match(parseArgv(["grant", "--user"]).errors.join(), /--user 에 값이 없다/)
  assert.match(parseArgv(["grant", "--user", "--apply"]).errors.join(), /--user 에 값이 없다/)
  assert.match(parseArgv(["grant", "--user", "a", "--user", "b"]).errors.join(), /두 번/)
  assert.match(parseArgv(["grant", "--apply=yes"]).errors.join(), /값을 받지 않는다/)
  assert.match(parseArgv(["grant", "revoke"]).errors.join(), /알 수 없는 인자: revoke/)
})

test("grant — 사람 · 종류 · 대상이 모두 있어야 한다", () => {
  const ok = grantSpec({ user: " 김인턴 ", kind: "task", target: " t-1 ", note: "실습" })
  assert.deepEqual(ok, { ok: true, value: { user: "김인턴", kind: "task", target: "t-1", note: "실습", by: null } })
  assert.equal(grantSpec({ user: "all", kind: "room", target: "r1" }).ok, true)
  for (const bad of <Flags[]>[
    { kind: "task", target: "x" },
    { user: "a", target: "x" },
    { user: "a", kind: "crm", target: "x" },
    { user: "a", kind: "task" },
    { user: "a", kind: "task", target: "   " },
  ]) assert.equal(grantSpec(bad).ok, false, JSON.stringify(bad))
})

test("NAS 경로 — 다듬고, .. · 공유폴더 밖 · 빈 값은 거절", () => {
  assert.deepEqual(normalizeTarget("nas_folder", "HADD Science\\연구\\인턴"), { ok: true, value: "/HADD Science/연구/인턴" })
  assert.deepEqual(normalizeTarget("nas_folder", "/HADD Science//연구/./인턴/"), { ok: true, value: "/HADD Science/연구/인턴" })
  for (const bad of ["/HADD Science/../etc", "../HADD Science", "/다른공유/연구", "", "/"])
    assert.equal(normalizeTarget("nas_folder", bad).ok, false, bad)
  // 다른 종류는 공백만 걷는다
  assert.deepEqual(normalizeTarget("category", " 연구 노트 "), { ok: true, value: "연구 노트" })
})

test("revoke — --id 하나 또는 셋, 섞으면 거절", () => {
  assert.deepEqual(revokeSpec({ id: "g1", by: "정우창" }), { ok: true, value: { id: "g1", by: "정우창" } })
  assert.deepEqual(revokeSpec({ user: "all", kind: "room", target: "r1" }), { ok: true, value: { user: "all", kind: "room", target: "r1", by: null } })
  assert.equal(revokeSpec({ id: "g1", user: "a" }).ok, false)
  assert.equal(revokeSpec({ user: "a", kind: "room" }).ok, false)
  assert.equal(revokeSpec({}).ok, false)
})

test("기간 — d · h · m, 0 과 30일 넘는 값은 거절", () => {
  assert.equal(parseDuration("7d"), 7 * 86_400_000)
  assert.equal(parseDuration("12h"), 12 * 3_600_000)
  assert.equal(parseDuration("30m"), 30 * 60_000)
  assert.equal(parseDuration("30d"), 30 * 86_400_000)
  for (const bad of ["0d", "31d", "7", "d", "7w", "-1d", "1.5d", ""]) assert.equal(parseDuration(bad), null, bad)
})

test("초대 — 인턴은 마지막 날이 필요하고, 지난 날 · 잘못된 역할 · 메일은 거절", () => {
  const now = new Date("2026-12-10T03:00:00Z")
  const r = inviteSpec({ name: "김인턴", role: "intern", until: "2027-02-24" }, now)
  assert.ok(r.ok)
  if (!r.ok) return
  assert.equal(r.value.role, "INTERN")
  assert.equal(r.value.accessUntil?.toISOString(), "2027-02-24T15:00:00.000Z")
  assert.equal(r.value.expiresAt.getTime() - now.getTime(), 7 * 86_400_000)

  const m = inviteSpec({ name: "새직원", role: "MEMBER", expires: "2d", email: "a@haddscience.com" }, now)
  assert.ok(m.ok && m.value.role === "MEMBER" && m.value.accessUntil === null && m.value.email === "a@haddscience.com")

  for (const bad of <Flags[]>[
    { role: "intern", until: "2027-02-24" },
    { name: "a", role: "admin" },
    { name: "a", role: "intern" },
    { name: "a", role: "intern", until: "2026-12-09" },
    { name: "a", role: "intern", until: "2027/02/24" },
    { name: "a", role: "member", expires: "60d" },
    { name: "a", role: "member", email: "not-mail" },
  ]) assert.equal(inviteSpec(bad, now).ok, false, JSON.stringify(bad))
})

test("마지막 날 — untilFromSeoulDate 의 거꿀", () => {
  for (const d of ["2027-02-24", "2026-12-31", "2028-02-29"]) assert.equal(lastDayOf(untilFromSeoulDate(d)), d)
})
