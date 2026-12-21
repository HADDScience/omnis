/**
 * 세션이 빈 채 화면을 쓰다 API 가 401 — 「로그인이 만료됐습니다」 뒤 로그인 화면으로 한 번, 로그인하면 보던 화면으로.
 * 2026-12-14 운영: 보드에서 카드를 옮기자 401 인데 「상태 변경 실패」 만 떴다(mydocs/troubleshootings/session-expired-401.md).
 * 규칙: lib/session-expiry.ts(시험 lib/session-expiry.test.ts)
 *
 *   pnpm run test:e2e:local tests/feature/session-expired.spec.ts
 */
import { expect, test } from "@playwright/test"
import { DEMO_PASSWORD, quickLogin } from "./_setup"

test("쿠키는 있는데 세션이 비면 — 동시 401 여럿에도 알림 뒤 로그인 화면으로 한 번, 로그인하면 업무 화면으로 @auth", async ({ page, context }) => {
  await page.setViewportSize({ width: 1280, height: 860 })
  await quickLogin(page, "사원1")
  await page.goto("/tasks")
  await expect(page.locator('nav[aria-label="주 메뉴"]').first()).toBeVisible({ timeout: 30_000 })

  // 쿠키는 남기되 값을 못 푸는 것으로 — 운영에서 본 「쿠키는 있는데 세션이 빈」 상태
  const cookies = await context.cookies()
  const session = cookies.filter((c) => /authjs\.session-token/.test(c.name))
  expect(session.length).toBeGreaterThan(0)
  await context.addCookies(session.map((c) => ({ ...c, value: "broken" })))

  const loginVisits: string[] = []
  page.on("request", (r) => {
    // 문서 요청으로 센다 — framenavigated 는 같은 문서 안의 주소 갱신에도 한 번 더 오고,
    // 보드 카드 링크의 미리 받기(fetch)도 미들웨어가 /login 으로 돌려 세면 안 된다(CI 는 카드가 있고 프로덕션 빌드라 미리 받는다)
    if (r.resourceType() === "document" && new URL(r.url()).pathname === "/login") loginVisits.push(r.url())
  })

  // 화면이 부른 API 셋이 한꺼번에 401 — 화면 스스로의 알림 · 레이아웃 요청도 같이 401 이라 먼저 옮겨 갈 수 있어 기다리지 않고 쏜다
  await page
    .evaluate(() => {
      void fetch("/api/tasks/none", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "DONE" }) })
      void fetch("/api/notifications")
      void fetch("/api/workspace-layout")
    })
    .catch(() => {})

  await expect(page.getByText("로그인이 만료됐습니다")).toBeVisible()
  await page.waitForURL(/\/login\?callbackUrl=%2Ftasks$/, { timeout: 15_000 })
  await page.waitForTimeout(1_500)
  expect(loginVisits).toHaveLength(1)

  await page.getByRole("textbox", { name: "이름" }).fill("사원1")
  await page.getByRole("button", { name: "비밀번호로 로그인" }).click()
  await page.getByRole("textbox", { name: "비밀번호" }).fill(DEMO_PASSWORD)
  await page.getByRole("button", { name: "로그인", exact: true }).click()
  await page.waitForURL((u) => u.pathname === "/tasks", { timeout: 20_000 })
})

test("세션이 살아 있는 401 은 옮기지 않는다 — 로그인한 채 닫힌 API 를 불러도 그 화면 그대로 @auth", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 })
  await quickLogin(page, "사원1")
  await page.goto("/tasks")
  await expect(page.locator('nav[aria-label="주 메뉴"]').first()).toBeVisible({ timeout: 30_000 })
  // 세션은 살아 있는데 API 만 401 — 인턴이 닫힌 API 를 부른 경우와 같은 모양을 응답 가로채기로 만든다
  await page.route("**/api/notifications", (r) => r.fulfill({ status: 401, contentType: "application/json", body: '{"error":"인증 필요"}' }))
  const probe = page.waitForResponse((r) => r.url().includes("/api/auth/session"))
  expect(await page.evaluate(async () => (await fetch("/api/notifications")).status)).toBe(401)
  await probe
  await page.waitForTimeout(2_000)
  expect(new URL(page.url()).pathname).toBe("/tasks")
  await expect(page.getByText("로그인이 만료됐습니다")).toHaveCount(0)
})
