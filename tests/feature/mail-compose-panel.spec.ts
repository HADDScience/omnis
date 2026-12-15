/**
 * 메일 작성 패널 — PC 는 오른쪽 아래 창(접기 · 크게 · 닫기, 뒤 목록을 그대로 누른다), 폰은 아래에서 올라오는 시트.
 * 받는 사람 칩 · 추천 · 본문을 쓰면 받는 사람 줄 접기 · 숨은참조 · 새로고침 뒤 초안 되살리기 ·
 * 닫으면(× · 바깥 · 뒤로) 웍스 임시보관함에 저장 · 임시보관함에서 다시 열기 · 지우기와 실행취소. 목 메일 서버(MAIL_TRANSPORT=mock).
 * COMPOSE_SHOTS 를 주면 화면을 그 폴더에 남긴다.
 *
 *   pnpm run test:e2e:local tests/feature/mail-compose-panel.spec.ts
 */
import path from "node:path"
import { expect, test, type Locator, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login } from "./_setup"

const prisma = new PrismaClient()
const LOCAL_DB = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")
const ADDR = "compose-panel@haddscience.example"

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

// 실행(재시도 포함)마다 다른 꼬리 — 목 서버의 보낸편지함은 서버가 떠 있는 동안 남아, 같은 제목이면 앞선 시도의 사본까지 센다
const RUN = Date.now().toString(36)
const SUBJECT = `패널 시험 — 숨은참조 ${RUN}`
const REPLY = `화요일에 뵙겠습니다. ${RUN}`

const shot = (name: string) => (process.env.COMPOSE_SHOTS ? path.join(process.env.COMPOSE_SHOTS, name) : test.info().outputPath(name))

/** 임시보관함(목 서버) 통 수 */
const draftCount = async (page: Page) => ((await (await page.request.get("/api/mail/drafts")).json()) as { drafts: unknown[] }).drafts.length

/** 붙여넣기 — 클립보드 권한 없이 paste 이벤트를 보낸다 */
async function paste(input: Locator, text: string) {
  await input.evaluate((el, t) => {
    const dt = new DataTransfer()
    dt.setData("text/plain", t)
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }))
  }, text)
}

async function connect(page: Page) {
  await login(page, "팀장")
  await cleanup()
  expect((await page.request.post("/api/mail/connect", { data: { address: ADDR, password: "mock-ok" } })).ok()).toBe(true)
  // 남은 초안이 없게 — 메일 화면을 열기 전에 지운다(열자마자 새로고침하면 첫 가져오기가 끊긴다)
  await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("omnis:mail-draft:")).forEach((k) => localStorage.removeItem(k)))
  // 목 서버의 임시보관함은 서버가 떠 있는 동안 남는다 — 앞선 실행이 남긴 것을 지운다
  for (const d of ((await (await page.request.get("/api/mail/drafts")).json()) as { drafts: { uid: number }[] }).drafts) await page.request.delete(`/api/mail/drafts/${d.uid}`)
  await page.goto("/mail")
  await expect(page.locator("[data-mail-thread-row]").first()).toBeVisible({ timeout: 30_000 })
}

const sentCopy = async (subject: string) => {
  const userId = (await prisma.mailAccount.findFirstOrThrow({ where: { address: ADDR } })).userId
  await expect.poll(() => prisma.mailMessage.count({ where: { userId, folder: "SENT", subject } }), { timeout: 30_000 }).toBe(1)
  return prisma.mailMessage.findFirstOrThrow({ where: { userId, folder: "SENT", subject } })
}

