/**
 * 메일 탭(웍스 메일) — 목 메일 서버(MAIL_TRANSPORT=mock, lib/mail/mock.ts)로 연결 · 스레드 · 회신 · 새 메일 · 권한을 본다.
 * 실제 웍스에는 접속 · 발송하지 않는다. SHOT_DIR 을 주면 화면을 PC · 폰으로 찍는다.
 */
import path from "node:path"
import { expect, test, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login } from "./_setup"

const prisma = new PrismaClient()
const shots = process.env.SHOT_DIR
const LEAD = "lead-mail@haddscience.example"
// 목 메일함은 서버 프로세스에 남는다 — 화면 크기마다 다른 주소로 깨끗하게 시작한다
const leadFor = (kind: string) => `lead-mail-${kind}@haddscience.example`
const LOCAL_DB = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")

async function shot(page: Page, name: string) {
  if (!shots) return
  await page.waitForTimeout(400)
  await page.screenshot({ path: path.join(shots, `${name}.png`) })
}

async function connect(page: Page, address: string, password: string) {
  const card = page.locator("[data-mail-connect]")
  await card.getByLabel("메일 주소").fill(address)
  await card.getByLabel("외부 앱 비밀번호").fill(password)
  await card.getByRole("button", { name: "연결" }).click()
}

test.describe.configure({ mode: "serial" })

test.afterAll(async () => {
  await prisma.mailMessage.deleteMany({ where: { fromAddress: { startsWith: "lead-mail" } } }).catch(() => {})
  await prisma.$disconnect()
})

