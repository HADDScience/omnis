/**
 * 상위 업무 스레드에 하위 업무(손자까지) 글을 시간순으로 섞는다(2026-12-29) — 규칙은 lib/task-thread-scope.ts.
 * 업무 상세 · 오른쪽 패널 「이 업무」 · 업무방(전체 화면 · 패널) · 글 API 가 같은 모음을 쓴다.
 *
 * 차림
 *   R   공개 상위 — 지시 팀장. 업무방에 글 둘(R1 · R2), 전사방에 옛 글 하나(R0)
 *   ├ C   공개 하위 — 글 C1
 *   │ └ G   공개 손자 — 글 G1
 *   └ H   「참여자만」 하위 — 지시 사원1 · 담당 사원2. 글 H1(팀장은 참여자가 아니다)
 *     └ HG  공개 손자 — 글 HG1. 못 보는 H 를 거쳐 이어지므로 팀장에게 섞지 않는다
 *   인턴 I — R 담당(범위 뿌리 R). 범위 안이어도 H · HG 는 섞지 않는다
 */
import { randomUUID } from "node:crypto"
import { expect, test, type Page } from "@playwright/test"
import { hashSync } from "bcryptjs"
import { PrismaClient } from "../../generated/prisma/client"
import { DEMO_PASSWORD, hideSurveyBanner, login } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
test.skip(!LOCAL_DB, "시험 DB 에 업무 · 글을 만든다 — 로컬 DB 에서만")
test.describe.configure({ mode: "serial" })
test.setTimeout(120_000)

const shots = process.env.E2E_SHOTS
const prisma = LOCAL_DB ? new PrismaClient() : (null as unknown as PrismaClient)
const tag = `상위섞기${Date.now().toString(36)}`
const INTERN = `${tag}인턴`
const ids: Record<string, string> = {}
const text = (k: string) => `${tag} ${k} 글`

test.beforeAll(async () => {
  const [lead, s1, s2] = await Promise.all(
    ["팀장", "사원1", "사원2"].map((name) => prisma.user.findFirstOrThrow({ where: { name }, select: { id: true } })),
  )
  const intern = await prisma.user.create({ data: { name: INTERN, role: "INTERN", position: "인턴", passwordHash: hashSync(DEMO_PASSWORD, 10) } })
  Object.assign(ids, { lead: lead.id, s1: s1.id, s2: s2.id, intern: intern.id })
  const mk = (key: string, data: { parentTaskId?: string; instructorId: string; visibility?: "PUBLIC" | "MEMBERS"; assignees?: string[] }) =>
    prisma.task.create({
      data: {
        name: `${tag} 업무${key}`,
        slug: `${tag}-${key}`.toLowerCase(),
        instructorId: data.instructorId,
        parentTaskId: data.parentTaskId,
        visibility: data.visibility ?? "PUBLIC",
        assignees: { create: (data.assignees ?? []).map((userId) => ({ userId })) },
      },
    })
  const r = await mk("R", { instructorId: lead.id, assignees: [intern.id] })
  const c = await mk("C", { instructorId: s1.id, parentTaskId: r.id })
  const g = await mk("G", { instructorId: s1.id, parentTaskId: c.id })
  const h = await mk("H", { instructorId: s1.id, parentTaskId: r.id, visibility: "MEMBERS", assignees: [s2.id] })
  const hg = await mk("HG", { instructorId: s1.id, parentTaskId: h.id })
  Object.assign(ids, { r: r.id, c: c.id, g: g.id, h: h.id, hg: hg.id })
  await prisma.chatRoom.createMany({ data: [r, c, g, h, hg].map((t) => ({ id: t.id, kind: "TASK" as const, name: t.name })) })
  const t0 = Date.now() - 30 * 60_000
  const post = async (key: string, roomId: string, taskId: string, authorId: string, minutes: number) => {
    const m = await prisma.chatMessage.create({
      data: { id: randomUUID(), roomId, taskId, authorId, threadOnly: true, content: text(key), createdAt: new Date(t0 + minutes * 60_000) },
    })
    ids[key] = m.id
    return m
  }
  await post("R0", "default-room", r.id, lead.id, 0)
  await post("R1", r.id, r.id, lead.id, 1)
  await post("C1", c.id, c.id, s1.id, 2)
  await post("G1", g.id, g.id, s1.id, 3)
  await post("H1", h.id, h.id, s2.id, 4)
  await post("HG1", hg.id, hg.id, s1.id, 5)
  await post("R2", r.id, r.id, lead.id, 6)
})

test.afterAll(async () => {
  const taskIds = ["r", "c", "g", "h", "hg"].map((k) => ids[k]).filter(Boolean)
  await prisma?.chatMessage.deleteMany({ where: { taskId: { in: taskIds } } })
  await prisma?.chatRoom.deleteMany({ where: { id: { in: taskIds } } })
  await prisma?.task.deleteMany({ where: { id: { in: [...taskIds].reverse() } } })
  if (ids.intern) await prisma?.user.delete({ where: { id: ids.intern } }).catch(() => {})
  await prisma?.$disconnect()
})