test("PC — 오른쪽 아래 창 · 뒤 목록을 누른다 · 추천 · 칩 · 받는 사람 줄 접기 · 크게 · 새로고침 뒤 되살림 · 숨은참조 · 답장 인용 · 닫으면 임시보관 · 지우기와 실행취소", async ({ page }) => {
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

    // 받는 사람에 초점 — 최근 주고받은 사람 추천(얼굴 + 이름이 잘리지 않는다), 누르면 칩으로 붙는다
    const to = panel.getByLabel("받는 사람", { exact: true })
    const toField = panel.locator('[data-mail-field="to"]')
    const chips = toField.locator("[data-mail-chip]")
    await to.click()
    const suggest = panel.locator("[data-mail-suggest-item='minsu@ganabio.example']")
    await expect(suggest).toBeVisible()
    const row = (await panel.locator("[data-mail-suggest]").boundingBox())!
    const face = (await suggest.locator("[data-mail-avatar]").boundingBox())!
    expect(face.height).toBeGreaterThan(40)
    expect(face.y).toBeGreaterThanOrEqual(row.y)
    expect((await suggest.locator("span").last().boundingBox())!.y + 10).toBeLessThan(row.y + row.height)
    await suggest.click()
    await expect(toField.locator("[data-mail-chip='minsu@ganabio.example']")).toContainText("김민수 (가나바이오)")
    await expect(to).toHaveValue("")
    // 고른 사람은 추천에서 빠진다
    await expect(suggest).toHaveCount(0)

    // 칩 — 쉼표 · 스페이스 · Enter 로 확정, 빈 칸 Backspace 는 마지막 칩을 통째로, × 로 빼기, 여러 주소 붙여넣기
    await to.pressSequentially("a@x.example,")
    await to.pressSequentially("b@y.example ")
    await to.pressSequentially("c@z.example")
    await to.press("Enter")
    await expect(chips).toHaveCount(4)
    await expect(to).toHaveValue("")
    await to.press("Backspace")
    await expect(chips).toHaveCount(3)
    await expect(toField.locator("[data-mail-chip='c@z.example']")).toHaveCount(0)
    await panel.getByRole("button", { name: "b@y.example 빼기" }).click()
    await expect(chips).toHaveCount(2)
    await paste(to, "p1@x.example, p2@y.example\np3@z.example")
    await expect(chips).toHaveCount(5)
    for (const a of ["p1@x.example", "p2@y.example", "p3@z.example"]) await panel.getByRole("button", { name: `${a} 빼기` }).click()
    await expect(chips).toHaveCount(2)

    await panel.getByLabel("제목", { exact: true }).fill(SUBJECT)
    // 본문을 쓰기 시작하면 받는 사람 줄이 한 줄로 접힌다
    await panel.getByLabel("본문", { exact: true }).fill("안녕하세요.\n패널에서 씁니다.")
    const summary = panel.locator("[data-mail-compose-summary]")
    await expect(summary).toContainText("김민수 (가나바이오) 외 1명")
    await expect(toField).toHaveCount(0)
    await page.screenshot({ path: shot("pc-collapsed.png") })
    await summary.click()
    await expect(chips).toHaveCount(2)
    await expect(to).toBeFocused()
    await page.screenshot({ path: shot("pc-chips.png") })
    await panel.getByRole("button", { name: "a@x.example 빼기" }).click()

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
    await panel.getByRole("button", { name: "작게" }).click()
    await expect(panel).toHaveAttribute("data-mail-compose-view", "open")

    // 새로고침 — 초안이 그대로 돌아온다(본문이 있어 받는 사람 줄은 접힌 채)
    await page.waitForTimeout(500)
    await page.reload()
    await expect(panel.getByLabel("본문", { exact: true })).toHaveValue("안녕하세요.\n패널에서 씁니다.", { timeout: 20_000 })
    await expect(panel.getByLabel("제목", { exact: true })).toHaveValue(SUBJECT)
    await expect(summary).toHaveText(/김민수 \(가나바이오\)$/)

    // 숨은참조 — 받는 사람 · 참조 머리에는 남지 않는다
    await summary.click()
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

    // 빈 것은 닫아도 저장하지 않는다
    await page.locator("[data-mail-new]").click()
    await panel.getByRole("button", { name: "닫기", exact: true }).click()
    await expect(panel).toHaveCount(0)
    expect(await draftCount(page)).toBe(0)
    await expect(page.locator("[data-mail-folder]")).toHaveCount(0)

    // 답장 — 받는 사람 · 제목 · 인용을 채워 연다. 인용은 접혀 있다가 펼친다
    // 재시도면 앞 시도의 답장이 스레드 끝에 있어 그 글에 답한다 — 그 글들도 답장 대상으로 받는다
    const owner = (await prisma.mailAccount.findFirstOrThrow({ where: { address: ADDR } })).userId
    const earlier = await prisma.mailMessage.findMany({ where: { userId: owner, folder: "SENT", text: { contains: "-----Original Message-----" } }, select: { messageId: true } })
    await page.locator("[data-mail-thread-row]").filter({ hasText: "공동연구" }).click()
    await page.locator('[data-mail-action="reply"]').click()
    await expect(panel.getByRole("heading", { name: "답장" })).toBeVisible()
    await expect(panel.locator("[data-mail-chip='seoyeon@kribb.example']")).toBeVisible()
    await expect(panel.getByLabel("제목", { exact: true })).toHaveValue(/^re: /i)
    const quote = panel.locator("[data-mail-compose-quote] pre")
    await expect(quote).toHaveCount(0)
    await panel.getByRole("button", { name: "인용 보기" }).click()
    await expect(quote).toContainText("-----Original Message-----")
    const marks = (t: string) => t.split("-----Original Message-----").length - 1
    const quoted = marks(await quote.innerText())

    // 쓴 것이 있으면 닫을 때 웍스 임시보관함에 저장 — 메일 목록의 임시보관에서 다시 연다
    await panel.getByLabel("본문", { exact: true }).fill(REPLY)
    await panel.getByRole("button", { name: "닫기", exact: true }).click()
    await expect(panel).toHaveCount(0)
    await expect.poll(() => draftCount(page)).toBe(1)
    await page.locator('[data-mail-folder="drafts"]').click()
    const draftRow = page.locator("[data-mail-draft-row]")
    await expect(draftRow).toHaveCount(1)
    await expect(draftRow).toContainText(REPLY)
    await page.screenshot({ path: shot("pc-drafts.png") })
    await draftRow.locator("button").first().click()
    await expect(panel.getByLabel("본문", { exact: true })).toHaveValue(REPLY)
    await expect(panel.getByRole("heading", { name: "답장" })).toBeVisible()
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 })
    await panel.locator("[data-mail-compose-send]").click()
    await expect(panel).toHaveCount(0, { timeout: 20_000 })
    const userId = (await prisma.mailAccount.findFirstOrThrow({ where: { address: ADDR } })).userId
    await expect.poll(() => prisma.mailMessage.count({ where: { userId, folder: "SENT", text: { contains: REPLY } } }), { timeout: 30_000 }).toBe(1)
    const reply = await prisma.mailMessage.findFirstOrThrow({ where: { userId, folder: "SENT", text: { contains: REPLY } } })
    // 인용은 한 번만(화면이 붙였고 서버는 다시 붙이지 않는다) · 임시보관에서 다시 열어도 답장 머리가 이어진다
    expect(marks(reply.text)).toBe(quoted)
    expect(["<k3@kribb.example>", ...earlier.map((m) => m.messageId)]).toContain(reply.inReplyTo)
    // 보낸 임시보관 메일은 임시보관함에서 빠진다
    await expect.poll(() => draftCount(page), { timeout: 15_000 }).toBe(0)

    // 지우기 — 곧바로 빠지고, 토스트의 「실행취소」 가 되살린다
    await page.mouse.move(10, 600)
    await page.locator("[data-mail-new]").click()
    await to.fill("buyer@partner.example")
    await panel.getByLabel("제목", { exact: true }).fill("지울 초안")
    await panel.getByRole("button", { name: "닫기", exact: true }).click()
    await expect.poll(() => draftCount(page)).toBe(1)
    await expect(draftRow).toHaveCount(1)
    await draftRow.locator("[data-mail-draft-delete]").click()
    await expect(draftRow).toHaveCount(0)
    const toastEl = page.locator("[data-sonner-toast]").filter({ hasText: "임시보관 메시지를 삭제했습니다" })
    await expect(toastEl).toBeVisible()
    expect(await draftCount(page)).toBe(0)
    await page.screenshot({ path: shot("pc-delete-undo.png") })
    await toastEl.getByRole("button", { name: "실행취소" }).click()
    await expect(draftRow).toHaveCount(1)
    await expect(draftRow).toContainText("지울 초안")
  } finally {
    await page.request.delete("/api/mail/connect").catch(() => {})
  }
})