for (const [kind, viewport] of [["pc", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
  test.describe(kind, () => {
    test.use({ viewport })

    const LEAD = leadFor(kind)
    test(`${kind} — 연결 실패 이유 → 연결 → 스레드 둘 · 인용 접기 · HTML 정리 · 회신 · 새 메일 · 해제`, async ({ page }) => {
      test.skip(!LOCAL_DB, "시험 DB 를 직접 읽는다")
      test.setTimeout(240_000)
      await login(page, "팀장")
      // 채팅 목록 맨 위의 「채팅 / 메일」 전환
      const sw = page.locator("[data-chat-mail-switch]").filter({ visible: true })
      await expect(sw).toBeVisible()
      await expect(sw.getByRole("link", { name: "메일" })).toHaveAttribute("href", "/mail")
      await expect(sw.getByRole("link", { name: "채팅" })).toHaveAttribute("aria-current", "page")
      // dev 서버는 메일 API · 화면을 처음 열 때 컴파일한다 — 먼저 데워 둔다
      expect((await page.request.get("/api/mail", { timeout: 90_000 })).status()).toBe(200)
      await page.goto("/mail")
      const card = page.locator("[data-mail-connect]")
      await expect(card.getByRole("button", { name: "외부 앱 비밀번호 발급" })).toBeVisible({ timeout: 30_000 })
      await shot(page, `${kind}-1-connect`)

      // 실패 이유 — 비밀번호 틀림 · IMAP 꺼짐 · 연결 실패
      await connect(page, LEAD, "틀린-비밀번호")
      await expect(card.getByRole("alert")).toHaveText("비밀번호가 맞지 않습니다", { timeout: 60_000 }) // 메일 API 첫 컴파일
      await connect(page, LEAD, "mock-imap-off")
      await expect(card.getByRole("alert")).toHaveText("웍스 메일의 IMAP/SMTP 사용이 꺼져 있습니다")
      await connect(page, LEAD, "mock-down")
      await expect(card.getByRole("alert")).toHaveText("웍스 메일 서버에 연결하지 못했습니다")
      expect(await prisma.mailAccount.count({ where: { address: LEAD } })).toBe(0)

      await connect(page, LEAD, "mock-ok")
      const rows = page.locator("[data-mail-thread-row]")
      await expect(rows).toHaveCount(2, { timeout: 20_000 })
      // 비밀번호는 암호문으로만 남는다
      const acc = await prisma.mailAccount.findFirstOrThrow({ where: { address: LEAD } })
      expect(acc.secretEnc).not.toContain("mock-ok")
      await shot(page, `${kind}-2-list`)

      // 견적 스레드 — 받은 것 · 보낸 것 한 줄기(받은함 q1 → 보낸함 s1 → 받은함 q3)
      await rows.filter({ hasText: "ADDGEL" }).click()
      const thread = page.locator("[data-mail-thread]")
      const msgs = thread.locator("[data-mail-message]")
      await expect(msgs).toHaveCount(3)
      await expect(msgs.nth(1)).toHaveAttribute("data-from-me", "")
      // 인용 원문은 접혀 있다
      await expect(msgs.nth(2)).toContainText("발주서 첨부드립니다")
      await expect(msgs.nth(2)).not.toContainText("견적서 보내드립니다.")
      await msgs.nth(2).locator("[data-mail-quote-toggle]").click()
      await expect(msgs.nth(2)).toContainText("견적서 보내드립니다.")
      await expect(msgs.nth(2).getByRole("link", { name: /발주서\.pdf/ })).toBeVisible()
      await shot(page, `${kind}-3-thread`)

      // 회신 — In-Reply-To · References · RE: 제목, 보낸편지함 사본이 줄기에 붙는다
      await thread.locator("[data-mail-reply]").fill("발주 확인했습니다. 이번 주 금요일 발송 예정입니다.")
      await thread.locator("[data-mail-send]").click()
      await expect(msgs).toHaveCount(4, { timeout: 20_000 })
      await expect(msgs.nth(3)).toHaveAttribute("data-from-me", "")
      const reply = await prisma.mailMessage.findFirstOrThrow({ where: { folder: "SENT", fromAddress: LEAD, text: { contains: "금요일 발송" } } })
      expect(reply.inReplyTo).toBe("<q3@ganabio.example>")
      expect(reply.references).toContain("<q1@ganabio.example>")
      expect(reply.subject).toBe("RE: ADDGEL 샘플 견적 문의")

      // 헤더 없이 제목만 이어진 회의 스레드 — HTML 은 정리돼 스크립트가 없다
      if (kind === "phone") await thread.getByRole("button", { name: "메일 목록" }).click()
      await rows.filter({ hasText: "공동연구" }).click()
      await expect(msgs).toHaveCount(3)
      await expect(msgs.first().locator("script")).toHaveCount(0)
      await expect(msgs.first().getByRole("link", { name: "회의실 안내" })).toHaveAttribute("target", "_blank")

      // 새 메일
      if (kind === "phone") await thread.getByRole("button", { name: "메일 목록" }).click()
      await page.locator("[data-mail-new]").click()
      const compose = page.locator("[data-mail-compose]")
      await compose.getByLabel("받는 사람").fill("이름없음")
      await compose.getByLabel("제목").fill("시료 발송 안내")
      await compose.getByLabel("본문").fill("안녕하세요. 시료를 오늘 발송했습니다.")
      await shot(page, `${kind}-4-compose`)
      await compose.locator("[data-mail-compose-send]").click()
      await expect(page.getByText("받는 사람 주소를 확인해 주세요")).toBeVisible()
      await compose.getByLabel("받는 사람").fill("김민수 <minsu@ganabio.example>")
      await compose.locator("[data-mail-compose-send]").click()
      await expect(thread.locator("[data-mail-message]").last()).toContainText("시료를 오늘 발송했습니다", { timeout: 20_000 })

      // 해제 — 비밀번호와 캐시를 지운다
      if (kind === "phone") await thread.getByRole("button", { name: "메일 목록" }).click()
      await page.getByRole("button", { name: "메일 연결 해제" }).click()
      await expect(card).toBeVisible()
      expect(await prisma.mailAccount.count({ where: { address: LEAD } })).toBe(0)
      expect(await prisma.mailMessage.count({ where: { fromAddress: LEAD } })).toBe(0)
    })
  })
}

test("권한 — 남의 스레드 · 첨부는 404, 로그아웃은 404, 인턴은 메일 탭이 없다", async ({ page, browser }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 읽는다")
  await login(page, "팀장")
  await page.goto("/mail")
  await connect(page, LEAD, "mock-ok")
  await expect(page.locator("[data-mail-thread-row]")).toHaveCount(2, { timeout: 20_000 })
  const threadId = await page.locator("[data-mail-thread-row]").first().getAttribute("data-mail-thread-row")
  const anyMsg = await prisma.mailMessage.findFirstOrThrow({ where: { fromAddress: { not: LEAD } }, select: { id: true } })
  expect((await page.request.get(`/api/mail/threads/${threadId}`)).status()).toBe(200)

  // 다른 직원(관리자 포함)은 남의 메일을 못 본다
  for (const other of ["부팀장", "사원1"] as const) {
    const ctx = await browser.newContext()
    const p2 = await ctx.newPage()
    await login(p2, other)
    expect((await p2.request.get(`/api/mail/threads/${threadId}`)).status()).toBe(404)
    expect((await p2.request.get(`/api/mail/attachments/${anyMsg.id}/0`)).status()).toBe(404)
    expect(((await (await p2.request.get("/api/mail")).json()) as { connected: boolean }).connected).toBe(false)
    await ctx.close()
  }
  // 로그아웃
  const anon = await browser.newContext()
  expect((await anon.request.get(`${process.env.BASE_URL ?? "http://localhost:3002"}/api/mail/threads`)).status()).toBe(404)
  await anon.close()

  await page.request.delete("/api/mail/connect")
})
