/**
 * 메일 작성 패널 — PC 는 오른쪽 아래 창(접기 · 크게 · 닫기, 뒤 목록을 그대로 누른다), 폰은 아래에서 올라오는 시트.
 * 받는 사람 추천 · 숨은참조 · 새로고침 뒤 초안 되살리기 · 닫을 때 임시 저장 / 버리기. 목 메일 서버(MAIL_TRANSPORT=mock).
 *
 *   pnpm run test:e2e:local tests/feature/mail-compose-panel.spec.ts
 */
import { expect, test, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login } from "./_setup"

const prisma = new PrismaClient()
const LOCAL_DB = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")
const ADDR = "compose-panel@haddscience.example"
// 재시도는 같은 계정의 보낸편지함을 이어 쓴다 — 시도마다 제목·본문을 달리해 앞 시도의 사본을 세지 않는다
const RUN = Date.now().toString(36)
const SUBJECT = `패널 시험 — 숨은참조 ${RUN}`
const REPLY = `화요일에 뵙겠습니다. ${RUN}`

test.describe.configure({ mode: "serial" })
test.skip(!LOCAL_DB, "시험 DB 를 직접 읽는다")

async function cleanup() {
  const acc = await prisma.mailAccount.findFirst({ where: { address: ADDR } })
  if (acc) await prisma.mailMessage.deleteMany({ where: { userId: acc.userId } }).catch(() => {})
  await prisma.mailAccount.deleteMany({ where: { address: ADDR } }).catch(() => {})
  await prisma.user.updateMany({ where: { email: ADDR }, data: { email: null } }).catch(() => {})
}

test.afterAll(async () => {
  await cleanup()
  await prisma.$disconnect()
})

async function connect(page: Page) {
  await login(page, "팀장")
  await cleanup()
  expect((await page.request.post("/api/mail/connect", { data: { address: ADDR, password: "mock-ok" } })).ok()).toBe(true)
  // 남은 초안이 없게 — 메일 화면을 열기 전에 지운다(열자마자 새로고침하면 첫 가져오기가 끊긴다)
  await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("omnis:mail-draft:")).forEach((k) => localStorage.removeItem(k)))
  await page.goto("/mail")
  await expect(page.locator("[data-mail-thread-row]").first()).toBeVisible({ timeout: 30_000 })
}

const sentCopy = async (subject: string) => {
  const userId = (await prisma.mailAccount.findFirstOrThrow({ where: { address: ADDR } })).userId
  await expect.poll(() => prisma.mailMessage.count({ where: { userId, folder: "SENT", subject } }), { timeout: 30_000 }).toBe(1)
  return prisma.mailMessage.findFirstOrThrow({ where: { userId, folder: "SENT", subject } })
}