test("폰 — 아래에서 올라오는 시트 · 닫기 원 · 캡슐 · 받는 사람 없으면 흐림 · 잘리지 않는 추천 줄 · 칩 · 접기 · 닫기/뒤로/끌어내리기는 임시보관 · 지우기와 실행취소", async ({ page }) => {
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
    // 올라오는 움직임이 끝날 때까지 — CI 리눅스는 1px 안쪽으로 반올림이 갈린다(843 대 844)
    await expect.poll(async () => Math.abs((await panel.boundingBox())!.y + (await panel.boundingBox())!.height - 844)).toBeLessThanOrEqual(1)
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

    // 받는 사람에 초점 — 추천 줄(둥근 얼굴 + 이름, 가로로 넘긴다). 얼굴 · 이름이 잘리지 않는다
    await panel.getByLabel("받는 사람", { exact: true }).click()
    const suggest = panel.locator("[data-mail-suggest]")
    await expect(suggest).toBeVisible()
    const item = suggest.locator("[data-mail-suggest-item]").first()
    await expect(item).toBeVisible()
    const row = (await suggest.boundingBox())!
    const face = (await item.locator("[data-mail-avatar]").boundingBox())!
    expect(face.height).toBeGreaterThan(40)
    expect(face.y).toBeGreaterThanOrEqual(row.y)
    const name = (await item.locator("span").last().boundingBox())!
    expect(name.y + name.height).toBeLessThanOrEqual(row.y + row.height + 1)
    await page.screenshot({ path: shot("phone-suggest.png") })
    await suggest.locator("[data-mail-suggest-item='seoyeon@kribb.example']").click()
    await suggest.locator("[data-mail-suggest-item='minsu@ganabio.example']").click()
    await panel.getByLabel("받는 사람", { exact: true }).pressSequentially("hr@partner.example,")
    await expect(panel.locator('[data-mail-field="to"] [data-mail-chip]')).toHaveCount(3)
    await expect(panel.locator("[data-mail-compose-from]")).toHaveText(ADDR)
    await panel.getByLabel("제목", { exact: true }).fill("시트 시험")
    await expect(send).toBeEnabled()
    await page.screenshot({ path: shot("phone-chips.png") })
    // 본문을 쓰면 받는 사람 · 보낸 사람 줄이 한 줄로 접힌다
    await panel.getByLabel("본문", { exact: true }).fill("시트에서 씁니다.")
    await expect(panel.locator("[data-mail-compose-summary]")).toContainText("외 2명")
    await expect(panel.locator("[data-mail-compose-from]")).toHaveCount(0)
    await page.screenshot({ path: shot("phone-collapsed.png") })

    // 닫기 — 묻지 않고 임시보관함에 저장한다
    await close.click()
    await expect(panel).toHaveCount(0)
    await expect(panel.locator("[data-mail-compose-ask]")).toHaveCount(0)
    await expect.poll(() => draftCount(page)).toBe(1)

    // 뒤로 — 닫고 저장한다
    await page.locator("[data-mail-new]").click()
    await expect.poll(async () => Math.round((await panel.boundingBox())!.y)).toBeLessThan(banner + 40)
    await panel.getByLabel("제목", { exact: true }).fill("뒤로 시험")
    await page.goBack()
    await expect(panel).toHaveCount(0)
    await expect.poll(() => draftCount(page)).toBe(2)
    await expect(page).toHaveURL(/\/mail$/)

    // 손잡이를 끌어내리면 닫는다 — 빈 것은 저장하지 않는다
    await page.locator("[data-mail-new]").click()
    await expect.poll(async () => Math.round((await panel.boundingBox())!.y)).toBeLessThan(banner + 40)
    const hb = (await panel.locator("[data-mail-compose-handle]").boundingBox())!
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
    await page.mouse.down()
    for (let i = 1; i <= 10; i++) await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2 + i * 30)
    await page.mouse.up()
    await expect(panel).toHaveCount(0)
    expect(await draftCount(page)).toBe(2)

    // 임시보관함 — 두 통. 지우면 곧바로 빠지고 실행취소가 되살린다
    await page.mouse.move(10, 600)
    await page.locator('[data-mail-folder="drafts"]').click()
    const draftRow = page.locator("[data-mail-draft-row]")
    await expect(draftRow).toHaveCount(2)
    await page.screenshot({ path: shot("phone-drafts.png") })
    await draftRow.filter({ hasText: "뒤로 시험" }).locator("[data-mail-draft-delete]").click()
    await expect(draftRow).toHaveCount(1)
    const toastEl = page.locator("[data-sonner-toast]").filter({ hasText: "임시보관 메시지를 삭제했습니다" })
    await expect(toastEl).toBeVisible()
    await page.screenshot({ path: shot("phone-delete-undo.png") })
    await toastEl.getByRole("button", { name: "실행취소" }).click()
    await expect(draftRow).toHaveCount(2)

    // 다시 열어 이어 쓴다 — 받는 사람 칩 · 본문이 그대로
    await page.mouse.move(10, 600)
    await draftRow.filter({ hasText: "시트 시험" }).locator("button").first().click()
    await expect(panel.getByLabel("본문", { exact: true })).toHaveValue("시트에서 씁니다.")
    await expect(panel.locator("[data-mail-compose-summary]")).toContainText("외 2명")
  } finally {
    await page.request.delete("/api/mail/connect").catch(() => {})
  }
})
