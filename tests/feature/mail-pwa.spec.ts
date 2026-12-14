/**
 * iOS 홈 화면 앱(standalone)에서는 동영상 PiP 가 뜨지 않는다 — API 는 다 있다고 답하지만 창이 안 열린다
 * (WebKit 280627 · 303885, 2026-12-14 정우창 실기기). 그래서 「작은 안내 띄우기」 를 숨기고,
 * 「웍스 메일 연결」 을 누르면 바로 웍스로 보내지 않고 할 일을 먼저 보여 준 뒤 「웍스로 가기」 로 보낸다.
 * CI 는 Chromium 이라 iOS 홈 화면 앱을 흉내 낸다(navigator.standalone · webkit PiP API).
 */
import { expect, test } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { WORKS_STEPS } from "../../lib/mail/connect-steps"
import { login } from "./_setup"

const prisma = new PrismaClient()
const LOCAL_DB = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")
const WORKS = "https://common.worksmobile.com/security-settings/app-password"

test("iOS 홈 화면 앱 — 작은 안내 창 대신 할 일을 먼저 보여 주고 웍스로 보낸다", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 에서 연결 상태를 비운다")
  test.setTimeout(120_000)
  const me = await prisma.user.findUniqueOrThrow({ where: { name: "사원1" }, select: { id: true } })
  await prisma.mailMessage.deleteMany({ where: { userId: me.id } })
  await prisma.mailAccount.deleteMany({ where: { userId: me.id } })

  await page.setViewportSize({ width: 390, height: 844 })
  await login(page, "사원1")
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "standalone", { value: true, configurable: true })
    const proto = HTMLVideoElement.prototype as unknown as Record<string, unknown>
    proto.webkitSupportsPresentationMode = () => true
    proto.webkitSetPresentationMode = () => {}
    sessionStorage.removeItem("omnis:mail-connect")
  })
  await page.context().route("https://common.worksmobile.com/**", (r) => r.fulfill({ contentType: "text/html", body: "<title>works</title>" }))
  await page.goto("/mail")
  const card = page.locator("[data-mail-connect]")
  await card.locator("[data-mail-start]").click({ timeout: 30_000 })

  // 웍스로 바로 가지 않는다 — 할 일 목록과 「웍스로 가기」
  const guide = card.locator("[data-mail-guide]")
  await expect(guide.locator("[data-mail-works-steps] > li")).toHaveCount(WORKS_STEPS.length)
  await expect(guide.locator("[data-mail-go-works]")).toBeVisible()
  expect(page.context().pages()).toHaveLength(1)
  // 동영상 PiP 는 준비하지도, 권하지도 않는다
  await expect(page.locator("video[data-mail-video-pip]")).toHaveCount(0)
  await expect(guide.locator("[data-mail-video-pip-open]")).toHaveCount(0)

  // 「웍스로 가기」 — 링크 그대로 웍스
  const tab = page.context().waitForEvent("page")
  await guide.locator("[data-mail-go-works]").click()
  const works = await tab
  await expect.poll(() => works.url()).toBe(WORKS)
  await works.close()

  // 돌아오면 붙여넣기부터
  await page.bringToFront()
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await expect(guide).toHaveAttribute("data-returned", "")
  await expect(guide.locator("[data-mail-paste-form]")).toBeVisible()
  await expect(guide.locator("[data-mail-go-works]")).toHaveCount(0)
})
