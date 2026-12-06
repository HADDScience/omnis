/**
 * 관리자 › 스위치 — 기능 스위치 · 사람 대상을 재배포 없이 바꾼다(Vercel Global Config). 계획: mydocs/plans/2026-12-04-remote-flags.md
 * 스토어는 가짜 서버(scripts/e2e-fake-global-config.mjs, :5807)다 — 실제 Vercel 을 부르지 않는다.
 *
 *   pnpm run test:e2e:local tests/feature/admin-flags.spec.ts
 *
 * 지키는 것:
 *   - 구성원은 화면 404 · API 403, 로그인 안 하면 401
 *   - 저장값이 없으면 환경변수 · 기본값(지금 동작) — 화면이 출처를 보인다
 *   - 누르면 Global Config(REST)에 저장되고 ActivityLog 에 누가 무엇을 바꿨는지 남는다 · 「환경변수」 를 누르면 저장값이 지워진다
 *   - 고를 수 없는 값 · 모르는 키 · 전원을 못 고르는 대상의 전원은 400(거부)
 *   - 사람 대상(설문)을 바꾸면 재배포 없이 실제 열림이 바뀐다(30초 캐시 안)
 * 시험이 바꾼 값은 끝에서 지운다(저장값 없음 = 시험 전과 같음).
 */
import { expect, test } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { quickLogin } from "./_setup"

const prisma = new PrismaClient()
const STORE = "http://127.0.0.1:5807"
const reset = () => fetch(`${STORE}/__reset`, { method: "POST" })
/** 가짜 스토어에 지금 든 값 — 항목(flags · flag_people) 안 한 칸 */
async function stored(item: "flags" | "flag_people", key: string): Promise<unknown> {
  const r = await fetch(`${STORE}/v1/global-config/ecfg_e2e/item/${item}`, { headers: { Authorization: "Bearer e2e" } })
  return ((await r.json()) as { value: Record<string, unknown> }).value[key]
}

test.describe.configure({ mode: "serial" })

test.beforeAll(async () => {
  await reset()
})
test.afterAll(async () => {
  await reset()
  await prisma.$disconnect()
})

test("구성원 — 화면 404 · API 403 · 로그인 안 하면 401", async ({ page }) => {
  await quickLogin(page, "사원1")
  await page.goto("/admin/flags")
  await expect(page.getByText(/could not be found|찾을 수 없/i).first()).toBeVisible({ timeout: 30_000 })
  await expect(page.locator("[data-admin-flags]")).toHaveCount(0)
  expect((await page.request.get("/api/admin/flags")).status()).toBe(403)
  expect((await page.request.put("/api/admin/flags", { data: { kind: "flag", key: "OMNIS_CLASSIFY", value: "on" } })).status()).toBe(403)
  expect(await stored("flags", "OMNIS_CLASSIFY")).toBeNull()
  await page.context().clearCookies()
  expect((await page.request.get("/api/admin/flags")).status()).toBe(401)
})