test("PC — 오른쪽 아래 창 · 뒤 목록을 누른다 · 추천 · 접기 · 크게 · 새로고침 뒤 되살림 · 숨은참조 · 답장 인용 · 닫으면 임시 저장", async ({ page }) => {
  test.setTimeout(150_000)
  await page.setViewportSize({ width: 1280, height: 800 })
  try {
    await connect(page)
    const panel = page.locator("[data-mail-compose]")
    await page.locator("[data-mail-new]").click()
    await expect(panel).toHaveAttribute("data-mail-compose-view", "open")
    await expect(panel.getByRole("heading", { name: "새 메일" })).toBeVisible()
    // PC 는 앱 전체가 --ui-zoom(1.1) 배 — 화면 좌표로는 540 × 배율
    const zoom = Number(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ui-zoom").trim() || "1"))
    await expect.poll(async () => Math.round((await panel.boundingBox())!.y + (await panel.boundingBox())!.height)).toBe(800)
    const box = (await panel.boundingBox())!
    expect(Math.abs(box.width - 540 * zoom)).toBeLessThan(2)
    expect(Math.abs(box.height - 800 * 0.7)).toBeLessThan(4)
    expect(1280 - (box.x + box.width)).toBeGreaterThan(8)

    // 받는 사람에 초점 — 최근 주고받은 사람 추천, 누르면 들어간다
    const to = panel.getByLabel("받는 사람", { exact: true })
    await to.click()
    const suggest = panel.locator("[data-mail-suggest-item='minsu@ganabio.example']")
    await expect(suggest).toBeVisible()
    await suggest.click()
    await expect(to).toHaveValue("김민수 (가나바이오) <minsu@ganabio.example>, ")
    // 고른 사람은 추천에서 빠진다
    await expect(suggest).toHaveCount(0)
    await panel.getByLabel("제목", { exact: true }).fill(SUBJECT)
    await panel.getByLabel("본문", { exact: true }).fill("안녕하세요.\n패널에서 씁니다.")
    await page.screenshot({ path: test.info().outputPath("pc-open.png") })

    // 패널이 떠 있어도 뒤의 목록을 누를 수 있다 — 스레드가 열리고 초안은 그대로
    await page.locator("[data-mail-thread-row]").filter({ hasText: "공동연구" }).click()
    await expect(page.locator("[data-mail-thread-subject]")).toContainText("공동연구")
    await expect(panel.getByLabel("본문", { exact: true })).toHaveValue("안녕하세요.\n패널에서 씁니다.")

    // 접기 — 머리만, 누르면 다시 펼친다
    await panel.getByRole("button", { name: "접기" }).click()
    await expect(panel).toHaveAttribute("data-mail-compose-view", "min")
    await expect.poll(async () => Math.round((await panel.boundingBox())!.height)).toBeLessThan(50)
    await expect(panel).toContainText(SUBJECT)
    await panel.locator("header").click()
    await expect(panel).toHaveAttribute("data-mail-compose-view", "open")
    // 크게 — 가운데 넓은 창
    await panel.getByRole("button", { name: "크게" }).click()
    await expect(panel).toHaveAttribute("data-mail-compose-view", "max")
    await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBeGreaterThan(900)
    await page.screenshot({ path: test.info().outputPath("pc-max.png") })
    await panel.getByRole("button", { name: "작게" }).click()
    await expect(panel).toHaveAttribute("data-mail-compose-view", "open")

    // 새로고침 — 초안이 그대로 돌아온다
    await page.waitForTimeout(500)
    await page.reload()
    await expect(panel.getByLabel("본문", { exact: true })).toHaveValue("안녕하세요.\n패널에서 씁니다.", { timeout: 20_000 })
    await expect(panel.getByLabel("제목", { exact: true })).toHaveValue(SUBJECT)

    // 숨은참조 — 받는 사람 · 참조 머리에는 남지 않는다
    await panel.getByRole("button", { name: "참조 · 숨은참조" }).click()
    await panel.getByLabel("숨은참조", { exact: true }).fill("secret@partner.example")
    await panel.locator("[data-mail-compose-send]").click()
    await expect(panel).toHaveCount(0, { timeout: 20_000 })
    const copy = await sentCopy(SUBJECT)
    expect(JSON.stringify([copy.to, copy.cc])).not.toContain("secret@partner.example")
    expect(JSON.stringify(copy.to)).toContain("minsu@ganabio.example")
    // 보냈으면 초안은 지운다
    await page.reload()
    await expect(page.locator("[data-mail-thread-row]").first()).toBeVisible({ timeout: 20_000 })
    await expect(panel).toHaveCount(0)

    // 답장 — 받는 사람 · 제목 · 인용을 채워 연다. 인용은 접혀 있다가 펼친다
    // 재시도면 앞 시도의 답장이 스레드 끝에 있어 그 글에 답한다 — 그 글들도 답장 대상으로 받는다
    const owner = (await prisma.mailAccount.findFirstOrThrow({ where: { address: ADDR } })).userId
    const earlier = await prisma.mailMessage.findMany({ where: { userId: owner, folder: "SENT", text: { contains: "-----Original Message-----" } }, select: { messageId: true } })
    await page.locator("[data-mail-thread-row]").filter({ hasText: "공동연구" }).click()
    await page.locator('[data-mail-action="reply"]').click()
    await expect(panel.getByRole("heading", { name: "답장" })).toBeVisible()
    await expect(panel.getByLabel("받는 사람", { exact: true })).toHaveValue(/seoyeon@kribb\.example/)
    await expect(panel.getByLabel("제목", { exact: true })).toHaveValue(/^re: /i)
    const quote = panel.locator("[data-mail-compose-quote] pre")
    await expect(quote).toHaveCount(0)
    await panel.getByRole("button", { name: "인용 보기" }).click()
    await expect(quote).toContainText("-----Original Message-----")
    const marks = (t: string) => t.split("-----Original Message-----").length - 1
    const quoted = marks(await quote.innerText())

    // 쓴 것이 있으면 닫을 때 임시 저장 — 목록 위 한 줄에서 다시 연다
    await panel.getByLabel("본문", { exact: true }).fill(REPLY)
    await panel.getByRole("button", { name: "닫기", exact: true }).click()
    await expect(panel).toHaveCount(0)
    const saved = page.locator("[data-mail-saved-draft]")
    await expect(saved).toBeVisible()
    await saved.click()
    await expect(panel.getByLabel("본문", { exact: true })).toHaveValue(REPLY)
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 })
    await panel.locator("[data-mail-compose-send]").click()
    await expect(panel).toHaveCount(0, { timeout: 20_000 })
    const userId = (await prisma.mailAccount.findFirstOrThrow({ where: { address: ADDR } })).userId
    await expect.poll(() => prisma.mailMessage.count({ where: { userId, folder: "SENT", text: { contains: REPLY } } }), { timeout: 30_000 }).toBe(1)
    const reply = await prisma.mailMessage.findFirstOrThrow({ where: { userId, folder: "SENT", text: { contains: REPLY } } })
    // 인용은 한 번만(화면이 붙였고 서버는 다시 붙이지 않는다)
    expect(marks(reply.text)).toBe(quoted)
    expect(["<k3@kribb.example>", ...earlier.map((m) => m.messageId)]).toContain(reply.inReplyTo)
  } finally {
    await page.request.delete("/api/mail/connect").catch(() => {})
  }
})

