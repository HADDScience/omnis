/**
 * 메일 첨부 — 고르는 즉시 옴니스 첨부 경로로 올리고, 보내기에는 파일 id 만 싣는다(lib/mail/attach.ts).
 * 2026-12-14 운영: 보내기가 파일을 본문에 실어 Vercel 요청 4.5MB 제한에 막혔다.
 * 목 메일 서버(MAIL_TRANSPORT=mock)로 보내고, 파일 실물은 가짜 NAS(scripts/e2e-fake-nas.mjs)에 올린다.
 * CI 는 큰 첨부 경로가 꺼져 있어 파일 하나는 4MB 까지 — 합계 25MB 는 여러 개로 넘긴다.
 *
 *   pnpm run test:e2e:local tests/feature/mail-attach.spec.ts
 */
import { expect, test, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login } from "./_setup"

const prisma = new PrismaClient()
const LOCAL_DB = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")
const ADDR = "attach-mail@haddscience.example"
const MB = 1024 * 1024

const file = (name: string, bytes: number, fill = 65) => ({ name, mimeType: "application/pdf", buffer: Buffer.alloc(bytes, fill) })

test.describe.configure({ mode: "serial" })
test.skip(!LOCAL_DB, "시험 DB 를 직접 읽는다")
test.skip(!process.env.E2E_FAKE_NAS_URL, "가짜 NAS 가 없다(E2E_FAKE_NAS_URL)")

async function cleanup() {
  const acc = await prisma.mailAccount.findFirst({ where: { address: ADDR } })
  if (acc) await prisma.mailMessage.deleteMany({ where: { userId: acc.userId } }).catch(() => {})
  await prisma.mailAccount.deleteMany({ where: { address: ADDR } }).catch(() => {})
  await prisma.user.updateMany({ where: { email: ADDR }, data: { email: null } }).catch(() => {})
  await prisma.file.deleteMany({ where: { name: { startsWith: "메일첨부시험" } } }).catch(() => {})
}

test.afterAll(async () => {
  await cleanup()
  await prisma.$disconnect()
})

async function openCompose(page: Page) {
  await page.goto("/mail")
  await page.locator("[data-mail-new]").click()
  return page.locator("[data-mail-compose]")
}

test("새 메일 — 고르면 바로 올라가고(진행 · 실패 다시 시도), 보내기 요청에는 파일 id 만 · 보낸 사본에 첨부가 남는다", async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 390, height: 844 })
  await login(page, "팀장")
  await cleanup()
  try {
    expect((await page.request.post("/api/mail/connect", { data: { address: ADDR, password: "mock-ok" } })).ok()).toBe(true)
    const compose = await openCompose(page)
    await compose.getByLabel("받는 사람").fill("buyer@partner.example")
    await compose.getByLabel("제목").fill("첨부 시험")

    // 첫 올리기는 끊긴다 — 칩이 실패로 바뀌고 다시 시도로 올라간다
    let dropped = false
    await page.route("**/api/files", async (route) => {
      if (!dropped && route.request().method() === "POST") {
        dropped = true
        return route.abort("connectionreset")
      }
      return route.continue()
    })
    await compose.locator('input[type="file"]').setInputFiles([file("메일첨부시험-발주서.pdf", 3 * MB), file("메일첨부시험-사양.pdf", 2 * MB, 66)])
    const chips = compose.locator("[data-mail-attach-chip]")
    await expect(chips).toHaveCount(2)
    const failed = compose.locator('[data-mail-attach-chip="error"]')
    await expect(failed).toHaveCount(1, { timeout: 20_000 })
    await expect(compose.locator("[data-mail-compose-send]")).toBeDisabled()
    await failed.locator("[data-mail-attach-retry]").click()
    await expect(compose.locator('[data-mail-attach-chip="done"]')).toHaveCount(2, { timeout: 30_000 })
    await page.unroute("**/api/files")

    // 보내기 요청은 작다 — 파일은 이미 올라가 있다
    const sent = page.waitForRequest((r) => r.url().includes("/api/mail/send") && r.method() === "POST")
    await compose.locator("[data-mail-compose-send]").click()
    const body = (await sent).postDataBuffer()
    expect(body?.length ?? 0).toBeLessThan(64 * 1024)
    await expect(compose).toHaveCount(0, { timeout: 30_000 })

    const userId = (await prisma.mailAccount.findFirstOrThrow({ where: { address: ADDR } })).userId
    await expect.poll(() => prisma.mailMessage.count({ where: { userId, folder: "SENT", subject: "첨부 시험" } }), { timeout: 30_000 }).toBe(1)
    const copy = await prisma.mailMessage.findFirstOrThrow({ where: { userId, folder: "SENT", subject: "첨부 시험" } })
    expect((copy.attachments as { filename: string; size?: number }[]).map((a) => a.filename).sort()).toEqual(["메일첨부시험-발주서.pdf", "메일첨부시험-사양.pdf"])
  } finally {
    await page.unroute("**/api/files").catch(() => {})
    await page.request.delete("/api/mail/connect").catch(() => {})
  }
})

