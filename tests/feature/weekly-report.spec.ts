/**
 * 주간보고 시트(2026-12-31, components/chat/weekly-report-sheet.tsx · app/api/reports/weekly/form) — 회의록처럼 한 단계씩 쓰고,
 * 내면 연 자리에 카드 한 장과 그 사람 그 주의 보고서 한 건이 남는다. 주 계산 · 양식 규칙의 단위 시험은 lib/weekly-report-*.test.ts.
 * 지키는 것: 같은 주를 다시 내면 고친 것이 되고, 남의 보고서는 화면 · API · MCP 어디로도 보이지 않는다(카드가 올라간 방은 예외).
 * E2E_SHOTS_DIR 를 주면 PC · 폰 단계별 화면을 거기에 남긴다(보고용).
 */
import { createHash, randomBytes, randomUUID } from "node:crypto"
import path from "node:path"
import { hashSync } from "bcryptjs"
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { ONBOARDING_VERSION } from "../../lib/onboarding-version"
import { shiftWeek, thisWeek, weekLabel } from "../../lib/weekly-report-week"
import { DEMO_PASSWORD, hideSurveyBanner, login, type DemoUser } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
test.skip(!LOCAL_DB, "시험 DB 를 직접 본다")
test.skip(!process.env.E2E_FAKE_NAS_URL, "가짜 NAS 가 없다(E2E_FAKE_NAS_URL) — 시험 빌드가 아니면 메뉴가 없다")

