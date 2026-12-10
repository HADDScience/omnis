import { test, expect, type Page } from "@playwright/test"
import { login } from "./_setup"
import { resetArchiveTabs } from "./_actions"

/**
 * 아카이브 「고정한 탭」 — 폰 막대와 PC 띠가 같이 쓰는 하나의 설정(서버의 사람별 workspaceLayout.archiveTabs).
 * PC 띠는 일곱 개 모두: 고정한 탭을 같은 순서로 앞에, 나머지는 옅게 뒤에. 끌어 순서를 바꾸고 메뉴로 고정 / 해제한다.
 * 바꾸면 폰 막대(앞에서부터 칸 수만큼)에 그대로 간다.
 */
// 운영 빌드는 앞 화면의 띠를 숨긴 채 남겨 둔다 — 보이는 띠 하나로 좁힌다
const strip = (page: Page) => page.locator("[data-archive-strip]").filter({ visible: true })
const stripOrder = (page: Page) => strip(page).locator("[data-archive-strip-tab]").evaluateAll((els) => els.map((e) => `${e.getAttribute("data-archive-strip-tab")}${e.hasAttribute("data-pinned") ? "*" : ""}`))

/**
 * 고정한 탭 하나를 다른 탭 앞으로 끈다(motion Reorder). 프레임마다 쉬어 가며 움직이고, 끌기로 잡히지 않았으면 다시 끈다 —
 * 빠른 CI 에서 한 번에 움직이면 끌기 문턱을 넘기 전에 놓여 순서가 그대로였다(2026-12-02 #325 CI)
 */
async function dragBefore(page: Page, key: string, before: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const from = await strip(page).locator(`[data-archive-pinned="${key}"]`).boundingBox()
    const to = await strip(page).locator(`[data-archive-pinned="${before}"]`).boundingBox()
    const y = from!.y + from!.height / 2
    const x0 = from!.x + from!.width / 2
    const x1 = to!.x + 4
    await page.mouse.move(x0, y)
    await page.mouse.down()
    await page.mouse.move(x0 - 6, y)
    await page.waitForTimeout(50)
    for (let i = 1; i <= 20; i++) {
      await page.mouse.move(x0 + ((x1 - x0) * i) / 20, y)
      await page.waitForTimeout(16)
    }
    await page.waitForTimeout(100)
    await page.mouse.up()
    const order = await stripOrder(page)
    if (order.indexOf(`${key}*`) < order.indexOf(`${before}*`)) return
    await page.waitForTimeout(300)
  }
}

test.describe("아카이브 고정한 탭(PC 띠 ↔ 폰 막대)", { tag: "@archive" }, () => {
  test.beforeEach(async ({ page }) => {
    await login(page, "팀장")
    await page.goto("/omnis/grants")
    await resetArchiveTabs(page)
  })
  test.afterEach(async ({ page }) => {
    await page.request.put("/api/workspace-layout", { data: { layout: {} } })
  })

  // 지키는 것: PC 에서 고정 · 순서를 바꾸면 서버에 남고, 폰 폭의 막대가 같은 순서로 앞에서부터 보인다
  test("PC 띠에서 고정 · 끌어 순서 바꾸기 → 폰 막대에 반영", async ({ page }) => {
    await expect.poll(() => stripOrder(page)).toEqual(["cards*", "grants*", "certs*", "nas*", "ip", "crm", "meetings"])

    // 작은 메뉴로 고객·견적 고정, 지식 카드 고정 해제
    await strip(page).locator("[data-archive-pin-menu]").click()
    await page.locator('[data-archive-pin-option="crm"]').click()
    await page.keyboard.press("Escape")
    await expect.poll(() => stripOrder(page)).toEqual(["cards*", "grants*", "certs*", "nas*", "crm*", "ip", "meetings"])
    // 우클릭으로 해제
    await strip(page).locator('[data-archive-strip-tab="cards"]').click({ button: "right" })
    await page.locator('[data-archive-pin-toggle="cards"]').click()
    await expect.poll(() => stripOrder(page)).toEqual(["grants*", "certs*", "nas*", "crm*", "cards", "ip", "meetings"])

    // 고객·견적을 맨 앞으로 끈다
    await dragBefore(page, "crm", "grants")
    await expect.poll(() => stripOrder(page)).toEqual(["crm*", "grants*", "certs*", "nas*", "cards", "ip", "meetings"])
    await expect.poll(async () => (await (await page.request.get("/api/workspace-layout")).json()).layout?.archiveTabs, { timeout: 30_000 }).toEqual(["crm", "grants", "certs", "nas"])
    // 끈 뒤에도 지금 화면 그대로(끌기는 이동이 아니다)
    await expect(page).toHaveURL(/\/omnis\/grants/)

    // 폰 폭 — 막대가 같은 순서로 앞에서부터 넷
    await page.setViewportSize({ width: 390, height: 844 })
    const nav = page.getByRole("navigation", { name: "주 메뉴" }).filter({ visible: true })
    await expect
      .poll(() => nav.locator("[data-archive-tabs] [data-archive-tab]").evaluateAll((els) => els.map((e) => e.getAttribute("data-archive-tab"))))
      .toEqual(["crm", "grants", "certs", "nas"])
  })

  // 지키는 것: PC 에서 폰 칸 수보다 많이 고정해도 폰은 앞에서부터 칸 수만큼, 폰에서 칸을 바꿔도 PC 에서 더 고정한 탭은 남는다
  test("폰 칸 수보다 많이 고정 — 폰은 앞에서부터, 폰에서 바꿔도 뒤의 고정은 남는다", async ({ page }) => {
    await strip(page).locator("[data-archive-pin-menu]").click()
    await page.locator('[data-archive-pin-option="ip"]').click()
    await page.keyboard.press("Escape")
    await expect.poll(() => stripOrder(page)).toEqual(["cards*", "grants*", "certs*", "nas*", "ip*", "crm", "meetings"])

    await page.setViewportSize({ width: 390, height: 844 })
    const nav = page.getByRole("navigation", { name: "주 메뉴" }).filter({ visible: true })
    const order = () => nav.locator("[data-archive-tabs] [data-archive-tab]").evaluateAll((els) => els.map((e) => e.getAttribute("data-archive-tab")))
    await expect.poll(order).toEqual(["cards", "grants", "certs", "nas"])
    // 지금 칸(국가과제)을 시트로 고객·견적으로
    await nav.locator('[data-archive-tab="grants"]').click()
    await page.locator('[data-archive-choice="crm"]').click()
    await expect.poll(order).toEqual(["cards", "crm", "certs", "nas"])
    await expect.poll(async () => (await (await page.request.get("/api/workspace-layout")).json()).layout?.archiveTabs, { timeout: 30_000 }).toEqual(["cards", "crm", "certs", "nas", "ip"])
  })
})
