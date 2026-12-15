/**
 * 옴니스 대화의 메일 도구(2026-12-15) — 목 메일 서버(MAIL_TRANSPORT=mock) · 시험 모델(OMNIS_AGENT_FAKE)로 실제 경로를 지난다.
 * 지키는 것:
 * - 연결 안 됨 → 대화에 「연결하기」 카드(글래스, 안내 문구 없음) → 메일 탭 연결 단계 → 연결이 끝나면 그 대화로 돌아와 이어 간다
 * - draft_mail → 초안 카드(받는 사람 · 참조 · 제목 · 본문 · 첨부). 자동 승인 모드여도 혼자 나가지 않고, 사람이 「보내기」 를 눌러야 나간다
 * - 메일 탭 대상이 아닌 직원은 연결 카드도 초안도 없다
 * 실제 웍스에는 접속 · 발송하지 않는다.
 */
import { expect, test, type Locator, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { quickLogin } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
const TAG = `${Date.now().toString(36)}`
const ADDRESS = `mailtools-${TAG}@haddscience.example`
const SUBJECT = `시험 메일 ${TAG}`

const box = (page: Page) => page.locator("[data-composer-pill] textarea").first()
const reactReady = (el: Locator) =>
  expect.poll(() => el.evaluate((n) => Object.keys(n).some((k) => k.startsWith("__reactProps"))), { timeout: 30_000 }).toBe(true)

async function say(page: Page, text: string) {
  await box(page).waitFor({ timeout: 30_000 })
  await reactReady(box(page))
  await box(page).fill(text)
  await box(page).press("Enter")
}

test.describe.configure({ mode: "serial" })
test.use({ viewport: { width: 1280, height: 860 } })

const prisma = new PrismaClient()
let userId = ""
let email: string | null = null
let mode = "ASK"

test.beforeAll(async () => {
  if (!LOCAL_DB) return
  const u = await prisma.user.findUniqueOrThrow({ where: { name: "부팀장" }, select: { id: true, email: true, agentPermissionMode: true } })
  userId = u.id
  email = u.email
  mode = u.agentPermissionMode
  await prisma.mailMessage.deleteMany({ where: { userId } })
  await prisma.mailAccount.deleteMany({ where: { userId } })
})

test.afterAll(async () => {
  if (LOCAL_DB && userId) {
    await prisma.mailMessage.deleteMany({ where: { userId } })
    await prisma.mailAccount.deleteMany({ where: { userId } })
    await prisma.user.update({ where: { id: userId }, data: { email, agentPermissionMode: mode as never } })
  }
  await prisma.$disconnect()
})

test("연결 안 됨 → 연결하기 카드 → 메일 탭에서 연결 → 대화로 돌아와 이어 간다", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 쓰고 읽는다")
  test.setTimeout(900_000)
  await page.addInitScript(() => {
    localStorage.setItem("omnis:nudge-off:install", "1")
    localStorage.setItem("omnis:nudge-off:push", "1")
    window.open = () => ({ close() {}, opener: null }) as unknown as Window
    Object.defineProperty(window, "documentPictureInPicture", { value: undefined, configurable: true })
  })
  await quickLogin(page, "부팀장")
  // dev 서버는 메일 API 를 처음 열 때 컴파일한다
  expect((await page.request.get("/api/mail", { timeout: 90_000 })).status()).toBe(200)
  // 연결 · 메일 화면도 미리 컴파일해 둔다(dev 서버는 처음 열 때 몇 분이 걸리기도 한다)
  await page.request.get("/api/mail/connect", { timeout: 240_000 }).catch(() => {})
  await page.request.get("/mail", { timeout: 240_000 }).catch(() => {})
  await page.goto("/chat/new")
  await say(page, `견적 메일 찾아 줘 [[search_mail {"query":"견적"}]]`)

  const card = page.locator("[data-mail-connect-card]")
  await expect(card).toBeVisible({ timeout: 240_000 })
  // 안내 문구 없이 이름과 단추만
  await expect(card).toHaveText(/^\s*웍스 메일\s*연결하기\s*$/)
  await expect(card).toHaveClass(/glass/)
  await page.waitForURL(/\/chat\/[^/?]+/)
  const roomPath = new URL(page.url()).pathname

  const go = card.locator("[data-mail-connect-go]")
  await reactReady(go)
  await go.click()
  await page.waitForURL(/\/mail\?back=/, { timeout: 120_000 })
  expect(decodeURIComponent(new URL(page.url()).searchParams.get("back") ?? "")).toMatch(new RegExp(`^${roomPath}\\?mailResume=`))

  const connect = page.locator("[data-mail-connect]")
  await connect.locator("[data-mail-start]").click({ timeout: 60_000 })
  const guide = connect.locator("[data-mail-guide]")
  await expect(guide.locator("[data-mail-paste-form]")).toBeVisible({ timeout: 30_000 })
  const saved = guide.locator("[data-mail-address-saved]")
  if (await saved.isVisible()) await saved.getByRole("button", { name: "바꾸기" }).click()
  await guide.getByLabel("메일 주소").fill(ADDRESS)
  await guide.getByLabel("외부 앱 비밀번호", { exact: true }).fill("mock-ok")
  await guide.getByRole("button", { name: "연결", exact: true }).click()

  // 연결이 끝나면 그 대화로 돌아오고, 하던 요청을 이어 가게 한 번 말을 건다
  await page.waitForURL((u) => u.pathname === roomPath, { timeout: 240_000 })
  // 같은 문구가 방 목록 미리보기 · 시험 답 안에도 나온다(답이 빨리 오면 셋) — 내가 보낸 글 하나만
  await expect(page.getByText("메일 연결했어요. 하던 거 이어서 해 주세요.", { exact: true })).toBeVisible({ timeout: 60_000 })
  expect(new URL(page.url()).searchParams.get("mailResume")).toBeNull()
  expect((await prisma.mailAccount.findUniqueOrThrow({ where: { userId } })).address).toBe(ADDRESS)
})