test("관리자 — 스위치를 누르면 저장 · 활동 기록, 「기본값」 을 누르면 저장값이 지워진다", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await quickLogin(page, "팀장")
  const since = new Date()
  await page.goto("/admin/flags")
  const row = page.locator('[data-flag="OMNIS_CLASSIFY"]')
  // 시험 환경에는 OMNIS_CLASSIFY 가 없다 → 기본값 off
  await expect(page.locator("[data-admin-flags]")).toHaveAttribute("data-flags-writable", "1", { timeout: 30_000 })
  await expect(row).toHaveAttribute("data-flag-source", "default")
  await expect(row).toHaveAttribute("data-flag-value", "off")
  // e2e 환경변수 OMNIS_PROACTIVE=on 은 환경변수 출처로 보인다
  await expect(page.locator('[data-flag="OMNIS_PROACTIVE"]')).toHaveAttribute("data-flag-source", "env")
  await expect(page.locator('[data-flag="OMNIS_PROACTIVE"]')).toHaveAttribute("data-flag-value", "on")

  await row.locator('[data-flag-choice="dry"]').click()
  await expect(row).toHaveAttribute("data-flag-source", "setting")
  await expect(row).toHaveAttribute("data-flag-value", "dry")
  expect(await stored("flags", "OMNIS_CLASSIFY")).toBe("dry")
  // 다른 칸은 그대로
  expect(await stored("flags", "OMNIS_COLLECT")).toBeNull()
  const log = await prisma.activityLog.findFirst({ where: { action: "flag.changed", entityId: "flags.OMNIS_CLASSIFY", createdAt: { gte: since } }, include: { user: { select: { name: true } } }, orderBy: { createdAt: "desc" } })
  expect(log?.user?.name).toBe("팀장")
  expect(log?.title).toContain("새벽 분류")
  expect(log?.title).toContain("기록만(dry)")

  // 다시 열어도 그대로(저장값)
  await page.reload()
  await expect(row).toHaveAttribute("data-flag-value", "dry", { timeout: 30_000 })
  expect(((await (await page.request.get("/api/admin/flags")).json()) as { flags: { key: string; value: string; source: string }[] }).flags.find((f) => f.key === "OMNIS_CLASSIFY")).toMatchObject({ value: "dry", source: "setting" })

  await row.locator('[data-flag-choice="__env"]').click()
  await expect(row).toHaveAttribute("data-flag-source", "default")
  await expect(row).toHaveAttribute("data-flag-value", "off")
  expect(await stored("flags", "OMNIS_CLASSIFY")).toBeNull()
  expect(await prisma.activityLog.count({ where: { action: "flag.changed", entityId: "flags.OMNIS_CLASSIFY", createdAt: { gte: since } } })).toBe(2)
})

test("거부 — 고를 수 없는 값 · 모르는 키 · 전원을 못 고르는 대상의 전원은 400 이고 저장되지 않는다", async ({ page }) => {
  await quickLogin(page, "팀장")
  const put = (data: unknown) => page.request.put("/api/admin/flags", { data })
  expect((await put({ kind: "flag", key: "OMNIS_CLASSIFY", value: "1" })).status()).toBe(400)
  expect((await put({ kind: "flag", key: "OMNIS_NOPE", value: "on" })).status()).toBe(400)
  expect((await put({ kind: "people", key: "proactive.users", value: { ids: [], all: true } })).status()).toBe(400)
  expect((await put({ kind: "people", key: "ai_survey.users", value: { ids: ["no-such-user"], all: false } })).status()).toBe(400)
  expect(await stored("flags", "OMNIS_CLASSIFY")).toBeNull()
  expect(await stored("flags", "OMNIS_NOPE")).toBeUndefined()
  expect(await stored("flag_people", "ai_survey.users")).toBeNull()
  expect(await stored("flag_people", "proactive.users")).toBeNull()
})

test("사람 대상 — 설문 대상을 사원1 로 좁히면 재배포 없이 사원2 에게 닫히고, 지우면 다시 열린다", async ({ browser }) => {
  const admin = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  await quickLogin(admin, "팀장")
  const member = await browser.newPage()
  await quickLogin(member, "사원2")
  const open = async () => (await member.request.get("/api/ai-survey/banner")).status()
  // e2e 환경변수는 전원("*")
  expect(await open()).not.toBe(404)

  await admin.goto("/admin/flags")
  const box = admin.locator('[data-flag-people="ai_survey.users"]')
  await expect(box).toHaveAttribute("data-flag-source", "env", { timeout: 30_000 })
  await expect(box.locator('[data-flag-person="*"]')).toHaveAttribute("aria-pressed", "true")
  await box.locator('[data-flag-person="*"]').click()
  await box.locator('[data-flag-person="사원1"]').click()
  await box.locator("[data-flag-people-save]").click()
  await expect(box).toHaveAttribute("data-flag-source", "setting")
  const one = await prisma.user.findFirstOrThrow({ where: { name: "사원1" }, select: { id: true } })
  expect(await stored("flag_people", "ai_survey.users")).toEqual([one.id])
  await expect.poll(open, { timeout: 45_000, intervals: [1_000, 5_000] }).toBe(404)
  expect(await prisma.activityLog.count({ where: { action: "flag.changed", entityId: "flag_people.ai_survey.users" } })).toBeGreaterThan(0)

  await box.locator("[data-flag-people-reset]").click()
  await expect(box).toHaveAttribute("data-flag-source", "env")
  expect(await stored("flag_people", "ai_survey.users")).toBeNull()
  await expect.poll(open, { timeout: 45_000, intervals: [1_000, 5_000] }).not.toBe(404)
  await admin.close()
  await member.close()
})
