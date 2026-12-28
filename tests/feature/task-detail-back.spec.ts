/**
 * 업무 상세의 ← — 앱 안에서 들어왔으면 들어온 곳으로(채팅 글이면 그 글 자리), 바로 열었으면 그 업무의 방으로.
 * 폰은 하단 막대 왼쪽 ← 원(아카이브와 같은 자리), PC 는 제목 앞의 ←. 홈 화면 앱은 밀어서 뒤로 가기가 없다.
 */
import { expect, test, type Page } from "@playwright/test"
import { quickLogin } from "./_setup"

const NAV = 'nav[aria-label="주 메뉴"]'

async function firstTask(page: Page) {
  const data = (await (await page.request.get("/api/tasks")).json()) as { id: string; slug: string }[] | { tasks: { id: string; slug: string }[] }
  return (Array.isArray(data) ? data : data.tasks)[0]
}
const firstTaskId = async (page: Page) => (await firstTask(page)).id

test.describe("폰", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test("업무 화면에서 들어오면 ← 원이 그 화면으로 돌려보낸다", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("omnis:tasks-view", "board"))
    await quickLogin(page, "팀장")
    const me = ((await (await page.request.get("/api/users")).json()) as { id: string; name: string }[]).find((u) => u.name === "팀장")!.id
    const name = `← 시험 ${Date.now()}`
    const made = await page.request.post("/api/tasks", { data: { name, ownerIds: [me] } })
    expect(made.ok()).toBe(true)
    const taskId = ((await made.json()) as { id: string }).id
    const href = `/tasks/${taskId}`
    await page.goto("/tasks")
    // 새 업무는 할 일 맨 앞 — 폰 보드가 처음 보이는 칸
    const link = page.getByRole("link", { name, exact: true })
    await expect(link.first()).toBeVisible({ timeout: 30_000 })
    const from = new URL(page.url())
    await link.first().tap()
    await page.waitForURL(`**${href}`)
    const back = page.locator(`${NAV} [data-task-back]`)
    await expect(back).toBeVisible()
    await expect(back).toHaveAttribute("href", from.pathname + from.search)
    // 마이 원은 ← 에 자리를 내준다(아카이브와 같다). 누르는 자리는 44px 이상
    const box = await back.boundingBox()
    expect(box!.width).toBeGreaterThanOrEqual(44)
    await back.tap()
    await page.waitForURL((u) => u.pathname === from.pathname)
    await expect(page.locator(`${NAV} [data-task-back]`)).toHaveCount(0)
    // 같은 DB 를 쓰는 다른 시험의 보드가 바뀌지 않게
    await page.request.delete(`/api/tasks/${taskId}`).catch(() => {})
  })

  test("주소로 바로 열면 ← 원이 그 업무의 방으로 간다 — 새로고침해도 같다", async ({ page }) => {
    await quickLogin(page, "팀장")
    const id = await firstTaskId(page)
    await page.goto(`/tasks/${id}`)
    const back = page.locator(`${NAV} [data-task-back]`)
    await expect(back).toHaveAttribute("href", `/chat/task/${id}`)
    await page.reload()
    await expect(back).toHaveAttribute("href", `/chat/task/${id}`)
    await back.tap()
    await page.waitForURL(`**/chat/task/${id}`)
  })
})

test.describe("PC", () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test("채팅 글의 업무 표시로 들어오면 ← 가 그 글 자리로 돌아간다", async ({ page }) => {
    await quickLogin(page, "팀장")
    const { id, slug } = await firstTask(page)
    // 전사방 대화에서 #슬러그 로 업무를 이은 글 — taskId 를 주면 업무방 글(threadOnly)이라 전사방에 없다(2026-12-28)
    const res = await page.request.post("/api/chat/messages", {
      data: { roomId: "default-room", content: `#${slug} ← 시험 ${Date.now()}` },
    })
    expect(res.status()).toBe(201)
    const msg = ((await res.json()) as { id: string }).id
    await page.goto("/chat/default-room")
    const chip = page.locator(`[data-message-id="${msg}"] a[href="/tasks/${id}"]`)
    await chip.first().click()
    await page.waitForURL(`**/tasks/${id}`)
    const back = page.locator("[data-task-back-header]")
    await expect(back).toBeVisible()
    await expect(back).toHaveAttribute("href", `/chat/default-room#m-${msg}`)
    await back.click()
    await page.waitForURL(`**/chat/default-room#m-${msg}`)
    await expect(page.locator(`[data-message-id="${msg}"]`).first()).toBeVisible()
    await page.request.delete(`/api/chat/messages/${msg}`).catch(() => {})
  })

  test("바로 열면 제목 앞 ← 가 그 업무의 방으로 — 아래 막대는 PC 에 없다", async ({ page }) => {
    await quickLogin(page, "팀장")
    const id = await firstTaskId(page)
    await page.goto(`/tasks/${id}`)
    const back = page.locator("[data-task-back-header]")
    await expect(back).toBeVisible()
    await expect(page.locator("[data-task-back]:visible")).toHaveCount(0)
    await back.click()
    await page.waitForURL(`**/chat/task/${id}`)
  })
})