const prisma = LOCAL_DB ? new PrismaClient() : (null as unknown as PrismaClient)
const SHOTS = process.env.E2E_SHOTS_DIR
const shot = async (page: Page, name: string) => {
  const body = await page.screenshot({ animations: "disabled", ...(SHOTS ? { path: path.join(SHOTS, name) } : {}) })
  await test.info().attach(name, { body, contentType: "image/png" })
}
const png = (name: string) => ({ name, mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64") })

const stamp = Date.now().toString(36)
const TAG = `ZQ주간${stamp}`
const WRITER: DemoUser = "사원1"
const MATE: DemoUser = "사원2"
const OUTSIDER: DemoUser = "사원3"
const WEEK = thisWeek()
const groupId = randomUUID()
const ids: Record<string, string> = {}

const openSteps = (sheet: Locator) => sheet.locator("[data-weekly-step]").evaluateAll((els) => els.map((e) => e.getAttribute("data-weekly-step")))
const step = (sheet: Locator, n: number | "preview") => sheet.locator(`[data-weekly-step="${n}"]`)
const next = (sheet: Locator, n: number) => step(sheet, n).locator("[data-step-next]")
const folded = (sheet: Locator, n: number) => sheet.locator(`[data-step-folded="${n}"]`)
/** 켜져 있는 금주 업무 이름 — 끄면 목록이 줄어드니 먼저 모은다 */
const picked = (sheet: Locator) => sheet.locator('[data-weekly-row][aria-pressed="true"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-weekly-row") ?? ""))
const reportOf = (ownerId: string) => prisma.weeklyReport.findUnique({ where: { ownerId_isoWeek: { ownerId, isoWeek: WEEK.isoWeek } } })
const cardsIn = (roomId: string, authorId: string) => prisma.chatMessage.findMany({ where: { roomId, authorId, deletedAt: null, sourceId: { startsWith: "weekly-report:" } } })

async function openWeekly(page: Page) {
  const plus = page.locator('[data-composer-pill] button[aria-label="추가"]').first()
  if ((page.viewportSize()?.width ?? 1440) < 768) {
    await plus.tap()
    await page.locator("[data-composer-plus-sheet]").getByRole("button", { name: "주간보고" }).tap()
  } else {
    await plus.click()
    await page.getByRole("menuitem", { name: "주간보고" }).click()
  }
  const sheet = page.locator("[data-weekly-sheet]")
  await expect(sheet).toBeVisible()
  await expect(sheet.locator("[data-weekly-step]").first()).toBeVisible({ timeout: 20_000 })
  return sheet
}
async function goRoom(page: Page, url: string) {
  await page.goto(url)
  await page.locator("[data-composer-pill] textarea").first().waitFor({ timeout: 30_000 })
}
async function makeTask(key: string, name: string, owners: string[], extra: { visibility?: "MEMBERS"; deadline?: Date } = {}) {
  const t = await prisma.task.create({
    data: { name: `${TAG} ${name}`, slug: `${TAG}-${key}`.toLowerCase(), instructorId: ids.lead, assignees: { create: owners.map((userId) => ({ userId })) }, ...extra },
  })
  ids[key] = t.id
}
const friday = () => new Date(`${WEEK.friday}T18:00:00+09:00`)
const form = (name: string, remarks = "") => ({ items: [{ name, status: "done", note: "" }], next: [], remarks })

test.describe("주간보고 시트 @reports", () => {
  test.describe.configure({ mode: "serial" })
  test.setTimeout(120_000)

  test.beforeAll(async () => {
    for (const [key, name] of [["lead", "팀장"], ["writer", WRITER], ["mate", MATE], ["outsider", OUTSIDER]] as const)
      ids[key] = (await prisma.user.findFirstOrThrow({ where: { name } })).id
    await prisma.weeklyReport.deleteMany({ where: { ownerId: { in: [ids.writer, ids.mate, ids.outsider] }, isoWeek: WEEK.isoWeek } })
    await makeTask("column", "칼럼 초안", [ids.writer])
    await makeTask("secret", "참여자만 업무", [ids.writer], { visibility: "MEMBERS" })
    await makeTask("other", "남의 업무", [ids.mate])
    await makeTask("solo", "주간 업무 보고", [ids.writer], { deadline: friday() })
    await makeTask("shared", "공동 주간 업무 보고", [ids.writer, ids.mate], { deadline: friday() })
    await prisma.chatRoom.create({ data: { id: groupId, name: `${TAG} 방`, kind: "GROUP", createdById: ids.writer, lastMessageAt: new Date(), members: { create: [{ userId: ids.writer }, { userId: ids.mate }] } } })
    await prisma.chatMessage.create({ data: { roomId: groupId, authorId: ids.mate, content: "이번 주 보고 부탁해요" } })
  })
  test.afterAll(async () => {
    await prisma.task.updateMany({ where: { name: { startsWith: TAG } }, data: { archived: true } })
    await prisma.$disconnect()
  })

  test("단톡방 — 한 단계씩 써서 내면 카드 한 장과 보고서 한 건, 쓰다 닫아도 남는다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await login(page, WRITER)
    await goRoom(page, `/chat/${groupId}`)
    let sheet = await openWeekly(page)

    // ① 내가 맡은 업무만 미리 들어 있고, 「참여자만」 업무는 꺼져 있다. 주간보고 업무 자신은 없다
    await expect.poll(() => openSteps(sheet)).toEqual(["1"])
    await expect(sheet.locator(`[data-weekly-week="${WEEK.isoWeek}"]`)).toHaveAttribute("aria-pressed", "true")
    await expect(sheet.locator(`[data-weekly-week="${WEEK.isoWeek}"]`)).toContainText(weekLabel(WEEK))
    await expect(sheet.locator(`[data-weekly-row="${TAG} 칼럼 초안"]`)).toHaveAttribute("aria-pressed", "true")
    await expect(sheet.locator(`[data-weekly-row="${TAG} 참여자만 업무"]`)).toHaveAttribute("aria-pressed", "false")
    await expect(sheet.locator(`[data-weekly-row="${TAG} 남의 업무"]`)).toHaveCount(0)
    await expect(sheet.locator(`[data-weekly-row="${TAG} 주간 업무 보고"]`)).toHaveCount(0)
    // 시드 업무는 뺀다 — 이 시험이 만든 업무만 남긴다
    for (const name of await picked(sheet)) if (!name.startsWith(TAG)) await sheet.locator(`[data-weekly-row="${name}"]`).click()
    await sheet.getByLabel("더할 업무").fill("시장 조사")
    await sheet.getByRole("button", { name: "업무 더하기" }).click()
    await expect(sheet.locator('[data-weekly-row="시장 조사"]')).toHaveAttribute("aria-pressed", "true")
    await shot(page, "pc-1-items.png")
    await next(sheet, 1).click()

    // ② 상태를 다 고르기 전에는 넘어가지 못한다
    await expect.poll(() => openSteps(sheet)).toEqual(["2"])
    await expect(folded(sheet, 1)).toContainText("외 1건")
    await expect(next(sheet, 2)).toBeDisabled()
    await sheet.locator('[data-weekly-item="시장 조사"] [data-weekly-status="done"]').click()
    await sheet.getByLabel("업무 1 한 일").fill("초안 두 편을 썼습니다")
    await shot(page, "pc-2-status.png")

    // 쓰다가 닫았다 다시 열어도 그 단계 그대로
    await sheet.getByRole("button", { name: "닫기" }).first().click()
    await expect(sheet).toHaveCount(0)
    await page.reload()
    await page.locator("[data-composer-pill] textarea").first().waitFor({ timeout: 30_000 })
    sheet = await openWeekly(page)
    await expect.poll(() => openSteps(sheet)).toEqual(["2"])
    await expect(sheet.getByLabel("업무 1 한 일")).toHaveValue("초안 두 편을 썼습니다")
    await next(sheet, 2).click()

    // ③ 끝나지 않은 업무만 미리 들어 있다
    await expect.poll(() => openSteps(sheet)).toEqual(["3"])
    await expect(sheet.getByLabel("차주 업무 1", { exact: true })).toHaveValue(`${TAG} 칼럼 초안`)
    const plans = await sheet.locator("[data-weekly-plan] input[placeholder='업무명']").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))
    expect(plans).not.toContain("시장 조사")
    await sheet.getByLabel("차주 업무 1 예상 일정").fill("수요일까지")
    await shot(page, "pc-3-next.png")
    await next(sheet, 3).click()

    await expect.poll(() => openSteps(sheet)).toEqual(["4"])
    await sheet.locator("[data-weekly-photo-input]").setInputFiles(png("현장.png"))
    await expect(sheet.locator('[data-weekly-file="현장.png"]')).toBeVisible({ timeout: 20_000 })
    await shot(page, "pc-4-files.png")
    await next(sheet, 4).click()
    await expect.poll(() => openSteps(sheet)).toEqual(["5"])
    await sheet.getByLabel("특이사항 · 건의사항").fill("장비 예약이 필요합니다")
    await shot(page, "pc-5-remarks.png")
    await next(sheet, 5).click()
    await expect(sheet.locator("[data-weekly-preview]")).toContainText("수요일까지")
    await shot(page, "pc-6-preview.png")
    await sheet.locator("[data-weekly-post]").click()
    await expect(sheet).toHaveCount(0, { timeout: 20_000 })

    // 카드 — 접힌 채로 뜨고 누르면 전문
    const card = page.locator("[data-weekly-card]").first()
    await expect(card).toBeVisible({ timeout: 20_000 })
    await expect(card).toContainText(weekLabel(WEEK))
    await expect(card.locator("[data-weekly-full]")).toHaveCount(0)
    await shot(page, "pc-7-card.png")
    await card.locator("[data-weekly-card-toggle]").click()
    await expect(card.locator("[data-weekly-full]")).toContainText("장비 예약이 필요합니다")
    await shot(page, "pc-8-card-open.png")

    const report = await reportOf(ids.writer)
    expect(report?.status).toBe("제출 완료")
    const posts = await cardsIn(groupId, ids.writer)
    expect(posts).toHaveLength(1)
    expect(await prisma.file.count({ where: { messageId: posts[0].id } })).toBe(1)
  })

  test("같은 주를 같은 방에서 다시 내면 글도 보고서도 늘지 않고 고쳐지고, 예전 본문은 남는다", async ({ page }) => {
    const before = await reportOf(ids.writer)
    // 예전 길(AI 초안)로 써 둔 본문이 있던 사람
    await prisma.weeklyReport.update({ where: { id: before!.id }, data: { content: { ...(before!.content as object), markdown: "예전 본문" } } })
    await login(page, WRITER)
    await goRoom(page, `/chat/${groupId}`)
    const card = page.locator("[data-weekly-card]").first()
    await card.getByRole("button", { name: "고치기" }).click()
    const sheet = page.locator("[data-weekly-sheet]")
    await expect(sheet.locator("[data-weekly-preview]")).toBeVisible({ timeout: 20_000 })
    await folded(sheet, 5).click()
    await sheet.getByLabel("특이사항 · 건의사항").fill("장비 예약을 마쳤습니다")
    await next(sheet, 5).click()
    await sheet.getByRole("button", { name: "다시 내기" }).click()
    await expect(sheet).toHaveCount(0, { timeout: 20_000 })
    await card.locator("[data-weekly-card-toggle]").click()
    await expect(card).toContainText("장비 예약을 마쳤습니다", { timeout: 20_000 })

    const posts = await cardsIn(groupId, ids.writer)
    expect(posts).toHaveLength(1)
    expect(await prisma.file.count({ where: { messageId: posts[0].id } })).toBe(1)
    expect(await prisma.weeklyReport.count({ where: { ownerId: ids.writer, isoWeek: WEEK.isoWeek } })).toBe(1)
    expect((await reportOf(ids.writer))!.content).toMatchObject({ markdown: "예전 본문", form: { remarks: "장비 예약을 마쳤습니다" } })

    // 보고서 화면에 양식과 예전 본문이 함께 보인다
    await page.goto(`/reports/${before!.id}`)
    await expect(page.locator("[data-weekly-full]")).toContainText("장비 예약을 마쳤습니다", { timeout: 20_000 })
    await expect(page.getByText("예전 본문")).toBeVisible()
    await shot(page, "pc-9-report.png")
    // 카드 글은 일반 글 고치기로 바꿀 수 없다
    expect((await page.request.patch(`/api/chat/messages/${posts[0].id}`, { data: { content: "바꾼 글" } })).ok()).toBe(false)
  })

  test("업무방 — 혼자 맡은 주간보고 업무는 내면 완료, 여럿이면 그대로. 버튼은 주간보고 업무에만", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await login(page, WRITER)
    await page.goto(`/tasks/${ids.column}`)
    await expect(page.getByText(`${TAG} 칼럼 초안`).filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 })
    await expect(page.locator("[data-weekly-write]")).toHaveCount(0)

    await page.goto(`/tasks/${ids.solo}`)
    const write = page.locator("[data-weekly-write]").filter({ visible: true }).first()
    await write.waitFor({ timeout: 30_000 })
    await shot(page, "pc-10-task-button.png")
    const sheet = page.locator("[data-weekly-sheet]")
    // hydration 전에 누르면 아무 일도 없다 — 열릴 때까지 누른다
    await expect(async () => {
      if ((await sheet.count()) === 0) await write.click()
      await expect(sheet).toBeVisible({ timeout: 2_000 })
    }).toPass({ timeout: 20_000 })
    // 이미 쓴 이번 주 양식이 그대로 열린다
    await sheet.locator("[data-weekly-post]").click({ timeout: 20_000 })
    await expect(sheet).toHaveCount(0, { timeout: 20_000 })
    await expect.poll(async () => (await prisma.task.findUniqueOrThrow({ where: { id: ids.solo } })).status, { timeout: 10_000 }).toBe("DONE")
    // 카드는 그 업무방에 있다
    await page.goto(`/chat/task/${ids.solo}`)
    await expect(page.locator("[data-weekly-card]").filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 })
    await expect(page.locator("[data-weekly-thread-bar]").filter({ visible: true }).first()).toBeVisible()
    await shot(page, "pc-11-task-done.png")
    expect(await prisma.chatMessage.count({ where: { taskId: ids.solo, sourceId: { startsWith: "weekly-report:" }, deletedAt: null } })).toBe(1)

    const shared = await page.request.post("/api/reports/weekly/form", { data: { week: WEEK.isoWeek, roomId: ids.shared, taskId: ids.shared, form: form("공동 업무") } })
    expect(shared.ok(), await shared.text()).toBe(true)
    expect((await shared.json()).taskDone).toBe(false)
    expect((await prisma.task.findUniqueOrThrow({ where: { id: ids.shared } })).status).not.toBe("DONE")
    // 주간보고가 아닌 업무에서 내도 그 업무를 끝내지 않는다
    const other = await page.request.post("/api/reports/weekly/form", { data: { week: WEEK.isoWeek, roomId: ids.column, taskId: ids.column, form: form("칼럼") } })
    expect((await other.json()).taskDone).toBe(false)
  })

  test("남의 보고서 — 화면 · API · MCP 로 보이지 않고, 들지 않은 방에는 올릴 수 없다", async ({ page }) => {
    const report = (await reportOf(ids.writer))!
    await login(page, OUTSIDER)
    const list = await page.request.get("/api/reports/weekly")
    expect(await list.text()).not.toContain(report.id)
    expect(await (await page.request.get(`/reports/${report.id}`)).text()).not.toContain("칼럼 초안")
    const target = { week: WEEK.isoWeek, form: form("몰래") }
    expect((await page.request.post("/api/reports/weekly/form", { data: { ...target, roomId: groupId } })).status()).toBe(404)
    expect((await page.request.post("/api/reports/weekly/form", { data: { ...target, taskId: ids.secret, roomId: ids.secret } })).status()).toBe(404)
    expect((await page.request.get(`/api/reports/weekly/form?roomId=${groupId}`)).status()).toBe(404)
    // 다음 주 · 없는 주 · 남이 올린 첨부
    expect((await page.request.post("/api/reports/weekly/form", { data: { ...target, week: shiftWeek(WEEK, 1).isoWeek } })).status()).toBe(400)
    expect((await page.request.post("/api/reports/weekly/form", { data: { ...target, week: "2025-W53" } })).status()).toBe(400)
    const foreign = await prisma.file.findFirstOrThrow({ where: { message: { roomId: groupId } } })
    expect((await page.request.post("/api/reports/weekly/form", { data: { ...target, roomId: "default-room", fileIds: [foreign.id] } })).status()).toBe(409)
    expect(await reportOf(ids.outsider)).toBeNull()

    // MCP — 같은 양식을 쓰고 읽되 자기 것만
    const tokens: Record<string, string> = {}
    for (const who of ["mate", "outsider"]) {
      const token = `hadd_${randomBytes(24).toString("hex")}`
      await prisma.$executeRaw`INSERT INTO ip.mcp_tokens (user_id, name, token_hash, prefix) VALUES (${ids[who]}, ${TAG}, ${createHash("sha256").update(token).digest("hex")}, ${token.slice(0, 12)})`
      tokens[who] = token
    }
    const mcp = async (request: APIRequestContext, who: string, name: string, args: Record<string, unknown>) => {
      const res = await request.post("/api/ip-mcp", { headers: { authorization: `Bearer ${tokens[who]}` }, data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } })
      const body = (await res.json()) as { result?: { content?: { text: string }[]; isError?: boolean } }
      return { text: body.result?.content?.map((c) => c.text).join("\n") ?? JSON.stringify(body), isError: body.result?.isError ?? false }
    }
    const wrote = await mcp(page.request, "mate", "write_weekly_report", { items: [{ name: `${TAG} MCP 업무`, status: "doing", note: "MCP 로 씀" }], remarks: "없음" })
    expect(wrote.isError, wrote.text).toBe(false)
    expect((await mcp(page.request, "mate", "list_weekly_reports", {})).text).toContain(`${TAG} MCP 업무`)
    const others = (await mcp(page.request, "outsider", "list_weekly_reports", {})).text
    expect(others).not.toContain(TAG)
  })

  test("인턴 — 맡은 업무로 자기 보고서를 쓰고, 남의 보고서 · 범위 밖 업무에는 닿지 못한다", async ({ browser }) => {
    const name = `${TAG}인턴`
    const intern = await prisma.user.create({
      data: { name, role: "INTERN", position: "인턴", passwordHash: hashSync(DEMO_PASSWORD, 10), onboardingCompletedAt: new Date(), onboardingVersion: ONBOARDING_VERSION, onboardingVideoSeenAt: new Date() },
    })
    await makeTask("internWeekly", "인턴 주간 업무 보고", [intern.id], { deadline: friday() })
    await makeTask("internWork", "인턴 자료 정리", [intern.id])
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage()
    await hideSurveyBanner(page)
    await page.goto("/login")
    await page.getByRole("textbox", { name: "이름" }).fill(name)
    await page.getByRole("button", { name: "비밀번호로 로그인" }).click()
    await page.getByRole("textbox", { name: "비밀번호" }).fill(DEMO_PASSWORD)
    await page.getByRole("button", { name: "로그인", exact: true }).click()
    await page.waitForURL("**/chat", { timeout: 20_000 })

    const got = await page.request.get(`/api/reports/weekly/form?roomId=${ids.internWeekly}&taskId=${ids.internWeekly}`)
    expect(got.status()).toBe(200)
    const prefill = (await got.json()) as { items: { name: string }[]; saved: unknown }
    expect(prefill.items.map((t) => t.name)).toEqual([`${TAG} 인턴 자료 정리`])
    expect(prefill.saved).toBeNull()
    expect((await page.request.get(`/api/reports/weekly/form?roomId=${ids.column}&taskId=${ids.column}`)).status()).toBe(404)
    expect((await page.request.post("/api/reports/weekly/form", { data: { week: WEEK.isoWeek, roomId: "default-room", form: form("전사방") } })).status()).toBe(404)
    expect(await prisma.weeklyReport.count({ where: { ownerId: intern.id } })).toBe(0)

    // 업무 상세의 버튼 → 시트 → 제출 → 업무 완료
    await page.goto(`/tasks/${ids.internWeekly}`)
    const write = page.locator("[data-weekly-write]").filter({ visible: true }).first()
    await write.waitFor({ timeout: 30_000 })
    const sheet = page.locator("[data-weekly-sheet]")
    await expect(async () => {
      if ((await sheet.count()) === 0) await write.click()
      await expect(sheet).toBeVisible({ timeout: 2_000 })
    }).toPass({ timeout: 20_000 })
    await next(sheet, 1).click({ timeout: 20_000 })
    await sheet.locator('[data-weekly-status="done"]').first().click()
    await next(sheet, 2).click()
    for (const n of [3, 4, 5]) {
      await expect.poll(() => openSteps(sheet)).toEqual([String(n)])
      await sheet.locator("[data-step-skip]").click()
    }
    await sheet.locator("[data-weekly-post]").click()
    await expect(sheet).toHaveCount(0, { timeout: 20_000 })
    await expect.poll(async () => (await prisma.task.findUniqueOrThrow({ where: { id: ids.internWeekly } })).status, { timeout: 10_000 }).toBe("DONE")

    // 보고서 화면 — 자기 것만, 지우기 없음
    const mine = (await reportOf(intern.id))!
    const theirs = (await reportOf(ids.writer))!
    await page.goto("/reports")
    await expect(page.getByText(mine.title).first()).toBeVisible({ timeout: 20_000 })
    await expect(page.getByRole("button", { name: "보고서 삭제" })).toHaveCount(0)
    const html = await (await page.request.get("/reports")).text()
    expect(html).not.toContain(theirs.id)
    expect(await (await page.request.get(`/reports/${theirs.id}`)).text()).not.toContain("칼럼 초안")
    expect((await page.request.delete(`/api/reports/weekly?id=${mine.id}`)).ok()).toBe(false)
    await page.context().close()
  })
})

