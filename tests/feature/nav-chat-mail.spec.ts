/**
 * nav 「채팅」 칸이 채팅 · 메일을 따라간다 — 이름 · 아이콘 · 주소, 마지막 선택 기억, 메뉴(폰: 길게 누르기 · 목록 맨 위에서 다시 누르기,
 * PC: ▾ · 우클릭), 안 보이는 쪽의 안 읽은 점, 화면 안 전환 단추와 같은 상태. 메일은 목 서버(MAIL_TRANSPORT=mock).
 */
import path from "node:path"
import { expect, test, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login } from "./_setup"

const prisma = new PrismaClient()
const shots = process.env.SHOT_DIR
const LOCAL_DB = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")

async function shot(page: Page, name: string) {
  if (!shots) return
  await page.waitForTimeout(400)
  await page.screenshot({ path: path.join(shots, `${name}.png`) })
}

const VIEWPORTS = [
  ["phone", { width: 390, height: 844 }],
  ["pc", { width: 1440, height: 900 }],
] as const

/** 지금 보이는 nav 의 채팅 · 메일 칸 */
const sideTab = (page: Page, kind: string) =>
  (kind === "phone" ? page.locator("nav[data-phone-bottom-nav]") : page.locator("nav[aria-label='주 메뉴']:not([data-phone-bottom-nav])")).locator("[data-nav-side]")

