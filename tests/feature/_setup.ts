import { type Page, expect } from "@playwright/test"

export const DEMO_PASSWORD = process.env.E2E_PASSWORD ?? "demo1234"

export const ADMINS = ["팀장", "부팀장"] as const
export const MEMBERS = ["사원1", "사원2", "사원3"] as const
export const ALL_USERS = [...ADMINS, ...MEMBERS] as const
export type DemoUser = (typeof ALL_USERS)[number]

export async function login(
  page: Page,
  name: DemoUser,
  password = DEMO_PASSWORD
) {
  await hideSurveyBanner(page)
  await page.goto("/login")
  await page.getByRole("textbox", { name: "이름" }).fill(name)
  await page.getByRole("button", { name: "비밀번호로 로그인" }).click()
  await page.getByRole("textbox", { name: "비밀번호" }).fill(password)
  await page.getByRole("button", { name: "로그인", exact: true }).click()
  await page.waitForURL("**/chat", { timeout: 15_000 })
}

/**
 * AI 활용 설문 안내 띠(components/layout/survey-banner.tsx)는 시험에서 닫아 둔다 — CI 는 설문을 전원에게 열고 돌아
 * 띠가 모든 화면 맨 위에 떠서, 화면 높이 · 자리를 재는 다른 시험이 흔들린다. 띠를 보는 시험만 이 쿠키를 지운다.
 */
export async function hideSurveyBanner(page: Page) {
  await page.context().addCookies([{ name: "omnis_survey_banner_dismissed", value: "1", url: process.env.BASE_URL ?? "http://localhost:3000" }])
}

export async function quickLogin(page: Page, name: DemoUser) {
  await hideSurveyBanner(page)
  await page.goto("/login")
  await page.getByRole("button", { name, exact: true }).click()
  await page.waitForURL("**/chat", { timeout: 15_000 })
}

export async function expectLoggedIn(page: Page, name: DemoUser) {
  await expect(page.getByText(name).first()).toBeVisible({ timeout: 5_000 })
}

export async function openChatDock(page: Page) {
  const input = page.getByPlaceholder(
    "메시지 입력...  / 명령 · @ 사람 · # 업무"
  )
  if (!(await input.isVisible())) {
    // md 미만에는 패널이 없다(2026-11-04) — 같은 입력창이 있는 전사방으로 간다
    if ((page.viewportSize()?.width ?? 1440) < 768) {
      await page.goto("/chat/default-room")
      await expect(input).toBeVisible({ timeout: 30_000 })
      return
    }
    // 제목줄의 「채팅 열기」 는 지웠다(2026-10-29) — 오른쪽 아래 둥근 단추가 패널을 연다.
    // 그 단추는 채팅 화면(로그인하면 들어오는 곳)에서는 숨으므로 업무 화면으로 옮겨 간다
    if (new URL(page.url()).pathname.startsWith("/chat")) await page.goto("/tasks")
    await page.getByRole("button", { name: /^대화 패널 열기/ }).click()
    // 패널은 폰 채팅 탭과 같은 방 목록으로 열린다(2026-11-11) — 같은 입력창이 있는 전사방으로 들어간다
    await page.locator('aside[aria-label="대화 패널"] a[href$="/chat/default-room"]').first().click()
  }
  await expect(input).toBeVisible()
}

/**
 * 사람끼리 방(1:1 · 단톡방)의 id — 방은 첫 글과 함께 생긴다(lib/chat-people.ts startPeopleRoom).
 * 있는 1:1 이면 그 방, 없으면 첫 글(firstMessage)과 함께 만든다. 단톡방은 늘 새로 만든다
 */
export async function peopleRoomId(page: Page, userIds: string[], opts: { name?: string; firstMessage?: string } = {}): Promise<string> {
  const base = { userIds, ...(opts.name ? { name: opts.name } : {}) }
  const peek = await page.request.post("/api/chat/people-rooms", { data: base })
  expect(peek.ok()).toBe(true)
  const seen = (await peek.json()) as { roomId?: string; draft?: unknown }
  if (seen.roomId) return seen.roomId
  const made = await page.request.post("/api/chat/people-rooms", { data: { ...base, message: { content: opts.firstMessage ?? `방 시작 ${Date.now()}` } } })
  expect(made.status()).toBe(201)
  return ((await made.json()) as { roomId: string }).roomId
}