async function loginAs(page: Page, name: string) {
  await hideSurveyBanner(page)
  await page.addInitScript(() => {
    localStorage.setItem("omnis:nudge-off:install", "1")
    localStorage.setItem("omnis:nudge-off:push", "1")
  })
  await page.goto("/login")
  await page.getByRole("textbox", { name: "이름" }).fill(name)
  await page.getByRole("button", { name: "비밀번호로 로그인" }).click()
  await page.getByRole("textbox", { name: "비밀번호" }).fill(DEMO_PASSWORD)
  await page.getByRole("button", { name: "로그인", exact: true }).click()
  await page.waitForURL("**/chat", { timeout: 20_000 })
}

type Row = { id: string; content: string; taskId?: string | null; thread?: { id: string; name: string } | null }

/** 업무방(loadTaskRoom)과 글 API — 두 길의 글 내용을 순서대로 */
async function threadOf(page: Page, taskId: string) {
  const room = await page.request.get(`/api/chat/task-rooms/${taskId}`)
  expect(room.ok()).toBe(true)
  const roomRows = ((await room.json()) as { messages: Row[] }).messages
  const api = await page.request.get(`/api/chat/messages?roomId=${taskId}`)
  expect(api.ok()).toBe(true)
  const apiRows = (await api.json()) as Row[]
  return { roomRows, apiRows, room: roomRows.map((m) => m.content), api: apiRows.map((m) => m.content) }
}

const ALL_FOR_LEAD = ["R0", "R1", "C1", "G1", "R2"].map(text)

test.describe("권한 — 읽을 수 있는 하위 업무만 섞는다 @tasks @chat", () => {
  test("팀장 — 공개 하위 · 손자는 섞고, 참여자가 아닌 「참여자만」 하위와 그 아래는 섞지 않는다", async ({ page }) => {
    await login(page, "팀장")
    const t = await threadOf(page, ids.r)
    expect(t.room).toEqual(ALL_FOR_LEAD)
    expect(t.api).toEqual(ALL_FOR_LEAD)
    // 하위 글에만 어느 업무 글인지
    const c1 = t.roomRows.find((m) => m.content === text("C1"))
    expect(c1?.thread).toMatchObject({ id: ids.c, name: `${tag} 업무C` })
    expect(t.roomRows.find((m) => m.content === text("R1"))?.thread ?? null).toBeNull()
    expect(t.apiRows.find((m) => m.content === text("G1"))?.thread).toMatchObject({ id: ids.g })

    // 폴링(after) · 바뀐 글(changes) 도 같은 범위 — 하위 글이 새로 오고, 못 보는 하위 글은 오지 않는다
    const r1 = await prisma.chatMessage.findUniqueOrThrow({ where: { id: ids.R1 } })
    const cursor = encodeURIComponent(`${r1.createdAt.toISOString()}|${r1.id}`)
    const next = (await (await page.request.get(`/api/chat/messages?roomId=${ids.r}&after=${cursor}&take=50`)).json()) as Row[]
    expect(next.map((m) => m.content)).toEqual(["C1", "G1", "R2"].map(text))
    // 바뀐 글 — 하위 글을 고치면 상위 스레드 폴링에도 온다. 못 보는 하위 글은 고쳐도 오지 않는다
    const since = new Date(Date.now() - 1000).toISOString()
    await prisma.chatMessage.updateMany({ where: { id: { in: [ids.G1, ids.H1] } }, data: { changedAt: new Date() } })
    const poll = await page.request.get(`/api/chat/messages?roomId=${ids.r}&after=${cursor}&changes=1&changesSince=${encodeURIComponent(since)}`)
    const body = (await poll.json()) as { messages: Row[]; changed: Row[] }
    expect(body.messages.map((m) => m.content)).not.toContain(text("H1"))
    expect(body.changed.map((m) => m.content)).toEqual([text("G1")])

    // 하위 업무 자기 스레드는 그대로 — 상위 글이 섞이지 않는다
    expect((await threadOf(page, ids.c)).room).toEqual(["C1", "G1"].map(text))
    // 하위가 없는 업무는 지금과 같다
    expect((await threadOf(page, ids.g)).room).toEqual([text("G1")])
  })

  test("사원2(「참여자만」 하위의 담당자) — 그 하위와 손자까지 섞인다", async ({ page }) => {
    await login(page, "사원2")
    const t = await threadOf(page, ids.r)
    expect(t.room).toEqual(["R0", "R1", "C1", "G1", "H1", "HG1", "R2"].map(text))
    expect(t.api).toEqual(t.room)
  })

  test("인턴 — 범위 안이어도 참여자가 아닌 「참여자만」 하위와 그 아래는 섞지 않는다", async ({ page }) => {
    await loginAs(page, INTERN)
    const t = await threadOf(page, ids.r)
    expect(t.room).toEqual(ALL_FOR_LEAD)
    expect(t.api).toEqual(ALL_FOR_LEAD)
  })
})

