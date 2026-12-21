/**
 * 세션 길이 · 다른 기기 모두 로그아웃(2026-12-21).
 * 지키는 것:
 *  - 세션 쿠키는 180일 — 쓰는 동안 계속 늘어난다(lib/auth.ts SESSION_MAX_AGE_S)
 *  - 마이의 「다른 기기 모두 로그아웃」 — 누른 기기는 남고, 다른 기기의 세션은 다음 요청에서 빈다(lib/session-epoch.ts)
 * 시험용 계정을 만들고 지운다 — 데모 계정의 세션 세대를 올리면 다른 시험의 세션이 끊긴다. 로컬 DB(CI · e2e-local)에서만 돈다.
 */
import { randomUUID } from "node:crypto"
import { expect, test, type Browser, type Page } from "@playwright/test"
import { hashSync } from "bcryptjs"
import { PrismaClient } from "../../generated/prisma/client"
import { hideSurveyBanner } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
const prisma = LOCAL_DB ? new PrismaClient() : (null as unknown as PrismaClient)
const NAME = `e2e세션-${randomUUID().slice(0, 6)}`
const PASSWORD = "e2e-session-password-2026"
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
let userId = ""

test.skip(!LOCAL_DB, "시험 DB 에 계정을 만든다")
test.describe.configure({ mode: "serial" })

test.beforeAll(async () => {
  const u = await prisma.user.create({
    data: { name: NAME, role: "MEMBER", passwordHash: hashSync(PASSWORD, 10), onboardingCompletedAt: new Date(), onboardingVideoSeenAt: new Date(), onboardingVersion: 99 },
  })
  userId = u.id
})
test.afterAll(async () => {
  if (userId) {
    await prisma.activityLog.deleteMany({ where: { userId } })
    await prisma.user.delete({ where: { id: userId } }).catch(() => {})
  }
  await prisma?.$disconnect()
})

async function signIn(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext(PHONE)
  const page = await ctx.newPage()
  await page.addInitScript(() => {
    localStorage.setItem("omnis:nudge-off:install", "1")
    localStorage.setItem("omnis:nudge-off:push", "1")
  })
  await hideSurveyBanner(page)
  await page.goto("/login")
  await page.getByRole("textbox", { name: "이름" }).fill(NAME)
  await page.getByRole("button", { name: "비밀번호로 로그인" }).click()
  await page.getByRole("textbox", { name: "비밀번호" }).fill(PASSWORD)
  await page.getByRole("button", { name: "로그인", exact: true }).click()
  await page.waitForURL("**/chat", { timeout: 30_000 })
  return page
}

const sessionUser = async (page: Page) =>
  ((await (await page.request.get("/api/auth/session")).json().catch(() => null)) as { user?: { name?: string } } | null)?.user?.name ?? null

test("세션 쿠키는 180일", async ({ browser }) => {
  const page = await signIn(browser)
  const cookie = (await page.context().cookies()).find((c) => /authjs\.session-token/.test(c.name))
  expect(cookie).toBeTruthy()
  const days = (cookie!.expires * 1000 - Date.now()) / 86_400_000
  expect(days).toBeGreaterThan(179)
  expect(days).toBeLessThanOrEqual(180.01)
  await page.context().close()
})

test("다른 기기 모두 로그아웃 — 누른 기기는 남고 다른 기기는 끊긴다", async ({ browser }) => {
  const here = await signIn(browser)
  const other = await signIn(browser)
  expect(await sessionUser(other)).toBe(NAME)

  await here.goto("/settings")
  await here.getByRole("button", { name: "다른 기기 모두 로그아웃" }).click()
  await expect(here.getByText("다른 기기에서 모두 로그아웃했습니다")).toBeVisible({ timeout: 15_000 })
  expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).sessionEpoch).toBe(1)

  // 다른 기기 — 다음 요청에서 세션이 빈다
  expect(await sessionUser(other)).toBeNull()
  await other.goto("/chat")
  await other.waitForURL("**/login**", { timeout: 30_000 })

  // 누른 기기 — 그대로 쓴다(화면 이동 · 세션 모두)
  expect(await sessionUser(here)).toBe(NAME)
  await here.goto("/chat")
  await expect(here).toHaveURL(/\/chat/)
  await here.reload()
  expect(await sessionUser(here)).toBe(NAME)

  // 다시 로그인하면 새 세대로 들어온다
  const again = await signIn(browser)
  expect(await sessionUser(again)).toBe(NAME)
  await Promise.all([here.context().close(), other.context().close(), again.context().close()])
})
