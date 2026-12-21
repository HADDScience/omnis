/**
 * 로그인 코드(2026-11-12 → 2026-12-21 주 경로) — 이름 → 「회사 메일로 코드 받기」 → (메일은 MAIL_OUTBOX_DIR 로 떨군다) → 6자리 → 로그인.
 * 지키는 것:
 *  - 응답 문구는 계정 유무와 같다
 *  - 본인 비밀번호가 없는 사람만 비밀번호를 만들고(건너뛰기 없음), 만든 뒤 callbackUrl 로 돌아간다
 *  - 본인 비밀번호가 있는 사람은 코드로 들어와도 곧바로 callbackUrl 로 간다
 *  - 연결 안 된 소셜(「처음이시네요」) — 서명 쿠키의 소셜을 코드로 본인임을 보인 계정에만 잇는다. 고친 쿠키는 잇지 않는다
 * 규칙: lib/login-code.ts · lib/password-notice.ts · lib/social-link-pending.ts · 메일 계층: lib/mailer.ts
 * 실제 카카오 · 구글 왕복(signIn 콜백이 쿠키를 굽는 자리)은 여기서 돌지 않는다 — 쿠키를 시험이 직접 굽는다.
 */
import fs from "node:fs"
import path from "node:path"
import { expect, test, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { encodePending, LINK_COOKIE } from "../../lib/social-link-pending"
import { hideSurveyBanner } from "./_setup"

const OUTBOX = process.env.MAIL_OUTBOX_DIR
const SECRET = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || ""
const BASE = process.env.BASE_URL ?? "http://localhost:3000"
test.skip(!OUTBOX, "MAIL_OUTBOX_DIR 가 있어야 코드 메일을 읽는다")
test.describe.configure({ mode: "serial" })

const prisma = new PrismaClient()
const NAME = "사원2"
const MAIL = "e2e-code@haddscience.com"
let userId = ""
let originalHash = ""
let email: string | null = null

/** 코드는 계정당 15분에 3번까지다 — 시험마다 코드 기록만 비운다(비밀번호 기록은 남긴다) */
async function clearCodeLogs() {
  await prisma.activityLog.deleteMany({ where: { entityId: userId, entity: "auth.code" } })
}

async function clearLogs() {
  await prisma.activityLog.deleteMany({ where: { entityId: userId, entity: { in: ["auth.code", "auth.password", "auth.social"] } } })
}

test.beforeAll(async () => {
  const u = await prisma.user.findFirstOrThrow({ where: { name: NAME } })
  userId = u.id
  originalHash = u.passwordHash
  email = u.email
  await prisma.user.update({ where: { id: u.id }, data: { email: MAIL } })
  await clearLogs()
})
test.afterAll(async () => {
  await prisma.user.update({ where: { id: userId }, data: { passwordHash: originalHash, email } })
  await prisma.userIdentity.deleteMany({ where: { userId, providerAccountId: { startsWith: "e2e-link-" } } })
  await clearLogs()
  await prisma.$disconnect()
})

function latestCode(since: number): string | null {
  if (!fs.existsSync(OUTBOX!)) return null
  const files = fs.readdirSync(OUTBOX!).filter((f) => Number(f.split("-")[0]) >= since).sort()
  for (const f of files.reverse()) {
    const m = JSON.parse(fs.readFileSync(path.join(OUTBOX!, f), "utf8")) as { to: string; text: string }
    if (m.to === MAIL) return m.text.match(/\b(\d{6})\b/)?.[1] ?? null
  }
  return null
}

/** 이름 칸 → 코드 받기 → 메일의 코드 → 넣기. 제출은 부른 쪽이 */
async function fillCode(page: Page, identifier: string) {
  const since = Date.now() - 1000
  await page.getByRole("textbox", { name: "이름" }).fill(identifier)
  await page.getByRole("button", { name: "회사 메일로 코드 받기" }).click()
  await expect(page.getByRole("status").filter({ hasText: "등록된 계정이면 웍스 메일로 코드를 보냈습니다" })).toBeVisible()
  await expect.poll(() => latestCode(since), { timeout: 15_000 }).not.toBeNull()
  await page.getByRole("textbox", { name: "로그인 코드", exact: true }).fill(latestCode(since)!)
}

test("본인 비밀번호가 없으면 — 코드로 들어와 비밀번호를 만들고 callbackUrl 로 돌아간다", async ({ page }) => {
  await hideSurveyBanner(page)
  // 보호된 화면에서 로그아웃 상태로 왔다 — 로그인 뒤 이 화면으로 돌아와야 한다
  await page.goto("/login?callbackUrl=%2Fsettings%2Fprofile")

  // 없는 계정도 같은 문구
  await page.getByRole("textbox", { name: "이름" }).fill("없는사람-e2e")
  await page.getByRole("button", { name: "회사 메일로 코드 받기" }).click()
  // 화면에는 status 가 여럿이다(데모 배너 · 받는 동안의 Spinner) — 코드 안내 문구가 든 status 하나만 본다
  await expect(page.getByRole("status").filter({ hasText: "등록된 계정이면 웍스 메일로 코드를 보냈습니다" })).toBeVisible()

  await fillCode(page, "E2E-CODE@haddscience.com")
  await page.getByRole("button", { name: "코드로 로그인" }).click()
  await page.waitForURL("**/account/password**", { timeout: 30_000 })
  await expect(page.getByRole("heading", { name: "비밀번호 만들기" })).toBeVisible()
  await expect(page.getByRole("link", { name: "나중에" })).toHaveCount(0)
  await expect(page.locator("#current-password")).toHaveCount(0)

  // 건너뛰기 없음 — 앱 화면으로 가도 다시 비밀번호 화면, 돌아갈 곳은 실린 채
  await page.goto("/chat")
  await page.waitForURL(/\/account\/password\?callbackUrl=%2Fchat/, { timeout: 30_000 })
  await page.goto("/account/password?callbackUrl=%2Fsettings%2Fprofile")

  await page.locator("#new-password").fill("e2e-new-password-1234")
  await page.locator("#confirm-password").fill("e2e-new-password-1234")
  await page.getByRole("button", { name: "비밀번호 바꾸기" }).click()
  await page.waitForURL("**/settings/profile", { timeout: 30_000 })
})

test("본인 비밀번호가 있으면 — 코드로 들어와도 비밀번호 화면 없이 callbackUrl 로", async ({ page }) => {
  // 앞 시험에서 만든 비밀번호가 「changed」 로 남아 있다
  expect(await prisma.activityLog.count({ where: { entityId: userId, entity: "auth.password", action: "changed" } })).toBeGreaterThan(0)
  await hideSurveyBanner(page)
  await page.goto("/login?callbackUrl=%2Fsettings%2Fprofile")
  await fillCode(page, NAME)
  await page.getByRole("button", { name: "코드로 로그인" }).click()
  await page.waitForURL("**/settings/profile", { timeout: 30_000 })
  await expect(page.getByRole("heading", { name: "비밀번호 만들기" })).toHaveCount(0)
})

test("연결 안 된 소셜 — 「처음이시네요」 → 이름 → 회사 메일 코드 → 그 계정에 잇고 로그인", async ({ page, context }) => {
  test.skip(!SECRET, "서명 키(AUTH_SECRET · NEXTAUTH_SECRET)가 있어야 연결 쿠키를 굽는다")
  await clearCodeLogs()
  const providerAccountId = `e2e-link-${Date.now()}`
  // 고친 쿠키는 받지 않는다 — 서명이 틀리면 로그인은 되지만 잇지 않는다
  const forged = encodePending({ provider: "kakao", providerAccountId, email: null, at: Date.now() }, "wrong-secret")
  await context.addCookies([{ name: LINK_COOKIE, value: forged, url: BASE, httpOnly: true }])
  await hideSurveyBanner(page)
  await page.goto("/login?link=kakao")
  await expect(page.getByRole("heading", { name: "처음이시네요" })).toBeVisible()
  // 연결하는 동안에는 소셜 버튼 · 비밀번호 칸을 내지 않는다
  await expect(page.getByRole("button", { name: "비밀번호로 로그인" })).toHaveCount(0)
  await fillCode(page, NAME)
  await page.getByRole("button", { name: "연결하고 로그인" }).click()
  await page.waitForURL("**/chat", { timeout: 30_000 })
  expect(await prisma.userIdentity.count({ where: { providerAccountId } })).toBe(0)

  // 바른 쿠키 — 코드를 받은 계정에 잇는다(소셜 이메일 · 이름은 보지 않는다)
  await context.clearCookies()
  const good = encodePending({ provider: "kakao", providerAccountId, email: "someone-else@example.com", at: Date.now() }, SECRET)
  await context.addCookies([{ name: LINK_COOKIE, value: good, url: BASE, httpOnly: true }])
  await hideSurveyBanner(page)
  await prisma.userIdentity.deleteMany({ where: { userId, provider: "kakao", providerAccountId: { startsWith: "e2e-link-" } } })
  await clearCodeLogs()
  await page.goto("/login?link=kakao&callbackUrl=%2Fsettings%2Fprofile")
  await fillCode(page, NAME)
  await page.getByRole("button", { name: "연결하고 로그인" }).click()
  await page.waitForURL("**/settings/profile", { timeout: 30_000 })
  const linked = await prisma.userIdentity.findFirst({ where: { providerAccountId } })
  expect(linked?.userId).toBe(userId)
  expect(linked?.provider).toBe("kakao")
  // 쿠키는 쓰고 나면 지운다
  expect((await context.cookies()).some((c) => c.name === LINK_COOKIE)).toBe(false)
})