test.describe("화면 — 하위 글 표시 · 답장 @tasks @chat", () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test("업무방 전체 화면 — 하위 글에 업무 이름 표시, 누르면 그 업무로 · 하위 글에 답하면 그 업무에 저장", async ({ page }) => {
    await login(page, "팀장")
    await page.goto(`/chat/task/${ids.r}`)
    const log = page.getByRole("log", { name: "업무 스레드" })
    await expect(log.getByText(text("C1"))).toBeVisible({ timeout: 30_000 })
    await expect(log.getByText(text("H1"))).toHaveCount(0)
    await expect(log.getByText(text("HG1"))).toHaveCount(0)
    const chip = log.locator(`[data-thread-task="${ids.c}"]`)
    await expect(chip).toContainText(`${tag} 업무C`)
    await expect(log.locator(`[data-thread-task="${ids.g}"]`)).toBeVisible()
    // 이 업무 글에는 표시가 없다
    await expect(log.locator(`[data-message-id="${ids.R1}"] [data-thread-task]`)).toHaveCount(0)
    if (shots) await page.screenshot({ path: `${shots}/parent-thread-room-1440.png` })

    // 하위 글(C1)에 답장 → C 에 저장, 상위 스레드에는 C 글로 섞여 보인다
    const row = log.locator(`[data-message-id="${ids.C1}"]`)
    await row.hover()
    await row.getByRole("button", { name: "답장" }).click()
    const reply = `${tag} C1 에 단 답장`
    const box = page.getByPlaceholder("답장 · @ 사람 · # 업무")
    await box.fill(reply)
    await box.press("Enter")
    await expect.poll(async () => (await prisma.chatMessage.findFirst({ where: { content: reply }, select: { taskId: true, replyToId: true } })), { timeout: 30_000 })
      .toEqual({ taskId: ids.c, replyToId: ids.C1 })
    await expect(log.locator("[data-message-id]").filter({ hasText: reply }).locator(`[data-thread-task="${ids.c}"]`)).toBeVisible({ timeout: 30_000 })

    // 상위 스레드에서 그냥 쓴 글은 상위 업무에
    const own = `${tag} 상위에 쓴 글`
    await box.fill(own)
    await box.press("Enter")
    await expect.poll(async () => (await prisma.chatMessage.findFirst({ where: { content: own }, select: { taskId: true } }))?.taskId, { timeout: 30_000 }).toBe(ids.r)

    // 표시를 누르면 그 업무로 — 답장으로 C 표시가 하나 더 생겼으니 C1 줄의 것을 누른다
    await log.locator(`[data-message-id="${ids.C1}"] [data-thread-task="${ids.c}"]`).click()
    await page.waitForURL(`**/tasks/${ids.c}`, { timeout: 30_000 })
  })

  test("오른쪽 패널 업무방 — 같은 섞인 스레드", async ({ page }) => {
    await login(page, "팀장")
    await page.goto(`/calendar?taskId=${ids.r}`)
    const panel = page.locator('aside[aria-label="대화 패널"]')
    await expect(panel).toHaveAttribute("aria-hidden", "false", { timeout: 30_000 })
    const log = panel.getByRole("log", { name: "업무 스레드" })
    await expect(log.getByText(text("G1"))).toBeVisible({ timeout: 30_000 })
    await expect(log.locator(`[data-thread-task="${ids.g}"]`)).toBeVisible()
    await expect(log.getByText(text("H1"))).toHaveCount(0)
    if (shots) await page.screenshot({ path: `${shots}/parent-thread-panel-1440.png` })
  })

  test("업무 상세 — 패널 「이 업무」 스레드에 섞이고, 카드 본문은 이 업무 글만", async ({ page }) => {
    await login(page, "팀장")
    await page.goto(`/tasks/${ids.r}`)
    const dock = page.getByRole("button", { name: /^대화 패널 열기/ })
    await dock.waitFor({ timeout: 30_000 })
    await expect.poll(() => dock.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps"))), { timeout: 30_000 }).toBe(true)
    await dock.click()
    const panel = page.locator('aside[aria-label="대화 패널"]')
    const tab = panel.getByRole("button", { name: /이 업무/ }).or(panel.getByRole("tab", { name: /이 업무/ }))
    if (await tab.count()) await tab.first().click()
    const log = panel.getByRole("log", { name: "업무 스레드" })
    // 앞 시험의 답장이 C1 을 인용한다 — 본문만 정확히
    await expect(log.getByText(text("C1"), { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect(log.locator(`[data-message-id="${ids.C1}"] [data-thread-task="${ids.c}"]`)).toBeVisible()
    await expect(log.getByText(text("HG1"))).toHaveCount(0)
  })
})

test.describe("폰 — 업무방 @tasks @chat @mobile", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test("하위 글 표시가 칸 안에", async ({ page }) => {
    await login(page, "팀장")
    await page.goto(`/chat/task/${ids.r}`)
    const log = page.getByRole("log", { name: "업무 스레드" })
    const chip = log.locator(`[data-thread-task="${ids.c}"]`)
    await expect(chip).toBeVisible({ timeout: 30_000 })
    const box = await chip.boundingBox()
    expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true)
    if (shots) await page.screenshot({ path: `${shots}/parent-thread-mobile-390.png` })
  })
})
