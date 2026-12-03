/**
 * 옴니스 방 입력 큐 — 답하는 중에 보낸 글은 쌓였다가, 턴이 끝나면 한 실행으로 묶여 간다.
 * 시험 모델(OMNIS_AGENT_FAKE=1)의 [[wait ms]] 로 「답하는 중」 을 만든다. 시험 DB 를 직접 읽으므로 로컬 DB 에서만 돈다.
 * 규칙의 단위 시험: lib/agent/queue-rules.test.ts. QUEUE_SHOTS 에 절대 경로를 주면 화면을 남긴다.
 */
import { randomUUID } from "node:crypto"
import { expect, test, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login, type DemoUser } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
test.skip(!LOCAL_DB, "시험 DB 를 직접 읽고 쓴다")
const prisma = LOCAL_DB ? new PrismaClient() : (null as unknown as PrismaClient)
const shots = process.env.QUEUE_SHOTS

const box = (page: Page) => page.locator("section [data-composer-pill] textarea").first()
const queue = (page: Page) => page.locator("[data-omnis-queue] [data-queue-item]")

async function newRoom(user: DemoUser) {
  const me = await prisma.user.findFirstOrThrow({ where: { name: user }, select: { id: true } })
  // 앞 시험의 실행이 남아 있으면 큐가 기다린다 — 이 사람 것만 정리한다
  await prisma.agentRun.updateMany({ where: { userId: me.id, status: "RUNNING" }, data: { status: "DONE" } })
  const room = await prisma.chatRoom.create({ data: { name: `큐 ${Date.now()}`, kind: "OMNIS_DM", createdById: me.id, members: { create: [{ userId: me.id }] } } })
  return { roomId: room.id, userId: me.id }
}

