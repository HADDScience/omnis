/**
 * 비밀번호 보기 — 로그인 · 초대 가입(비밀번호 · 확인) · 비밀번호 바꾸기의 칸마다 눈 아이콘 토글(components/ui/password-input.tsx).
 * 누르면 글자가 보이고 다시 누르면 숨는다. 자동완성 값 · 초점(폰 키보드)은 그대로. 초대 화면은 인앱 브라우저의 작은 높이에서도 본다.
 * SHOT_DIR 을 주면 화면을 찍는다(SHOT_PREFIX 로 전 · 후 구분).
 */
import path from "node:path"
import { createHash, randomBytes } from "node:crypto"
import { hashSync } from "bcryptjs"
import { expect, test, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login } from "./_setup"

const prisma = new PrismaClient()
const LOCAL_DB = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")
const shots = process.env.SHOT_DIR
const prefix = process.env.SHOT_PREFIX ?? "after"
const tag = `pwr${Date.now().toString(36)}`

test.afterAll(async () => {
  await prisma.user.deleteMany({ where: { name: { startsWith: tag } } }).catch(() => {})
  await prisma.$disconnect()
})

async function shot(page: Page, name: string) {
  if (!shots) return
  await page.waitForTimeout(300)
  await page.screenshot({ path: path.join(shots, `${prefix}-${name}.png`) })
}

async function invite(page: Page) {
  const token = randomBytes(32).toString("base64url")
  const user = await prisma.user.create({
    data: { name: `${tag}${randomBytes(2).toString("hex")}`, role: "INTERN", isActive: false, passwordHash: hashSync(randomBytes(16).toString("hex"), 10) },
  })
  await prisma.inviteLink.create({
    data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86_400_000) },
  })
  await page.goto(`/invite/${token}`)
  await expect(page.getByText(`${user.name} 님, 반갑습니다`)).toBeVisible({ timeout: 30_000 })
}

/** 눈 토글 한 번 → 글자 보임 · 초점은 칸에, 한 번 더 → 숨김 */
async function checkToggle(page: Page, id: string, label: string, value: string) {
  const input = page.locator(`#${id}`)
  // 이름은 「보기 ↔ 숨기기」 로 바뀐다 — 칸을 가리키는 aria-controls 로 잡는다
  const toggle = page.locator(`button[aria-controls="${id}"]`)
  await expect(toggle).toHaveAccessibleName(`${label} 보기`)
  await input.fill(value)
  await input.focus()
  await expect(input).toHaveAttribute("type", "password")
  await expect(toggle).toHaveAttribute("aria-pressed", "false")
  const box = (await toggle.boundingBox())!
  expect(box.width).toBeGreaterThanOrEqual(44)
  expect(box.height).toBeGreaterThanOrEqual(44)
  await toggle.click()
  await expect(input).toHaveAttribute("type", "text")
  await expect(toggle).toHaveAttribute("aria-pressed", "true")
  await expect(toggle).toHaveAccessibleName(`${label} 숨기기`)
  await expect(input).toBeFocused()
  await expect(input).toHaveValue(value)
  await toggle.click()
  await expect(input).toHaveAttribute("type", "password")
  await expect(toggle).toHaveAttribute("aria-pressed", "false")
  await expect(input).toHaveValue(value)
}

test.describe("화면", () => {
  test("로그인 · 초대 · 비밀번호 바꾸기 — PC · 폰 · 인앱 작은 높이", async ({ page }) => {
    test.skip(!LOCAL_DB, "시험 DB 를 직접 쓴다")
    test.setTimeout(180_000)
    for (const [kind, viewport] of [["pc", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }], ["inapp", { width: 375, height: 560 }]] as const) {
      await page.setViewportSize(viewport)
      await page.context().clearCookies()
      await page.goto("/login")
      await page.getByRole("button", { name: "비밀번호로 로그인" }).click({ timeout: 30_000 })
      await page.locator("#password").waitFor({ timeout: 30_000 })
      await page.locator("#password").fill("demo1234")
      await shot(page, `${kind}-login`)
      await invite(page)
      await page.locator("#invite-password").fill("intern-pass-2026")
      await page.locator("#invite-confirm").fill("intern-pass-2026")
      await page.locator("#invite-confirm").focus()
      await shot(page, `${kind}-invite`)
      // 첫 칸을 보이게 켠 모습(토글이 있을 때만 — 바꾸기 전 화면에는 없다)
      const eye = page.locator('button[aria-controls="invite-password"]')
      if (await eye.count()) {
        await eye.click()
        await shot(page, `${kind}-invite-shown`)
      }
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await login(page, "사원2")
    await page.goto("/account/password")
    await page.locator("#new-password").waitFor({ timeout: 30_000 })
    await page.locator("#current-password").fill("demo1234")
    await page.locator("#new-password").fill("e2e-next-pass-1234")
    await shot(page, "phone-change-password")
  })
})

test.describe("동작", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test("로그인 — 눈 토글로 보이고 숨고, 자동완성 current-password 는 그대로", async ({ page }) => {
    await page.goto("/login")
    await page.getByRole("button", { name: "비밀번호로 로그인" }).click()
    await expect(page.locator("#password")).toHaveAttribute("autocomplete", "current-password")
    await checkToggle(page, "password", "비밀번호", "demo1234")
  })

  test("초대 가입 — 비밀번호 · 확인 칸이 따로 켜지고, 인앱 작은 높이에서도 토글이 칸 안에 있다", async ({ page }) => {
    test.skip(!LOCAL_DB, "시험 DB 를 직접 쓴다")
    await page.setViewportSize({ width: 375, height: 560 })
    await invite(page)
    const pw = page.locator("#invite-password")
    const confirm = page.locator("#invite-confirm")
    for (const el of [pw, confirm]) await expect(el).toHaveAttribute("autocomplete", "new-password")
    await checkToggle(page, "invite-password", "비밀번호", "intern-pass-2026")
    await checkToggle(page, "invite-confirm", "비밀번호 확인", "intern-pass-2026")
    // 한쪽만 켜도 다른 쪽은 그대로
    await page.getByRole("button", { name: "비밀번호 보기", exact: true }).click()
    await expect(pw).toHaveAttribute("type", "text")
    await expect(confirm).toHaveAttribute("type", "password")
    // 토글이 칸 오른쪽 안쪽에 있다
    const field = (await confirm.boundingBox())!
    const eye = (await page.getByRole("button", { name: "비밀번호 확인 보기" }).boundingBox())!
    expect(eye.x).toBeGreaterThanOrEqual(field.x)
    expect(eye.x + eye.width).toBeLessThanOrEqual(field.x + field.width + 0.5)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })

  test("비밀번호 바꾸기 — 세 칸 모두 토글", async ({ page }) => {
    await login(page, "사원2")
    await page.goto("/account/password")
    for (const [id, label, ac] of [["current-password", "지금 비밀번호", "current-password"], ["new-password", "새 비밀번호", "new-password"], ["confirm-password", "새 비밀번호 확인", "new-password"]] as const) {
      await expect(page.locator(`#${id}`)).toHaveAttribute("autocomplete", ac)
      await checkToggle(page, id, label, "e2e-pass-1234")
    }
  })
})