test("합계 25MB — 넘치는 파일은 고르는 순간 알리고 칩에 넣지 않는다", async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1280, height: 860 })
  await login(page, "팀장")
  await cleanup()
  try {
    expect((await page.request.post("/api/mail/connect", { data: { address: ADDR, password: "mock-ok" } })).ok()).toBe(true)
    const compose = await openCompose(page)
    // 파일 하나 3.9MB × 7 = 27.3MB → 여섯 개(23.4MB)만 받는다
    const seven = Array.from({ length: 7 }, (_, i) => file(`메일첨부시험-${i + 1}.bin`, Math.floor(3.9 * MB), 70 + i))
    await compose.locator('input[type="file"]').setInputFiles(seven)
    await expect(page.getByText("첨부는 합계 25MB 까지입니다")).toBeVisible()
    await expect(compose.locator("[data-mail-attach-chip]")).toHaveCount(6)
    await expect(compose.getByText("메일첨부시험-7.bin")).toHaveCount(0)
    // 하나를 빼면 다시 고를 수 있다
    await expect(compose.locator('[data-mail-attach-chip="done"]')).toHaveCount(6, { timeout: 60_000 })
    await compose.getByRole("button", { name: "메일첨부시험-1.bin 빼기" }).click()
    await compose.locator('input[type="file"]').setInputFiles([seven[6]])
    await expect(compose.locator("[data-mail-attach-chip]")).toHaveCount(6)
  } finally {
    await page.request.delete("/api/mail/connect").catch(() => {})
  }
})

test("남의 업로드 참조는 쓸 수 없다 — 다른 사람이 올린 파일 id 로 보내면 404, 메일은 나가지 않는다", async ({ page, browser }) => {
  test.setTimeout(120_000)
  await login(page, "팀장")
  await cleanup()
  // 사원1 이 비공개로 올린 파일
  const other = await browser.newContext()
  const op = await other.newPage()
  await login(op, "사원1")
  const res = await op.request.post("/api/files", { multipart: { file: { name: "메일첨부시험-남의것.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(1024, 1) }, scope: "private" } })
  expect(res.ok()).toBe(true)
  const foreign = ((await res.json()) as { id: string }).id
  await other.close()
  try {
    expect((await page.request.post("/api/mail/connect", { data: { address: ADDR, password: "mock-ok" } })).ok()).toBe(true)
    const send = (ids: string[]) =>
      page.request.post("/api/mail/send", { multipart: { kind: "new", to: "buyer@partner.example", cc: "", subject: "남의 첨부", text: "x", ...(ids.length ? { fileIds: ids[0] } : {}) } })
    const r = await send([foreign])
    expect(r.status()).toBe(404)
    const userId = (await prisma.mailAccount.findFirstOrThrow({ where: { address: ADDR } })).userId
    expect(await prisma.mailMessage.count({ where: { userId, folder: "SENT", subject: "남의 첨부" } })).toBe(0)
    // 형식이 틀린 id 는 400
    expect((await send(["../etc"])).status()).toBe(400)
  } finally {
    await page.request.delete("/api/mail/connect").catch(() => {})
  }
})