test("초안 카드 — 자동 승인 모드여도 보내지 않고, 「보내기」 를 눌러야 나간다", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 쓰고 읽는다")
  test.setTimeout(480_000)
  await prisma.user.update({ where: { id: userId }, data: { agentPermissionMode: "AUTO" } })
  await page.addInitScript(() => {
    localStorage.setItem("omnis:nudge-off:install", "1")
    localStorage.setItem("omnis:nudge-off:push", "1")
  })
  await quickLogin(page, "부팀장")
  await page.goto("/chat/new")
  const input = { kind: "new", to: ["김민수 <minsu@ganabio.example>"], cc: ["jiyoung@ganabio.example"], subject: SUBJECT, body: `안녕하세요.\n견적서 보내 드립니다 ${TAG}` }
  await say(page, `메일 써 줘 [[draft_mail ${JSON.stringify(input)}]]`)

  const card = page.locator("[data-mail-draft-card]")
  await expect(card).toBeVisible({ timeout: 240_000 })
  await expect(card).toHaveAttribute("data-mail-draft-card", "draft")
  await expect(card.locator("[data-mail-draft-field='받는 사람']")).toHaveText("김민수 <minsu@ganabio.example>")
  await expect(card.locator("[data-mail-draft-field='참조']")).toHaveText("jiyoung@ganabio.example")
  await expect(card.locator("[data-mail-draft-field='제목']")).toHaveText(SUBJECT)
  await expect(card.locator("[data-mail-draft-body]")).toContainText(`견적서 보내 드립니다 ${TAG}`)

  // 옴니스 답이 끝날 때까지 기다려도 나가지 않았다
  await page.waitForTimeout(3_000)
  const step = await prisma.agentStep.findFirstOrThrow({ where: { toolName: "draft_mail", run: { userId } }, orderBy: { createdAt: "desc" } })
  expect(step.result).toBeNull()
  expect(await prisma.mailMessage.count({ where: { userId, folder: "SENT", subject: SUBJECT } })).toBe(0)

  const send = card.locator("[data-mail-draft-send]")
  await reactReady(send)
  await send.click()
  await expect(card).toHaveAttribute("data-mail-draft-card", "sent", { timeout: 60_000 })
  expect((await prisma.agentStep.findUniqueOrThrow({ where: { id: step.id } })).result).toBe("sent")
  // 보낸편지함 사본은 응답 뒤에 들어온다
  await expect.poll(() => prisma.mailMessage.count({ where: { userId, folder: "SENT", subject: SUBJECT } }), { timeout: 60_000 }).toBe(1)

  // 다시 눌러도 한 번만 — 서버가 막는다
  expect((await page.request.post(`/api/agent/steps/${step.id}/mail-send`)).status()).toBe(409)
  await page.reload()
  await expect(page.locator("[data-mail-draft-card]")).toHaveAttribute("data-mail-draft-card", "sent", { timeout: 60_000 })
  await expect(page.locator("[data-mail-draft-send]")).toHaveCount(0)
})

test("메일 탭 대상이 아닌 직원 — 연결 카드 · 초안 카드가 없고, 남의 초안 카드로 보낼 수 없다", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 쓰고 읽는다")
  test.setTimeout(420_000)
  await page.addInitScript(() => {
    localStorage.setItem("omnis:nudge-off:install", "1")
    localStorage.setItem("omnis:nudge-off:push", "1")
  })
  await quickLogin(page, "사원2")
  await page.goto("/chat/new")
  await say(page, `메일 찾아 줘 [[search_mail {"query":"견적"}]]`)
  // 시험 모델이 도구 뒤에 답을 단다 — 답이 오면 도구는 끝났다
  await expect(page.getByText("실제 모델은 부르지 않았습니다.").first()).toBeVisible({ timeout: 240_000 })
  await expect(page.locator("[data-mail-connect-card]")).toHaveCount(0)
  const other = await prisma.agentStep.findFirstOrThrow({ where: { toolName: "draft_mail", run: { userId } }, select: { id: true } })
  expect((await page.request.post(`/api/agent/steps/${other.id}/mail-send`)).status()).toBe(404)
})