async function open(page: Page, roomId: string) {
  await page.goto(`/chat/${roomId}`)
  await expect.poll(() => box(page).evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps"))), { timeout: 30_000 }).toBe(true)
}

async function send(page: Page, text: string) {
  await box(page).fill(text)
  await page.locator("section [data-composer-pill]").getByRole("button", { name: "보내기" }).first().click()
}

const mine = (roomId: string, userId: string) =>
  prisma.chatMessage.findMany({ where: { roomId, authorId: userId }, orderBy: { createdAt: "asc" }, select: { id: true, content: true } })
const runs = (roomId: string) => prisma.agentRun.findMany({ where: { roomId }, orderBy: { createdAt: "asc" } })

test.describe("옴니스 방 입력 큐 @chat", () => {
  test.describe.configure({ mode: "serial" })
  test.setTimeout(120_000)
  test.afterAll(async () => {
    await prisma?.$disconnect()
  })

  // 지키는 것: 답하는 중에 보낸 글 셋은 순서대로 쌓여 고치고 지울 수 있고, 턴이 끝나면 한 번의 실행으로 함께 간다
  test("글 3개 → 턴 끝 → 한 번의 실행에 3개", async ({ page }) => {
    await login(page, "사원1")
    const { roomId, userId } = await newRoom("사원1")
    await open(page, roomId)
    await send(page, "첫 질문이에요 [[wait 14000]]")
    await expect(page.locator("[data-agent-stop]").first()).toBeVisible({ timeout: 20_000 })
    await expect(box(page)).toHaveAttribute("placeholder", "옴니스에게 물어보세요")
    for (const t of ["큐 하나", "큐 둘", "지울 글", "큐 셋"]) await send(page, t)
    await expect(queue(page)).toHaveCount(4)
    await expect(page.locator('[data-queue-item="saving"]')).toHaveCount(0)
    // 쓴 글이 있으면 멈춤과 보내기가 함께 있다
    await box(page).fill("쓰는 중인 글")
    await expect(page.locator("section [data-agent-stop]").first()).toBeVisible()
    await expect(page.locator("section [data-composer-pill]").getByRole("button", { name: "보내기" }).first()).toBeVisible()
    if (shots) await page.screenshot({ path: `${shots}/pc.png` })
    await queue(page).filter({ hasText: "지울 글" }).getByRole("button", { name: "보낼 글 지우기" }).click()
    await expect(queue(page)).toHaveCount(3)
    await queue(page).filter({ hasText: "큐 둘" }).getByRole("button", { name: "보낼 글 고치기" }).click()
    await page.getByRole("textbox", { name: "보낼 글 고치기" }).fill("큐 둘 고침")
    await page.getByRole("button", { name: "고친 글 저장" }).click()
    await expect(queue(page).filter({ hasText: "큐 둘 고침" })).toHaveCount(1)

    // 새로고침해도 남는다
    await page.reload()
    await expect(queue(page)).toHaveCount(3)

    await expect.poll(async () => (await runs(roomId)).map((r) => r.status), { timeout: 60_000 }).toEqual(["DONE", "DONE"])
    expect((await mine(roomId, userId)).map((m) => m.content)).toEqual(["첫 질문이에요 [[wait 14000]]", "큐 하나", "큐 둘 고침", "큐 셋"])
    const second = (await runs(roomId))[1]
    const asked = (second.messages as { role: string; content: unknown }[]).filter((m) => m.role === "user").at(-1)
    expect(JSON.stringify(asked)).toContain("큐 하나\\n\\n큐 둘 고침\\n\\n큐 셋")
    await expect(queue(page)).toHaveCount(0)
    await expect(page.getByRole("log", { name: "옴니스와의 대화" }).getByText("큐 셋", { exact: true })).toBeVisible({ timeout: 15_000 })
  })

  // 지키는 것: 같은 글을 동시에 두 번 보내도 한 번만 들어간다
  test("두 번 보내기 — 한 번만", async ({ page }) => {
    await login(page, "사원1")
    const { roomId, userId } = await newRoom("사원1")
    const post = (path: string, data: object) => page.request.post(`/api/agent/rooms/${roomId}${path}`, { data })
    const running = await prisma.agentRun.create({ data: { roomId, userId, questionMessageId: "x", status: "RUNNING", model: "openai:test", messages: [] } })
    const clientId = randomUUID()
    const res = await Promise.all([1, 2, 3].map(() => post("/queue", { content: "같은 글", clientId })))
    expect(res.map((r) => r.status())).toEqual([202, 202, 202])
    expect(await prisma.agentQueueItem.count({ where: { clientId } })).toBe(1)
    // 남의 글은 고치거나 지울 수 없다 · 바로 묻기도 거절 대신 큐로
    expect((await post("", { content: "바로 묻기", clientId: randomUUID() })).status()).toBe(202)
    await prisma.agentRun.update({ where: { id: running.id }, data: { status: "DONE" } })
    // 큐를 동시에 여러 번 읽어도(두 기기) 한 실행만 열린다
    await Promise.all([1, 2, 3, 4].map(() => page.request.get(`/api/agent/rooms/${roomId}/queue`)))
    await expect.poll(async () => (await runs(roomId)).map((r) => r.status), { timeout: 60_000 }).toEqual(["DONE", "DONE"])
    expect((await mine(roomId, userId)).map((m) => m.content)).toEqual(["같은 글", "바로 묻기"])
    await post("/queue", { content: "같은 글", clientId })
    expect(await mine(roomId, userId)).toHaveLength(2)
  })

  // 지키는 것: 승인을 기다리는 동안 큐는 가지 않고, 큐 때문에 확인 카드가 버려지거나 「네」 로 승인되지 않는다
  test("승인 대기 — 카드가 남고 큐는 기다린다", async ({ page }) => {
    await login(page, "사원1")
    const { roomId, userId } = await newRoom("사원1")
    const run = await prisma.agentRun.create({ data: { roomId, userId, questionMessageId: "x", status: "RUNNING", model: "openai:test", messages: [] } })
    await page.request.post(`/api/agent/rooms/${roomId}/queue`, { data: { content: "네, 진행해 줘", clientId: randomUUID() } })
    const step = await prisma.agentStep.create({
      data: { runId: run.id, toolCallId: "c", approvalId: "a", toolName: "create_task", input: {}, preview: { title: "업무 만들기", target: "t", changes: [], risk: "" }, planHash: "h" },
    })
    await prisma.agentRun.update({ where: { id: run.id }, data: { status: "AWAITING_APPROVAL" } })
    await page.request.get(`/api/agent/rooms/${roomId}/queue`)
    expect((await prisma.agentStep.findUniqueOrThrow({ where: { id: step.id } })).status).toBe("PENDING")
    expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("AWAITING_APPROVAL")
    expect(await prisma.agentQueueItem.count({ where: { roomId, status: "WAITING", heldReason: null } })).toBe(1)
    // 실행이 끝나면 간다
    await prisma.agentRun.update({ where: { id: run.id }, data: { status: "DONE" } })
    await page.request.get(`/api/agent/rooms/${roomId}/queue`)
    expect(await prisma.agentQueueItem.count({ where: { roomId, status: "SENT" } })).toBe(1)
    await expect.poll(async () => (await runs(roomId)).map((r) => r.status), { timeout: 60_000 }).toEqual(["DONE", "DONE"])
  })

  // 지키는 것: 공유 세션의 큐는 사람별로 — 한 실행에 한 사람의 글만, 남의 글은 고치거나 지울 수 없다
  test("사람별 — 남의 글과 섞지 않는다", async ({ page, browser }) => {
    await login(page, "사원1")
    const { roomId, userId } = await newRoom("사원1")
    const other = await prisma.user.findFirstOrThrow({ where: { name: "사원2" }, select: { id: true } })
    await prisma.agentRun.updateMany({ where: { userId: other.id, status: "RUNNING" }, data: { status: "DONE" } })
    await prisma.chatRoomMember.create({ data: { roomId, userId: other.id } })
    const ctx = await browser.newContext()
    const page2 = await ctx.newPage()
    await login(page2, "사원2")
    const running = await prisma.agentRun.create({ data: { roomId, userId, questionMessageId: "x", status: "RUNNING", model: "openai:test", messages: [] } })
    const add = (p: Page, content: string) => p.request.post(`/api/agent/rooms/${roomId}/queue`, { data: { content, clientId: randomUUID() } })
    await add(page2, "둘의 글 1")
    await add(page, "하나의 글")
    await add(page2, "둘의 글 2")
    const theirs = await prisma.agentQueueItem.findFirstOrThrow({ where: { roomId, userId: other.id } })
    expect((await page.request.delete(`/api/agent/queue/${theirs.id}`)).status()).toBe(409)
    expect((await page.request.patch(`/api/agent/queue/${theirs.id}`, { data: { content: "바꾼 글" } })).status()).toBe(409)
    await prisma.agentRun.update({ where: { id: running.id }, data: { status: "DONE" } })
    await page.request.get(`/api/agent/rooms/${roomId}/queue`)
    await expect.poll(async () => (await runs(roomId)).map((r) => [r.userId, r.status]), { timeout: 60_000 })
      .toEqual([[userId, "DONE"], [other.id, "DONE"], [userId, "DONE"]])
    expect((await mine(roomId, other.id)).map((m) => m.content)).toEqual(["둘의 글 1", "둘의 글 2"])
    await ctx.close()
  })

  // 지키는 것: 멈춤을 누르면 쌓인 글은 남고, 보내기를 눌러야 간다
  test("멈춤 — 글이 남고 보내기를 눌러야 간다 (폰)", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    await ctx.addInitScript(() => {
      localStorage.setItem("omnis:nudge-off:install", "1")
      localStorage.setItem("omnis:nudge-off:push", "1")
    })
    const page = await ctx.newPage()
    await login(page, "사원1")
    const { roomId, userId } = await newRoom("사원1")
    await open(page, roomId)
    await send(page, "오래 걸리는 질문 [[wait 15000]]")
    await expect(page.locator("[data-agent-stop]").first()).toBeVisible({ timeout: 20_000 })
    await expect.poll(async () => (await runs(roomId)).length).toBe(1)
    await send(page, "나중에 물어볼 것")
    await send(page, "하나 더 물어볼 것")
    await expect(page.locator('[data-queue-item="waiting"]')).toHaveCount(2)
    await box(page).fill("쓰는 중인 글")
    if (shots) await page.screenshot({ path: `${shots}/phone.png` })
    await box(page).fill("")
    await page.locator("[data-agent-stop]").first().click()
    await expect(page.locator('[data-queue-item="held"]')).toHaveCount(2, { timeout: 20_000 })
    expect((await runs(roomId)).map((r) => r.status)).toEqual(["STOPPED"])
    if (shots) await page.screenshot({ path: `${shots}/phone-held.png` })
    await page.locator("[data-queue-send]").click()
    await expect(queue(page)).toHaveCount(0, { timeout: 20_000 })
    await expect.poll(async () => (await runs(roomId)).map((r) => r.status), { timeout: 60_000 }).toEqual(["STOPPED", "DONE"])
    expect((await mine(roomId, userId)).map((m) => m.content).slice(1)).toEqual(["나중에 물어볼 것", "하나 더 물어볼 것"])
    await ctx.close()
  })
})
