/**
 * 업무 보드 — 카드를 다른 칸으로 옮기면 응답을 기다리는 동안에도 그 칸에 머문다. 실패할 때만 되돌리고 알린다.
 *
 * 재현(2026-12-15): 완료 열에 최근 카드가 30장 넘게 있으면, 옮긴 카드가 받은 자리(옛 순서) 그대로 31번째 뒤로 밀려
 * 그려지지 않았다. 끌던 카드는 원래 칸으로 날아가 사라졌다가 응답 뒤 새로고침에서야 완료 맨 위에 나타났다.
 * 운영은 완료 저장(임베딩 · 알림)이 몇 초 걸린다 — 시험은 응답을 늦춰 같은 틈을 만든다.
 */
import { expect, test, type Page } from "@playwright/test"
import { quickLogin } from "./_setup"

const PATCH_DELAY_MS = 2500

let me: string | null = null
/** 만든 업무 — 끝나면 보관한다. 다른 시험(tasks-overview 의 열 머리 붙기)이 같은 DB 의 보드를 길게 보지 않게 */
const made: string[] = []
async function makeTask(page: Page, name: string) {
  me ??= ((await (await page.request.get("/api/users")).json()) as { id: string; name: string }[]).find((u) => u.name === "팀장")!.id
  const res = await page.request.post("/api/tasks", { data: { name, ownerIds: [me] } })
  expect(res.ok(), await res.text()).toBe(true)
  const id = ((await res.json()) as { id: string }).id
  made.push(id)
  return id
}

async function setStatus(page: Page, id: string, status: string) {
  const res = await page.request.patch(`/api/tasks/${id}`, { data: { status } })
  expect(res.ok()).toBe(true)
}

/** 카드가 놓인 열 이름(보이지 않으면 null) */
function columnOf(page: Page, name: string) {
  return page.evaluate((name) => {
    const link = [...document.querySelectorAll<HTMLAnchorElement>("a[href^='/tasks/']")].find((a) => a.textContent === name)
    if (!link || link.getClientRects().length === 0) return null
    let el: HTMLElement | null = link
    while (el && !el.querySelector(":scope > [data-status-head]")) el = el.parentElement
    return el?.querySelector(":scope > [data-status-head] span:nth-child(2)")?.textContent ?? null
  }, name)
}

async function drag(page: Page, name: string, toColumn: string) {
  const card = page.locator("div.cursor-grab").filter({ has: page.getByRole("link", { name, exact: true }) })
  const target = page.locator("[data-status-head]:visible").filter({ hasText: toColumn }).first()
  await card.scrollIntoViewIfNeeded()
  const from = (await card.boundingBox())!
  const to = (await target.boundingBox())!
  // 링크가 아닌 카드 아래쪽(#슬러그 줄)을 잡는다
  await page.mouse.move(from.x + 12, from.y + from.height - 8)
  await page.mouse.down()
  for (let i = 1; i <= 12; i++)
    await page.mouse.move(from.x + 12 + ((to.x + to.width / 2 - from.x - 12) * i) / 12, from.y + from.height - 8 + ((to.y + to.height + 30 - from.y - from.height + 8) * i) / 12)
  await page.mouse.up()
}

test.describe("업무 보드 칸 옮기기", () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("omnis:tasks-view", "board"))
    await quickLogin(page, "팀장")
  })

  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" })
    for (const id of made.splice(0)) await page.request.delete(`/api/tasks/${id}`)
  })

  test("완료로 옮기면 응답 전에도 완료 칸에 머물고, 원래 칸으로 돌아오지 않는다", async ({ page }) => {
    // 카드 33장을 만들고 32장을 완료로 — 만드는 데만 수십 초
    test.setTimeout(240_000)
    const tag = `보드이동${Date.now()}`
    const name = `${tag} 옮길 카드`
    await makeTask(page, name)
    // 옮길 카드보다 최근에 바뀐 완료 카드 32장 — 완료 열 앞 30장을 채운다
    for (let i = 0; i < 32; i += 8)
      await Promise.all(Array.from({ length: 8 }, async (_, j) => setStatus(page, await makeTask(page, `${tag} 완료 ${i + j}`), "DONE")))

    await page.goto("/tasks?scope=company")
    await expect.poll(() => columnOf(page, name), { timeout: 30_000 }).toBe("할 일")

    await page.route("**/api/tasks/*", async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback()
      await new Promise((r) => setTimeout(r, PATCH_DELAY_MS))
      await route.fallback()
    })
    const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().includes("/api/tasks/"))
    await drag(page, name, "완료")

    // 놓은 뒤 응답 · 새로고침이 끝날 때까지 0.1초마다 — 한 번이라도 다른 칸에 있거나 안 보이면 실패
    const seen: (string | null)[] = []
    const until = Date.now() + PATCH_DELAY_MS + 2500
    while (Date.now() < until) {
      seen.push(await columnOf(page, name))
      await page.waitForTimeout(100)
    }
    expect((await saved).ok()).toBe(true)
    expect(seen.filter((c) => c !== "완료"), `놓은 뒤 칸: ${seen.join(",")}`).toEqual([])

    // 저장됐다 — 새로 열어도 완료
    await page.reload()
    await expect.poll(() => columnOf(page, name), { timeout: 30_000 }).toBe("완료")
  })

  test("저장이 실패하면 그때 원래 칸으로 되돌리고 알린다", async ({ page }) => {
    const name = `보드실패${Date.now()}`
    await makeTask(page, name)
    await page.goto("/tasks?scope=company")
    await expect.poll(() => columnOf(page, name), { timeout: 30_000 }).toBe("할 일")

    await page.route("**/api/tasks/*", async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback()
      await new Promise((r) => setTimeout(r, 800))
      await route.fulfill({ status: 500, json: { error: "시험 실패" } })
    })
    await drag(page, name, "리뷰")
    // 응답 전에는 옮긴 칸
    await expect.poll(() => columnOf(page, name)).toBe("리뷰")
    await expect(page.getByText("상태 변경 실패")).toBeVisible()
    await expect.poll(() => columnOf(page, name)).toBe("할 일")
  })
})