test.describe("주간보고 — 폰 @reports", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  test("폰 · 다크 — ＋ 시트에서 열어 끝까지 내고, 화면이 옆으로 넘치지 않는다", async ({ page }) => {
    test.setTimeout(120_000)
    const owner = await prisma.user.findFirstOrThrow({ where: { name: "부팀장" } })
    await prisma.weeklyReport.deleteMany({ where: { ownerId: owner.id, isoWeek: WEEK.isoWeek } })
    await page.addInitScript(() => localStorage.setItem("theme", "dark"))
    await login(page, "부팀장")
    await goRoom(page, "/chat/default-room")
    const sheet = await openWeekly(page)
    for (const name of await picked(sheet)) await sheet.locator(`[data-weekly-row="${name}"]`).tap()
    for (const name of ["거래처 견적 정리", "장비 점검"]) {
      await sheet.getByLabel("더할 업무").fill(name)
      await sheet.getByRole("button", { name: "업무 더하기" }).tap()
    }
    await shot(page, "phone-dark-1-items.png")
    await next(sheet, 1).tap()
    await sheet.locator('[data-weekly-item="거래처 견적 정리"] [data-weekly-status="doing"]').tap()
    await sheet.locator('[data-weekly-item="장비 점검"] [data-weekly-status="hold"]').tap()
    await shot(page, "phone-dark-2-status.png")
    await next(sheet, 2).tap()
    await expect(sheet.getByLabel("차주 업무 1", { exact: true })).toHaveValue("거래처 견적 정리")
    await shot(page, "phone-dark-3-next.png")
    await next(sheet, 3).tap()
    await shot(page, "phone-dark-4-files.png")
    await sheet.locator("[data-step-skip]").tap()
    await shot(page, "phone-dark-5-remarks.png")
    await sheet.locator("[data-step-skip]").tap()
    await expect(sheet.locator("[data-weekly-preview]")).toContainText("보류")
    await shot(page, "phone-dark-6-preview.png")
    await sheet.locator("[data-weekly-post]").tap()
    await expect(sheet).toHaveCount(0, { timeout: 20_000 })
    const card = page.locator("[data-weekly-card]").last()
    await expect(card).toBeVisible({ timeout: 20_000 })
    await card.scrollIntoViewIfNeeded()
    await shot(page, "phone-dark-7-card.png")
    await card.locator("[data-weekly-card-toggle]").tap()
    await expect(card.locator("[data-weekly-full]")).toBeVisible()
    await shot(page, "phone-dark-8-card-open.png")
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
})
