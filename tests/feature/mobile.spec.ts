import { test, expect, type Page } from "@playwright/test"
import { login } from "./_setup"
import { gotoTab, openMy, resetArchiveTabs } from "./_actions"

/**
 * 폰(390px 터치) 화면 게이트. `mobile` 프로젝트가 이 파일(@mobile)만 돈다.
 * 2026-10-29 폰에서 업무 현황 칩이 44px 알약으로 부풀고 툴바가 두 줄로 꺾였는데, CI 는 PC 크기만 돌아 놓쳤다.
 */

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow, "페이지가 가로로 밀리면 안 된다").toBeLessThanOrEqual(0)
}

test.describe("폰 화면", { tag: "@mobile" }, () => {
  test.beforeEach(async ({ page }) => {
    await login(page, "팀장")
  })

  // 지키는 것: 폰에서는 화면 아래 주 메뉴로 채팅 · 업무 · 캘린더 · 아카이브를 오가고, 어느 탭도 가로로 밀리지 않는다
  test("하단 주 메뉴로 탭을 오가고 가로로 밀리지 않는다", async ({ page }) => {
    const nav = page.getByRole("navigation", { name: "주 메뉴" }).filter({ visible: true })
    const box = await nav.boundingBox()
    expect(box!.y, "폰의 주 메뉴는 화면 아래쪽에 있다").toBeGreaterThan(844 / 2)
    for (const name of ["채팅", "업무", "캘린더", "아카이브"]) {
      // 채팅 탭은 패널을 여는 단추였다가 채팅 홈이 생기며 링크가 됐다(CHAT_HOME_READY)
      await expect(nav.getByRole("link", { name, exact: true })).toBeVisible()
    }
    await expectNoHorizontalScroll(page)
    for (const tab of ["캘린더", "아카이브", "업무"] as const) {
      await gotoTab(page, tab)
      await expectNoHorizontalScroll(page)
    }
  })

  // 지키는 것: 아카이브 막대는 어느 칸이든 바꿀 수 있다 — 지금 탭 칸을 한 번 더 누르면 시트가 오르고, 고르면 그 칸만
  // 바뀐다(다른 칸 · 순서는 그대로). 막대 · ^v 는 화면 도착을 기다리지 않고 바로 바뀐다(2026-12-02 「마지막 칸만 바뀐다 · 멈춰 있다」)
  test("아카이브 막대는 어느 칸이든 시트로 바꾸고, 막대는 누른 즉시 바뀐다", async ({ page }) => {
    await resetArchiveTabs(page)
    await gotoTab(page, "아카이브")
    // 막대는 DOM 으로 찾는다 — 시트가 닫히는 동안(0.3초 남짓) 페이지가 aria-hidden 이라 역할로 찾으면 막대가 0개로 읽힌다.
    // 이 시험은 막대가 「즉시」 바뀌는지를 보므로, 그 사이에도 막대 자체를 읽어야 한다(2026-12-02 CI #327)
    const nav = page.locator('nav[aria-label="주 메뉴"]').filter({ visible: true })
    const order = () => nav.locator("[data-archive-tabs] [data-archive-tab]").evaluateAll((els) => els.map((e) => e.getAttribute("data-archive-tab")))
    await expect.poll(order).toEqual(["cards", "grants", "certs", "nas"])
    const tab = (k: string) => nav.locator(`[data-archive-tab="${k}"]`)

    // 첫째 칸(지식 카드 — 지금 화면): 한 번 더 → 시트 → 지식재산권
    await expect(tab("cards").locator("[data-archive-unfold]")).toBeVisible()
    await tab("cards").click()
    await page.locator('[data-archive-choice="ip"]').click()
    // 화면 도착 전에 막대가 먼저 바뀐다 — 짧게 본다
    await expect.poll(order, { timeout: 500 }).toEqual(["ip", "grants", "certs", "nas"])
    await expect(tab("ip").locator("[data-archive-unfold]")).toBeVisible({ timeout: 500 })
    await page.waitForURL(/\/ip(\?|$)/)

    // 셋째 칸(인증): 눌러 옮기고 → 한 번 더 → 시트 → 고객·견적. 첫째 · 둘째 · 넷째 칸은 그대로
    await tab("certs").click()
    await expect(tab("certs").locator("[data-archive-unfold]")).toBeVisible({ timeout: 500 })
    await page.waitForURL(/\/omnis\/certs/)
    await tab("certs").click()
    await expect(page.locator("[data-archive-choice]")).toHaveCount(3)
    await page.locator('[data-archive-choice="crm"]').click()
    await expect.poll(order, { timeout: 500 }).toEqual(["ip", "grants", "crm", "nas"])
    await page.waitForURL(/\/crm\//)
    await expect(tab("crm")).toHaveAttribute("aria-current", "page")

    // 사람마다 저장된다
    const saved = await (await page.request.get("/api/workspace-layout")).json()
    expect(saved.layout?.archiveTabs).toEqual(["ip", "grants", "crm", "nas"])
    await page.request.put("/api/workspace-layout", { data: { layout: {} } })
  })

  // 지키는 것(2026-12-02 운영 버그): 칸에서 지식 카드를 빼고 다른 탭으로 나갔다가 아카이브로 다시 들어오면
  // 마지막으로 본 하위 탭이 열리고, 칸 구성은 그대로다. 앱을 다시 열어도 같다(서버의 사람별 설정)
  test("아카이브에 다시 들어오면 마지막으로 본 탭 — 지식 카드로 돌아가지 않고 칸 구성도 그대로", async ({ page }) => {
    await resetArchiveTabs(page)
    await gotoTab(page, "아카이브")
    await page.waitForURL(/\/omnis$/)
    // 막대는 DOM 으로 찾는다 — 시트가 닫히는 동안(0.3초 남짓) 페이지가 aria-hidden 이라 역할로 찾으면 막대가 0개로 읽힌다.
    // 이 시험은 막대가 「즉시」 바뀌는지를 보므로, 그 사이에도 막대 자체를 읽어야 한다(2026-12-02 CI #327)
    const nav = page.locator('nav[aria-label="주 메뉴"]').filter({ visible: true })
    const order = () => nav.locator("[data-archive-tabs] [data-archive-tab]").evaluateAll((els) => els.map((e) => e.getAttribute("data-archive-tab")))
    const tab = (k: string) => nav.locator(`[data-archive-tab="${k}"]`)

    // 지식 카드 칸을 고객·견적으로 바꾼다
    await tab("cards").click()
    await page.locator('[data-archive-choice="crm"]').click()
    await page.waitForURL(/\/crm\//)
    await expect.poll(order).toEqual(["crm", "grants", "certs", "nas"])
    // 국가과제를 보고 나간다
    await tab("grants").click()
    await page.waitForURL(/\/omnis\/grants/)
    await gotoTab(page, "업무")

    // 다시 들어오면 국가과제 — 칸 구성은 그대로
    await gotoTab(page, "아카이브")
    await page.waitForURL(/\/omnis\/grants/)
    await expect.poll(order).toEqual(["crm", "grants", "certs", "nas"])

    // 앱을 다시 연다(기기 사본을 지우고 서버 값만으로)
    await page.evaluate(() => {
      localStorage.removeItem("omnis.archiveTabs")
      localStorage.removeItem("omnis.archiveLast")
    })
    await page.goto("/tasks")
    await gotoTab(page, "아카이브")
    await page.waitForURL(/\/omnis\/grants/)
    await expect.poll(order).toEqual(["crm", "grants", "certs", "nas"])

    // 주소로 지식 카드에 바로 들어가면 마지막 칸에 잠시 보일 뿐 — 저장된 구성은 그대로, 나갔다 들어오면 고정한 탭의 첫 칸
    await page.goto("/omnis")
    await expect.poll(order).toEqual(["crm", "grants", "certs", "cards"])
    await gotoTab(page, "업무")
    await gotoTab(page, "아카이브")
    await page.waitForURL(/\/crm\//)
    await expect.poll(order).toEqual(["crm", "grants", "certs", "nas"])
    const saved = await (await page.request.get("/api/workspace-layout")).json()
    expect(saved.layout?.archiveTabs).toEqual(["crm", "grants", "certs", "nas"])
    await resetArchiveTabs(page)
  })

  // 지키는 것: 폰에서도 하단 nav 오른쪽의 마이 원으로 계정 화면에 간다(PC 와 같은 「캡슐 + 내 원」)
  test("마이 동그라미로 계정 화면에 간다", async ({ page }) => {
    const nav = page.getByRole("navigation", { name: "주 메뉴" }).filter({ visible: true })
    const me = nav.getByRole("link", { name: /^마이/ })
    const box = await me.boundingBox()
    expect(Math.abs(box!.width - box!.height), "마이는 동그란 원이다").toBeLessThan(2)
    await openMy(page)
    await expect(page.getByRole("button", { name: "온보딩 튜토리얼 다시 보기" })).toBeVisible()
    await expectNoHorizontalScroll(page)
  })

  // 지키는 것: 제목줄 진척도 · 범위 단추 · 툴바 버튼은 보이는 모양이 작고(알약으로 부풀지 않고) 누르는 자리는 44px 이며,
  // 업무 툴바는 한 줄에 들어간다
  test("업무 현황 칩·툴바가 부풀지 않고 툴바는 한 줄", async ({ page }) => {
    // 로그인하면 채팅 화면으로 들어온다 — 업무 탭으로 옮겨 간다
    await gotoTab(page, "업무")
    const controls = [
      page.locator("[data-header-progress]"),
      page.locator("[data-tasks-scope]"),
      page.getByRole("button", { name: /필터/ }),
      page.getByRole("button", { name: "보드", exact: true }),
    ]
    for (const control of controls) {
      const size = await control.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const hit = getComputedStyle(el, "::after")
        return {
          height: r.height,
          // .touch-hit 의 보이지 않는 누름 막. 막이 없으면 보이는 크기가 곧 누르는 크기다
          hitHeight: hit.content !== "none" ? parseFloat(hit.height) : r.height,
        }
      })
      expect(size.height, "보이는 높이가 44px 알약으로 부풀면 안 된다").toBeLessThan(40)
      expect(size.hitHeight, "누르는 자리는 44px 이상").toBeGreaterThanOrEqual(44)
    }
    // 툴바 한 줄: 건수와 「보드」 버튼이 같은 줄에 있다
    const count = await page.locator("[data-task-count]").boundingBox()
    const board = await page.getByRole("button", { name: "보드", exact: true }).boundingBox()
    expect(Math.abs(count!.y + count!.height / 2 - (board!.y + board!.height / 2))).toBeLessThan(12)
    await expectNoHorizontalScroll(page)
  })
})
