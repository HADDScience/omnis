/**
 * 옴니스 방 입력창(2026-12-02) — 다른 방과 같은 한 줄 입력창 안, 보내기 앞의 작은 원 · 정보 시트(모델 · 컨텍스트 · 사용량 · 권한 모드) · / 명령 목록.
 * 폰에서는 입력창 아래 상태 줄이 없다. 모델은 바꾸지 않는다(시트에 고르는 칸이 없다). 권한 모드는 시트에서 바뀐다.
 */
import { expect, test, type Page } from "@playwright/test"
import { quickLogin } from "./_setup"

const PILL = "section [data-composer-pill]"
const box = (page: Page) => page.locator(`${PILL} textarea`).first()

async function openNew(page: Page) {
  await page.goto("/chat/new")
  await box(page).waitFor({ timeout: 30_000 })
  await expect.poll(() => box(page).evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps"))), { timeout: 30_000 }).toBe(true)
}

test.describe("폰", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test("모델 · 컨텍스트 원은 입력창 안에 있고, 누르면 정보 시트 — 모델은 보이기만, 권한 모드는 바뀐다", async ({ page }) => {
    await quickLogin(page, "사원1")
    await page.request.patch("/api/agent/permission-mode", { data: { mode: "ASK" } })
    await openNew(page)
    const chip = page.locator(`${PILL} [data-agent-model-chip]`)
    await expect(chip).toBeVisible()
    await expect(page.locator("section [data-agent-status]:visible")).toHaveCount(0)

    await chip.tap()
    const sheet = page.locator("[data-agent-status-sheet]")
    await expect(sheet).toBeVisible()
    for (const s of ["model", "context", "usage", "mode"]) await expect(sheet.locator(`[data-status-section="${s}"]`), s).toBeVisible()
    // 모델을 고르는 칸이 없다 — 권한 모드 셋 말고는 고르는 단추가 없다
    await expect(sheet.locator('[role="radio"]')).toHaveCount(3)
    await expect(sheet.locator('[data-status-section="model"] button')).toHaveCount(0)

    await sheet.locator('[data-mode="AUTO"]').tap()
    await expect(sheet.locator('[data-mode="AUTO"]')).toHaveAttribute("aria-checked", "true")
    await expect.poll(async () => ((await (await page.request.get("/api/agent/permission-mode")).json()) as { mode: string }).mode).toBe("AUTO")
    await page.keyboard.press("Escape")
    await expect(chip.locator('[data-agent-chip-mode="자동 승인"]')).toHaveCount(1)
    await expect(chip).toHaveAttribute("aria-label", /자동 승인/)
    await page.request.patch("/api/agent/permission-mode", { data: { mode: "ASK" } })
  })

  test("/ 를 치면 명령 목록 — 거르고, Enter 로 실행한다", async ({ page }) => {
    await quickLogin(page, "사원1")
    await openNew(page)
    await box(page).fill("/")
    const list = page.locator("[data-omnis-commands]")
    await expect(list).toBeVisible()
    // 새 대화에는 지울 대화가 없다
    await expect(list.locator("[data-command]")).toHaveText([/\/model/, /\/mode/, /\/usage/, /\/feedback/, /\/bug/, /\/new/])
    await box(page).fill("/us")
    await expect(list.locator("[data-command]")).toHaveCount(1)
    await box(page).press("Enter")
    await expect(page.locator("[data-agent-status-sheet]")).toBeVisible()
    await expect(box(page)).toHaveValue("")
    await page.keyboard.press("Escape")

    // 빈칸이 들어가면 그냥 옴니스에게 보낼 글이다
    await box(page).fill("/model 알려줘")
    await expect(list).toHaveCount(0)

    await box(page).fill("/bug")
    await box(page).press("Enter")
    const dialog = page.getByRole("dialog", { name: "문의·의견 보내기" })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole("radio", { name: "불편 · 오류" })).toHaveAttribute("aria-checked", "true")
  })
})