test("폰 — 아래에서 올라오는 시트 · 닫기 원 · 첨부/보내기/더보기 캡슐 · 받는 사람 없으면 흐림 · 추천 줄 · 보낸 사람 · 닫을 때 버릴지 묻기 · 끌어내리기", async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 390, height: 844 })
  try {
    await connect(page)
    const panel = page.locator("[data-mail-compose]")
    await page.locator("[data-mail-new]").click()
    await expect(panel).toHaveAttribute("data-mail-compose-view", "sheet")
    // 올라오는 동안 기다린다
    // 위 여백 — (시연 사이트 띠) + 상태 막대 + 8px
    const banner = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--demo-banner-height")) || 0)
    await expect.poll(async () => Math.round((await panel.boundingBox())!.y)).toBeLessThan(banner + 40)
    // 아래 끝 — 시트가 다 올라와 멈춘 뒤 잰다. CI 리눅스는 1px 안쪽으로 반올림이 갈린다(843 대 844)
    await expect.poll(async () => { const b = (await panel.boundingBox())!; return Math.abs(b.y + b.height - 844) }).toBeLessThanOrEqual(1)
    const box = (await panel.boundingBox())!
    expect(Math.round(box.x)).toBe(0)
    expect(Math.abs(box.width - 390)).toBeLessThanOrEqual(1)

    const close = panel.getByRole("button", { name: "닫기", exact: true })
    const cb = (await close.boundingBox())!
    expect(cb.width).toBeGreaterThanOrEqual(44)
    expect(cb.x).toBeLessThan(40)
    const send = panel.locator("[data-mail-compose-send]")
    // 첨부 · 보내기 · 더보기는 오른쪽 한 캡슐
    const sb = (await send.boundingBox())!
    expect(sb.x).toBeGreaterThan(250)
    await expect(panel.getByRole("button", { name: "첨부" })).toBeVisible()
    await expect(panel.getByRole("button", { name: "더보기" })).toBeVisible()
    await expect(send).toBeDisabled()

    // 받는 사람에 초점 — 추천 줄(둥근 얼굴 + 이름, 가로로 넘긴다)
    await panel.getByLabel("받는 사람", { exact: true }).click()
    const suggest = panel.locator("[data-mail-suggest]")
    await expect(suggest).toBeVisible()
    await expect(suggest.locator("[data-mail-suggest-item]").first()).toBeVisible()
    await page.screenshot({ path: test.info().outputPath("phone-suggest.png") })
    await suggest.locator("[data-mail-suggest-item='seoyeon@kribb.example']").click()
    await expect(panel.getByLabel("받는 사람", { exact: true })).toHaveValue(/seoyeon@kribb\.example/)
    await expect(panel.locator("[data-mail-compose-from]")).toHaveText(ADDR)
    await panel.getByLabel("제목", { exact: true }).fill("시트 시험")
    await expect(send).toBeEnabled()

    // 닫기 — 쓴 것이 있으면 버릴지 묻는다
    await close.click()
    const ask = panel.locator("[data-mail-compose-ask]")
    await expect(ask).toBeVisible()
    await ask.getByRole("button", { name: "버리기" }).click()
    await expect(panel).toHaveCount(0)
    await expect(page.locator("[data-mail-saved-draft]")).toHaveCount(0)

    // 손잡이를 끌어내리면 닫는다 — 쓴 것이 있으니 묻고, 임시 저장하면 목록 위에 남는다
    await page.locator("[data-mail-new]").click()
    await expect.poll(async () => Math.round((await panel.boundingBox())!.y)).toBeLessThan(banner + 40)
    await panel.getByLabel("본문", { exact: true }).fill("끌어내리기 시험")
    const hb = (await panel.locator("[data-mail-compose-handle]").boundingBox())!
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
    await page.mouse.down()
    for (let i = 1; i <= 10; i++) await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2 + i * 30)
    await page.mouse.up()
    await expect(ask).toBeVisible()
    await ask.getByRole("button", { name: "임시 저장" }).click()
    await expect(panel).toHaveCount(0)
    await expect(page.locator("[data-mail-saved-draft]")).toContainText("(제목 없음)")
  } finally {
    await page.request.delete("/api/mail/connect").catch(() => {})
  }
})
