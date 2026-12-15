/**
 * 메일 탭 — 폰에서 목록 · 읽기 · 임시보관이 채팅 목록처럼 아래 nav(유리 캡슐) 뒤로 흐른다.
 * 스크롤 칸은 화면 끝까지 가고, 끝 여백이 nav 높이 + safe-area 만큼 있어 마지막 줄 · 새 메일 단추 · 답장 단추가 nav 에 가리지 않는다.
 * 연결 전(연결 카드)은 흐르지 않는다 — 셸이 nav 자리를 비워 둔다. PC 는 nav 가 위에 있어 그대로다. 목 메일 서버(MAIL_TRANSPORT=mock).
 *
 *   pnpm run test:e2e:local tests/feature/mail-nav-flow.spec.ts
 */
import { expect, test, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login } from "./_setup"

const prisma = new PrismaClient()
const LOCAL_DB = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")
const ADDR = "mail-nav-flow@haddscience.example"

test.describe.configure({ mode: "serial" })
test.skip(!LOCAL_DB, "시험 DB 를 직접 고친다")

async function cleanup() {
  const acc = await prisma.mailAccount.findFirst({ where: { address: ADDR } })
  if (acc) await prisma.mailMessage.deleteMany({ where: { userId: acc.userId } }).catch(() => {})
  await prisma.mailAccount.deleteMany({ where: { address: ADDR } }).catch(() => {})
  await prisma.user.updateMany({ where: { email: ADDR }, data: { email: null } }).catch(() => {})
}

test.afterAll(async () => {
  await cleanup()
  await prisma.$disconnect()
})

const box = async (page: Page, sel: string) => (await page.locator(sel).filter({ visible: true }).first().boundingBox())!
const bottom = (b: { y: number; height: number }) => Math.round(b.y + b.height)
const list = 'nav[aria-label="메일 스레드"], nav[aria-label="임시보관함"]'

test("폰 — 목록 · 읽기 · 임시보관이 nav 뒤로 흐르고, 끝은 nav 에 가리지 않는다. 연결 전은 흐르지 않는다", async ({ page }) => {
  test.setTimeout(180_000)
  await page.setViewportSize({ width: 390, height: 844 })
  await login(page, "팀장")
  await cleanup()
  expect((await page.request.get("/api/mail", { timeout: 90_000 })).status()).toBe(200)

  // 연결 전 — 셸이 nav 자리를 비운다(흐르지 않는다)
  await page.goto("/mail")
  await expect(page.locator("[data-mail-connect]")).toBeVisible({ timeout: 30_000 })
  await expect(page.locator("[data-mail-flow]")).toHaveCount(0)
  const navTop = Math.round((await box(page, "[data-phone-bottom-nav]:not([aria-hidden])")).y)
  expect(bottom(await box(page, "[data-mail-app]"))).toBeLessThanOrEqual(navTop)

  // 연결 뒤 — 목록 칸이 화면 끝까지 가고, 끝 여백은 nav 를 넘는다
  expect((await page.request.post("/api/mail/connect", { data: { address: ADDR, password: "mock-ok" } })).ok()).toBe(true)
  await page.goto("/mail")
  await expect(page.locator("[data-mail-thread-row]").first()).toBeVisible({ timeout: 30_000 })
  await expect(page.locator("[data-mail-flow]")).toHaveCount(1)
  expect(bottom(await box(page, list))).toBe(844)
  const pad = await page.locator(list).first().evaluate((el) => parseFloat(getComputedStyle(el).paddingBottom))
  expect(pad).toBeGreaterThan(844 - navTop)
  // 새 메일 단추는 nav 위에 뜬다
  expect(bottom(await box(page, "[data-mail-new]"))).toBeLessThanOrEqual(navTop)

  // 읽기 — 스크롤 칸이 화면 끝까지, 답장 단추는 nav 위
  await page.locator("[data-mail-thread-row]").first().click()
  await expect(page.locator("[data-mail-message]").first()).toBeVisible({ timeout: 20_000 })
  expect(bottom(await box(page, "[data-mail-thread] > div"))).toBe(844)
  await expect(page.locator("[data-mail-actions]")).toBeVisible()
  expect(bottom(await box(page, "[data-mail-actions]"))).toBeLessThanOrEqual(navTop)
  const threadPad = await page.locator("[data-mail-thread] > div > div").nth(1).evaluate((el) => parseFloat(getComputedStyle(el).paddingBottom))
  expect(threadPad).toBeGreaterThan(844 - (await box(page, "[data-mail-actions]")).y)

  // 임시보관 — 같은 목록 칸
  await page.locator("[data-mail-back]").click()
  await page.locator("[data-mail-new]").click()
  const panel = page.locator("[data-mail-compose]")
  await panel.getByLabel("받는 사람", { exact: true }).fill("buyer@partner.example")
  await panel.getByRole("button", { name: "닫기", exact: true }).click()
  await page.locator('[data-mail-folder="drafts"]').click()
  await expect(page.locator("[data-mail-draft-row]").first()).toBeVisible({ timeout: 15_000 })
  expect(bottom(await box(page, list))).toBe(844)
  for (const d of ((await (await page.request.get("/api/mail/drafts")).json()) as { drafts: { uid: number }[] }).drafts) await page.request.delete(`/api/mail/drafts/${d.uid}`)
})

test("PC — nav 가 위에 있어 목록 · 읽기는 화면 끝까지, 새 메일 단추는 오른쪽 아래 그대로", async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page, "팀장")
  await page.goto("/mail")
  await expect(page.locator("[data-mail-thread-row]").first()).toBeVisible({ timeout: 30_000 })
  expect(Math.abs(bottom(await box(page, list)) - 900)).toBeLessThanOrEqual(4)
  const fab = await box(page, "[data-mail-new]")
  expect(900 - bottom(fab)).toBeLessThan(40)
})
