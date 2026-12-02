// 시험 계정(lib/test-accounts.ts). 실행: pnpm test:unit
import { test } from "node:test"
import assert from "node:assert/strict"
import { ACTIVE_ACCOUNT_WHERE, ACTIVE_MEMBER_WHERE, isActiveAccount, isActiveMember } from "./active-members"
import {
  actingAsTestAccount, companyUsageWhere, isTestAccount, primeTestAccountCache, resetTestAccountCache, runAsActor, testAccountDailyKrw, withoutTestAccounts,
} from "./test-accounts"

test("하루 한도 — env, 없으면 20,000원", () => {
  assert.equal(testAccountDailyKrw({}), 20_000)
  assert.equal(testAccountDailyKrw({ OMNIS_TEST_ACCOUNT_DAILY_KRW: "5000" }), 5000)
  assert.equal(testAccountDailyKrw({ OMNIS_TEST_ACCOUNT_DAILY_KRW: "x" }), 20_000)
})

test("구성원(목록 · 후보 · 알림)은 시험 계정을 빼고, 권한 판단(계정)은 넣는다", () => {
  assert.equal(ACTIVE_MEMBER_WHERE.isTestAccount, false)
  assert.equal("isTestAccount" in ACTIVE_ACCOUNT_WHERE, false)
  const test = { isActive: true, isTestAccount: true, staffProfile: null }
  assert.equal(isActiveMember(test), false)
  assert.equal(isActiveAccount(test), true)
  assert.equal(isActiveMember({ isActive: true }), true)
  assert.equal(isActiveMember({ isActive: true, staffProfile: { employment: "FORMER" } }), false)
})

test("받는 사람에서 빼기 · 회사 합계 조건 · 「시험 계정이 하는 중」", async () => {
  primeTestAccountCache(["t1"])
  assert.deepEqual(await withoutTestAccounts(["a", "t1", "b"]), ["a", "b"])
  assert.equal(await isTestAccount("t1"), true)
  assert.equal(await isTestAccount("a"), false)
  assert.equal(await isTestAccount(null), false)
  assert.deepEqual(await companyUsageWhere(), { OR: [{ userId: null }, { userId: { notIn: ["t1"] } }] })
  assert.equal(actingAsTestAccount(), false)
  assert.equal(await runAsActor("t1", async () => actingAsTestAccount()), true)
  assert.equal(await runAsActor("a", async () => actingAsTestAccount()), false)
  // 비동기로 이어진 일(응답 뒤 작업 등)도 같은 문맥을 물려받는다
  assert.equal(await runAsActor("t1", () => new Promise<boolean>((r) => setTimeout(() => r(actingAsTestAccount()), 5))), true)
  assert.equal(actingAsTestAccount(), false)
  resetTestAccountCache()
})
