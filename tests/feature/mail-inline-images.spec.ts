/**
 * 메일 이미지 — 본문이 cid 로 부른 그림은 본문 자리에, 이미지 첨부는 썸네일 격자(늦게 받기)로, 같은 파일은 한 번만.
 * 누르면 채팅과 같은 사진 뷰어. 이미지가 아닌 첨부는 칩 그대로. 예전 형식으로 가져온 줄은 열 때 원문에서 다시 읽어 고친다.
 * 2026-12-16 운영 UID 3721(전달 메일): 서명 그림이 칩으로 두 벌씩 8개 보였다. 목 메일 서버(MAIL_TRANSPORT=mock)의 inline-img 견본.
 *
 *   pnpm run test:e2e:local tests/feature/mail-inline-images.spec.ts
 */
import { expect, test, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login } from "./_setup"

const prisma = new PrismaClient()
const LOCAL_DB = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")
const ADDR = "inline-img-mail@haddscience.example"

test.describe.configure({ mode: "serial" })
test.skip(!LOCAL_DB, "시험 DB 를 직접 읽고 고친다")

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

async function openFwd(page: Page) {
  await page.goto("/mail")
  const row = page.locator("[data-mail-thread-row]").filter({ hasText: "시약 주문" })
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.click()
  await expect(page.locator("[data-mail-thread-subject]")).toHaveText("Fwd: 시약 주문 관련", { timeout: 20_000 })
}

/** 본문 그림 · 격자 · 칩을 본다 — 서명 그림은 본문에만, 사진 · 차트는 한 번씩 격자에, PDF 는 칩 */
async function expectLaidOut(page: Page) {
  const bodyImg = page.locator(".mail-html img")
  await expect(bodyImg).toHaveCount(1)
  await expect(bodyImg).toHaveAttribute("src", /\/api\/mail\/attachments\/[^/]+\/0\?inline=1$/)
  await expect(bodyImg).toHaveAttribute("loading", "lazy")
  await expect.poll(() => bodyImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth), { timeout: 20_000 }).toBe(160)
  const tiles = page.locator("[data-mail-image]")
  await expect(tiles).toHaveCount(2)
  await expect(tiles.nth(0)).toHaveAttribute("aria-label", "photo.jpg")
  await expect(tiles.nth(1)).toHaveAttribute("aria-label", "chart.png")
  await expect(tiles.locator("img").first()).toHaveAttribute("loading", "lazy")
  await expect(tiles.locator("img").first()).toHaveAttribute("src", /\?inline=1&w=240$/)
  for (const t of await tiles.all()) await expect(t).toHaveAttribute("data-state", "ok", { timeout: 20_000 })
  // 썸네일은 줄인 WebP
  const thumb = await page.request.get((await tiles.locator("img").first().getAttribute("src"))!)
  expect(thumb.headers()["content-type"]).toBe("image/webp")
  const chips = page.locator("[data-mail-attachment]")
  await expect(chips).toHaveCount(1)
  await expect(chips).toContainText("주문서.pdf")
}

async function expectViewer(page: Page) {
  await page.locator("[data-mail-image]").first().click()
  const v = page.locator("[data-photo-viewer]")
  await expect(v).toBeVisible()
  await expect(v.locator("img[data-viewer-src]")).toHaveAttribute("alt", "photo.jpg")
  await expect(v.locator("img[data-viewer-src]")).toHaveAttribute("data-viewer-src", "original", { timeout: 20_000 })
  await expect(v.getByRole("button", { name: "2번째 사진" })).toBeVisible()
  await page.keyboard.press("ArrowRight")
  await expect(v.locator("img[data-viewer-src]")).toHaveAttribute("alt", "chart.png")
  await page.keyboard.press("Escape")
  await expect(v).toHaveCount(0)
}

test("PC — 본문 안 그림은 본문에, 이미지 첨부는 격자로 한 번씩, PDF 는 칩. 누르면 사진 뷰어. 예전 줄은 열 때 고친다", async ({ page }) => {
  test.setTimeout(150_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page, "부팀장")
  await cleanup()
  expect((await page.request.get("/api/mail", { timeout: 90_000 })).status()).toBe(200)
  expect((await page.request.post("/api/mail/connect", { data: { address: ADDR, password: "mock-ok" } })).ok()).toBe(true)
  await openFwd(page)
  await expectLaidOut(page)
  await expectViewer(page)

  // 예전 형식(cid · 해시 없이, 그림은 data: 로 본문에)으로 되돌려 두면 — 열 때 원문을 다시 읽어 같은 화면이 된다
  const acc = await prisma.mailAccount.findFirstOrThrow({ where: { address: ADDR } })
  const row = await prisma.mailMessage.findFirstOrThrow({ where: { userId: acc.userId, subject: "Fwd: 시약 주문 관련" } })
  const old = (row.attachments as { index: number; filename: string; size: number; contentType: string }[]).map(({ index, filename, size, contentType }) => ({ index, filename, size, contentType }))
  await prisma.mailMessage.update({ where: { id: row.id }, data: { attachments: old, html: '<p>확인 부탁드립니다.</p><p><img src="data:image/png;base64,iVBORw0KGgo" /></p>' } })
  await page.reload()
  await expect(page.locator("[data-mail-thread-subject]")).toBeVisible({ timeout: 20_000 })
  await expectLaidOut(page)
  const fixed = await prisma.mailMessage.findUniqueOrThrow({ where: { id: row.id } })
  expect((fixed.attachments as { sum?: string }[]).every((a) => typeof a.sum === "string")).toBe(true)
  expect(fixed.html).toContain("cid:logo@sig")
})

test("폰 — 격자가 화면 안에 들고, 누르면 사진 뷰어", async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 390, height: 844 })
  await login(page, "부팀장")
  await openFwd(page)
  await expectLaidOut(page)
  const grid = (await page.locator("[data-mail-images]").boundingBox())!
  expect(grid.x).toBeGreaterThanOrEqual(0)
  expect(grid.x + grid.width).toBeLessThanOrEqual(390)
  const tile = (await page.locator("[data-mail-image]").first().boundingBox())!
  expect(Math.abs(tile.width - tile.height)).toBeLessThanOrEqual(1)
  expect(tile.width).toBeGreaterThan(90)
  await expectViewer(page)
})