async function longPress(page: Page, el: ReturnType<typeof sideTab>) {
  // 화면에 그려지기 전이면 boundingBox 가 null — 보일 때까지 기다린다
  await expect(el).toBeVisible({ timeout: 30_000 })
  const box = (await el.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.waitForTimeout(650)
  await page.mouse.up()
}

for (const [kind, viewport] of VIEWPORTS) {
  test(`nav 채팅 · 메일 칸 — ${kind}`, async ({ page }) => {
    test.setTimeout(150_000)
    await page.setViewportSize(viewport)
    await login(page, "팀장")
    await page.goto("/chat")
    const tab = sideTab(page, kind)
    const menu = page.locator("[data-chat-mail-menu]")
    await expect(tab).toHaveAttribute("data-nav-side", "chat")
    await expect(tab).toContainText("채팅")

    // 메뉴 열기 — 폰은 길게 누르기, PC 는 ▾. 메일을 연결하지 않았어도 고를 수 있고, 고르면 연결 화면
    if (kind === "phone") await longPress(page, tab)
    else await page.locator("[data-nav-side-menu]").click()
    await expect(menu).toBeVisible()
    await expect(menu.locator("[aria-checked='true']")).toHaveAttribute("data-chat-mail-pick", "chat")
    // 길게 누른 뒤 손을 떼도 이동하지 않는다
    await expect(page).toHaveURL(/\/chat$/, { timeout: 30_000 })
    await shot(page, `${kind}-8-nav-menu`)
    await menu.locator("[data-chat-mail-pick='mail']").click()
    await expect(page).toHaveURL(/\/mail$/, { timeout: 30_000 })
    await expect(tab).toHaveAttribute("data-nav-side", "mail")
    await expect(tab).toContainText("메일")
    await expect(page.locator("[data-mail-connect] [data-mail-start]")).toBeVisible({ timeout: 20_000 })
    // 화면 안 전환 단추도 메일
    if (kind === "pc") await expect(page.locator("nav[data-chat-mail-switch] a[aria-current='page']")).toHaveText("메일")
    else await expect(page.locator("[data-chat-mail-switch] h1")).toHaveText("메일")
    await shot(page, `${kind}-9-nav-mail`)

    // 다른 탭에서도 칸은 메일 — 누르면 /mail
    await page.goto("/tasks")
    await expect(tab).toHaveAttribute("data-nav-side", "mail")
    await tab.click()
    await expect(page).toHaveURL(/\/mail$/, { timeout: 30_000 })

    if (kind === "phone") {
      // 목록 맨 위에서 다시 누르면 메뉴(Esc 로 닫힌다)
      await tab.click()
      await expect(menu).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(menu).toHaveCount(0)
    } else {
      // 우클릭도 메뉴
      await tab.click({ button: "right" })
      await expect(menu).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(menu).toHaveCount(0)
    }

    // 화면 안 전환 단추로 채팅 — nav 도 채팅
    await page.locator("[data-chat-mail-switch]").getByRole("link", { name: "채팅" }).first().click()
    await expect(page).toHaveURL(/\/chat$/, { timeout: 30_000 })
    await expect(tab).toHaveAttribute("data-nav-side", "chat")

    // 기억 — 새로 열어도 마지막 쪽(채팅)
    await page.goto("/tasks")
    await expect(tab).toHaveAttribute("data-nav-side", "chat")
    await expect(tab).toContainText("채팅")
  })
}

for (const [kind, viewport] of VIEWPORTS) {
  test(`메일 탭 대상(mail.users)이 아닌 사람 — 화면 · nav · API 어디에도 메일이 없다 — ${kind}`, async ({ page }) => {
    test.setTimeout(90_000)
    await page.setViewportSize(viewport)
    await login(page, "사원2")
    await page.goto("/chat")
    await expect(page.locator("nav[aria-label='주 메뉴']:visible")).toHaveCount(1, { timeout: 30_000 })
    // nav 칸은 늘 「채팅」 — 채팅 · 메일 칸 · ▾ · 메뉴가 없다
    await expect(page.locator("[data-nav-side]")).toHaveCount(0)
    await expect(page.locator("[data-nav-side-menu]")).toHaveCount(0)
    const tab = (kind === "phone" ? page.locator("nav[data-phone-bottom-nav]") : page.locator("nav[aria-label='주 메뉴']:not([data-phone-bottom-nav])")).getByRole("link", { name: "채팅" })
    await tab.click({ button: "right" }).catch(() => {})
    await expect(page.locator("[data-chat-mail-menu]")).toHaveCount(0)
    // 목록 위 「채팅 / 메일」 전환이 없다
    await expect(page.locator("[data-chat-mail-switch]")).toHaveCount(0)
    await expect(page.getByRole("link", { name: "메일", exact: true })).toHaveCount(0)
    // 주소로 가도 없는 화면(로딩 화면이 먼저 흘러 나가 상태 코드는 200 일 수 있다 — 그려진 것으로 본다), API 는 404
    await page.goto("/mail")
    await expect(page.getByText("404", { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect(page.locator("[data-mail-app]")).toHaveCount(0)
    // PiP 시험 페이지도 대상자만
    await page.goto("/mail/pip-test")
    await expect(page.getByText("404", { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect(page.locator("[data-pip-test]")).toHaveCount(0)
    expect((await page.request.get("/api/mail")).status()).toBe(404)
    expect((await page.request.get("/api/mail/unread")).status()).toBe(404)
  })
}

test("안 읽은 점 — 안 보이는 쪽(채팅을 보면 메일, 메일을 보면 채팅)에만", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 고친다")
  test.setTimeout(150_000)
  const ADDR = "nav-dot-mail@haddscience.example"
  await login(page, "팀장")
  try {
    expect((await page.request.post("/api/mail/connect", { data: { address: ADDR, password: "mock-ok" } })).ok()).toBe(true)
    // 처음 한 번 가져온다(받은편지함 날짜가 생긴다)
    await page.goto("/mail")
    await expect(page.locator("[data-mail-thread-row]").first()).toBeVisible({ timeout: 30_000 })

    const acc = await prisma.mailAccount.findFirstOrThrow({ where: { address: ADDR } })
    const inboxIds = (await prisma.mailMessage.findMany({ where: { userId: acc.userId, folder: "INBOX" }, select: { id: true } })).map((r) => r.id)
    const threadIds = await page.locator("[data-mail-thread-row]").evaluateAll((els) => els.map((e) => e.getAttribute("data-mail-thread-row")!))
    for (const [kind, viewport] of VIEWPORTS) {
      await page.setViewportSize(viewport)
      const tab = sideTab(page, kind)
      // 받은 메일을 안 읽음으로 — 채팅 화면의 칸에 메일 점(웍스와 맞춘 안 읽은 수가 0 이 아니면)
      expect((await page.request.post("/api/mail/seen", { data: { messageIds: inboxIds, seen: false } })).ok()).toBe(true)
      await page.goto("/chat")
      await expect(tab.locator("[data-nav-unread-dot]")).toBeVisible({ timeout: 20_000 })
      await shot(page, `${kind}-10-nav-dot`)
      // 메일을 보면 메일 점은 꺼진다. 채팅에 안 읽은 방이 있으면 이번엔 채팅 쪽 점
      await page.route("**/api/chat/rooms", (r) => r.fulfill({ json: { omnis: [], company: [{ unread: 2, muted: false }], tasks: [], groups: [], folders: [], query: null } }))
      await page.goto("/mail")
      await expect(page.locator("[data-mail-thread-row]").first()).toBeVisible({ timeout: 30_000 })
      await expect(tab).toHaveAttribute("data-nav-side", "mail")
      await expect(tab.locator("[data-nav-unread-dot]")).toBeVisible({ timeout: 20_000 })
      await page.unroute("**/api/chat/rooms")
      // 스레드를 모두 읽고 다시 채팅으로 — 안 읽은 메일이 없으니 점이 없다
      for (const id of threadIds) expect((await page.request.post("/api/mail/seen", { data: { threadId: id, seen: true } })).ok()).toBe(true)
      await page.goto("/chat")
      await expect(tab).toHaveAttribute("data-nav-side", "chat")
      await page.waitForTimeout(1500)
      await expect(tab.locator("[data-nav-unread-dot]")).toHaveCount(0)
    }
  } finally {
    await page.request.delete("/api/mail/connect")
    const acc = await prisma.mailAccount.findFirst({ where: { address: ADDR } })
    if (acc) await prisma.mailMessage.deleteMany({ where: { userId: acc.userId } }).catch(() => {})
    await prisma.mailAccount.deleteMany({ where: { address: ADDR } }).catch(() => {})
    await prisma.user.updateMany({ where: { email: ADDR }, data: { email: null } }).catch(() => {})
  }
})
