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
const usedRooms: string[] = []

const box = (page: Page) => page.locator("section [data-composer-pill] textarea").first()
const queue = (page: Page) => page.locator("[data-omnis-queue] [data-queue-item]")

async function newRoom(user: DemoUser) {
  const me = await prisma.user.findFirstOrThrow({ where: { name: user }, select: { id: true } })
  // 앞 시험의 실행이 남아 있으면 큐가 기다린다 — 이 사람 것만 정리한다
  await prisma.agentRun.updateMany({ where: { userId: me.id, status: "RUNNING" }, data: { status: "DONE" } })
  const room = await prisma.chatRoom.create({ data: { name: `큐 ${Date.now()}`, kind: "OMNIS_DM", createdById: me.id, members: { create: [{ userId: me.id }] } } })
  usedRooms.push(room.id)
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
  test.setTimeout(120_000)
  // 개발 서버는 라우트를 처음 부를 때 컴파일한다 — 화면을 보는 시간에 섞이지 않게 먼저 한 번씩 부른다(없는 방이라 404)
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000)
    const page = await (await browser.newContext()).newPage()
    await login(page, "사원1")
    const data = { content: "준비", clientId: randomUUID() }
    const none = `/api/agent/rooms/${randomUUID()}`
    const opt = { timeout: 120_000 }
    await page.request.post(none, { data, ...opt })
    await page.request.get(`${none}/queue`, opt)
    await page.request.post(`${none}/queue`, { data, ...opt })
    await page.request.post(`${none}/queue/send`, opt)
    await page.request.delete(`/api/agent/queue/${randomUUID()}`, opt)
    await page.context().close()
  })
  test.afterAll(async () => {
    // 이 시험이 쓴 것으로 친 비용이 다른 시험의 상한에 걸리지 않게
    await prisma?.aiUsage.deleteMany({ where: { roomId: { in: usedRooms } } })
    await prisma?.$disconnect()
  })

  // 지키는 것: 답하는 중에 보낸 글 셋은 순서대로 쌓여 고치고 지울 수 있고, 턴이 끝나면 한 번의 실행으로 함께 간다
  test("글 3개 → 턴 끝 → 한 번의 실행에 3개", async ({ page }) => {
    await login(page, "사원1")
    const { roomId, userId } = await newRoom("사원1")
    await open(page, roomId)
    await send(page, "첫 질문이에요 [[wait 15000]]")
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
    await expect(queue(page)).toHaveCount(3, { timeout: 20_000 })
    await queue(page).filter({ hasText: "큐 둘" }).getByRole("button", { name: "보낼 글 고치기" }).click()
    await page.getByRole("textbox", { name: "보낼 글 고치기" }).fill("큐 둘 고침")
    await page.getByRole("button", { name: "고친 글 저장" }).click()
    await expect(queue(page).filter({ hasText: "큐 둘 고침" })).toHaveCount(1)

    // 새로고침해도 남는다
    await page.reload()
    await expect(queue(page)).toHaveCount(3)

    await expect.poll(async () => (await runs(roomId)).map((r) => r.status), { timeout: 60_000 }).toEqual(["DONE", "DONE"])
    expect((await mine(roomId, userId)).map((m) => m.content)).toEqual(["첫 질문이에요 [[wait 15000]]", "큐 하나", "큐 둘 고침", "큐 셋"])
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

  const add = (page: Page, roomId: string, content: string, fileIds: string[] = []) =>
    page.request.post(`/api/agent/rooms/${roomId}/queue`, { data: { content, clientId: randomUUID(), fileIds } })
  const ask = (page: Page, roomId: string, content: string) =>
    page.request.post(`/api/agent/rooms/${roomId}`, { data: { content, clientId: randomUUID() }, timeout: 60_000 })
  const items = (roomId: string) => prisma.agentQueueItem.findMany({ where: { roomId }, orderBy: { seq: "asc" } })
  const lastAsked = (run: { messages: unknown }) =>
    JSON.stringify((run.messages as { role: string; content: unknown }[]).filter((m) => m.role === "user").at(-1))

  // 지키는 것: 실행이 오류로 끝나면 쌓인 글이 저절로 나가지 않고, 보내기를 눌러야 간다
  test("오류로 끝남 — 멈춰 두고 보내기를 눌러야 간다", async ({ page }) => {
    await login(page, "사원1")
    const { roomId } = await newRoom("사원1")
    await open(page, roomId)
    await send(page, "오류 낼 질문 [[wait 8000]] [[fail]]")
    await expect.poll(async () => (await runs(roomId)).length, { timeout: 30_000 }).toBe(1)
    await send(page, "오류 뒤에 물을 것")
    await expect(queue(page)).toHaveCount(1)
    await expect.poll(async () => (await runs(roomId)).map((r) => r.status), { timeout: 90_000 }).toEqual(["FAILED"])
    await expect(page.locator('[data-queue-item="held"]')).toHaveCount(1, { timeout: 20_000 })
    await page.request.get(`/api/agent/rooms/${roomId}/queue`)
    expect((await items(roomId)).map((i) => [i.status, i.heldReason])).toEqual([["WAITING", "FAILED"]])
    await page.locator("[data-queue-send]").click()
    await expect.poll(async () => (await runs(roomId)).map((r) => r.status), { timeout: 60_000 }).toEqual(["FAILED", "DONE"])
    await expect(queue(page)).toHaveCount(0)
  })

  // 지키는 것: 실행이 예산에 닿아 끝나면 쌓인 글을 멈춰 둔다. 예산이 없으면 보내기를 눌러도 나가지 않고 글은 남으며, 예산이 생기면 간다
  test("예산 초과로 끝남 — 글이 남고, 예산이 생긴 뒤 간다", async ({ page }) => {
    await login(page, "사원1")
    const { roomId, userId } = await newRoom("사원1")
    await open(page, roomId)
    await send(page, '예산을 다 쓸 질문 [[wait 8000]] [[out 1000000]] [[list_members {}]]')
    await expect.poll(async () => (await runs(roomId)).length, { timeout: 30_000 }).toBe(1)
    await send(page, "예산 뒤에 물을 것")
    await expect(queue(page)).toHaveCount(1)
    await expect.poll(async () => (await runs(roomId)).map((r) => r.status), { timeout: 90_000 }).toEqual(["LIMIT"])
    await expect(page.locator('[data-queue-item="held"]')).toHaveCount(1, { timeout: 20_000 })
    const blocked = await page.request.post(`/api/agent/rooms/${roomId}/queue/send`)
    expect(blocked.status()).toBe(429)
    expect((await items(roomId)).map((i) => [i.status, i.heldReason])).toEqual([["WAITING", "LIMIT"]])
    expect(await runs(roomId)).toHaveLength(1)
    await prisma.aiUsage.deleteMany({ where: { userId, roomId } })
    expect((await page.request.post(`/api/agent/rooms/${roomId}/queue/send`)).ok()).toBe(true)
    await expect.poll(async () => (await runs(roomId)).map((r) => r.status), { timeout: 60_000 }).toEqual(["LIMIT", "DONE"])
  })

  // 지키는 것: 답이 정상으로 끝났어도 그사이 예산이 다 떨어졌으면 쌓인 글을 보내지 않고 멈춰 둔다
  test("보낼 차례에 예산이 없으면 멈춰 둔다", async ({ page }) => {
    await login(page, "사원1")
    const { roomId, userId } = await newRoom("사원1")
    const run = await prisma.agentRun.create({ data: { roomId, userId, questionMessageId: "x", status: "RUNNING", model: "openai:test", messages: [] } })
    expect((await add(page, roomId, "예산이 없어 못 갈 글")).status()).toBe(202)
    await prisma.aiUsage.create({ data: { vendor: "openai", model: "test", feature: "agent", inputTokens: 1, outputTokens: 1, costKrw: 5000, userId, roomId } })
    await prisma.agentRun.update({ where: { id: run.id }, data: { status: "DONE" } })
    await page.request.get(`/api/agent/rooms/${roomId}/queue`)
    expect((await items(roomId)).map((i) => [i.status, i.heldReason])).toEqual([["WAITING", "LIMIT"]])
    expect(await runs(roomId)).toHaveLength(1)
    await prisma.aiUsage.deleteMany({ where: { userId, roomId } })
  })

  // 지키는 것: 한 방에서 답을 받는 동안 다른 방에 쓴 글은 그 방에 쌓였다가, 앞 답이 끝나면 저절로 간다. 같은 때에 실행이 둘 돌지 않는다
  test("다른 방 — 앞 방의 답이 끝나면 간다", async ({ page }) => {
    await login(page, "사원1")
    const a = await newRoom("사원1")
    const b = await newRoom("사원1")
    await open(page, a.roomId)
    await send(page, "앞 방 질문 [[wait 10000]]")
    await expect.poll(async () => (await runs(a.roomId)).length, { timeout: 30_000 }).toBe(1)
    // 다른 방 화면에서 쓴다 — 그 방에는 도는 답이 없어 보여도 큐에 쌓인다
    expect((await ask(page, b.roomId, "다른 방 질문")).status()).toBe(202)
    expect((await items(b.roomId)).map((i) => i.status)).toEqual(["WAITING"])
    expect(await runs(b.roomId)).toHaveLength(0)
    // 화면을 다른 데로 옮겨 큐를 읽지 않게 한다 — 앞 실행이 끝날 때 보내는 것만 남는다
    await page.goto("/login")
    await expect.poll(async () => (await runs(b.roomId)).map((r) => r.status), { timeout: 60_000 }).toEqual(["DONE"])
    const [first] = await runs(a.roomId)
    const [second] = await runs(b.roomId)
    expect(first.status).toBe("DONE")
    expect(second.createdAt.getTime()).toBeGreaterThanOrEqual(first.updatedAt.getTime())
    expect((await mine(b.roomId, b.userId)).map((m) => m.content)).toEqual(["다른 방 질문"])
  })

  // 지키는 것: 답을 받는 동안 새 대화를 열어도 글을 잃지 않는다 — 방이 생기고 글은 큐에서 기다렸다가 간다
  test("다른 방 — 새 대화도 기다렸다가 간다", async ({ page }) => {
    await login(page, "사원1")
    const { roomId, userId } = await newRoom("사원1")
    const run = await prisma.agentRun.create({ data: { roomId, userId, questionMessageId: "x", status: "RUNNING", model: "openai:test", messages: [] } })
    const clientId = randomUUID()
    const res = await page.request.post("/api/agent/rooms", { data: { content: "새 대화 첫 글", clientId } })
    expect(res.status()).toBe(202)
    const item = await prisma.agentQueueItem.findUniqueOrThrow({ where: { clientId } })
    expect(item.status).toBe("WAITING")
    // 응답을 못 받아 다시 보내도 방이 하나 더 생기지 않는다
    await page.request.post("/api/agent/rooms", { data: { content: "새 대화 첫 글", clientId } })
    expect(await prisma.agentQueueItem.count({ where: { clientId } })).toBe(1)
    await prisma.agentRun.update({ where: { id: run.id }, data: { status: "DONE" } })
    await page.request.get(`/api/agent/rooms/${item.roomId}/queue`)
    await expect.poll(async () => (await runs(item.roomId)).map((r) => r.status), { timeout: 60_000 }).toEqual(["DONE"])
    expect((await mine(item.roomId, userId)).map((m) => m.content)).toEqual(["새 대화 첫 글"])
  })

  // 지키는 것: 첨부가 있는 글도 쌓였다가 가고, 파일은 제 글에만 붙고, 모델이 본문을 읽는다
  test("첨부 — 제 글에 붙어 가고 본문을 읽는다", async ({ page }) => {
    test.skip(!process.env.E2E_FAKE_NAS_URL, "가짜 NAS 가 없다(E2E_FAKE_NAS_URL)")
    await login(page, "사원1")
    const { roomId, userId } = await newRoom("사원1")
    await open(page, roomId)
    await send(page, "첨부 앞 질문 [[wait 14000]]")
    await expect.poll(async () => (await runs(roomId)).length, { timeout: 30_000 }).toBe(1)
    const pick = async (name: string, text: string) => {
      await page.locator("section [data-composer-file-input]").first().setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(text) })
      await expect.poll(() => prisma.file.count({ where: { name, privateToUserId: userId } }), { timeout: 20_000 }).toBe(1)
    }
    const tag = Date.now()
    await pick(`하나-${tag}.txt`, "사과는 열두 개")
    await send(page, "첫 파일을 봐 줘")
    await expect(queue(page)).toHaveCount(1, { timeout: 20_000 })
    await pick(`둘-${tag}.txt`, "배는 서른 개")
    await send(page, "둘째 파일도 봐 줘")
    await expect(queue(page)).toHaveCount(2, { timeout: 20_000 })
    await expect(queue(page).first()).toContainText(`하나-${tag}.txt`)
    // 화면에는 바로 뜨고 저장은 잠깐 뒤다
    await expect.poll(async () => (await items(roomId)).map((i) => i.fileIds.length), { timeout: 20_000 }).toEqual([1, 1])
    await expect.poll(async () => (await runs(roomId)).map((r) => r.status), { timeout: 60_000 }).toEqual(["DONE", "DONE"])
    const [, first, second] = await prisma.chatMessage.findMany({ where: { roomId, authorId: userId }, orderBy: { createdAt: "asc" }, include: { files: true } })
    expect([first.content, first.files.map((f) => f.name)]).toEqual(["첫 파일을 봐 줘", [`하나-${tag}.txt`]])
    expect([second.content, second.files.map((f) => f.name)]).toEqual(["둘째 파일도 봐 줘", [`둘-${tag}.txt`]])
    const asked = lastAsked((await runs(roomId))[1])
    for (const t of ["사과는 열두 개", "배는 서른 개", `이 글의 첨부: 하나-${tag}.txt`, `이 글의 첨부: 둘-${tag}.txt`]) expect(asked).toContain(t)
  })

  // 지키는 것: 답하던 실행이 죽으면(5분 넘게 소식 없음) 쌓인 글이 간다. 여기서는 실행의 마지막 갱신 시각을 6분 앞으로 돌려 흉내 낸다
  test("죽은 실행 — 5분이 지난 것으로 바꾸면 간다", async ({ page }) => {
    await login(page, "사원1")
    const { roomId, userId } = await newRoom("사원1")
    const run = await prisma.agentRun.create({ data: { roomId, userId, questionMessageId: "x", status: "RUNNING", model: "openai:test", messages: [] } })
    await add(page, roomId, "죽은 실행 뒤의 글")
    await page.request.get(`/api/agent/rooms/${roomId}/queue`)
    expect((await items(roomId)).map((i) => i.status)).toEqual(["WAITING"])
    await prisma.$executeRaw`UPDATE "AgentRun" SET "updatedAt" = "updatedAt" - interval '6 minutes' WHERE "id" = ${run.id}`
    await page.request.get(`/api/agent/rooms/${roomId}/queue`)
    await expect.poll(async () => (await runs(roomId)).map((r) => r.status), { timeout: 60_000 }).toEqual(["RUNNING", "DONE"])
    expect((await mine(roomId, userId)).map((m) => m.content)).toEqual(["죽은 실행 뒤의 글"])
  })

  // 지키는 것: 화면을 닫아 두어도 지킴이가 5분 20초 뒤 보낸다. 동시에 넣은 글이 여럿이어도 지킴이가 선다. 실제로 기다리므로 QUEUE_WATCH=1 일 때만 돈다
  test("죽은 실행 — 화면을 닫아 두어도 지킴이가 보낸다(실제 5분 20초)", async ({ page }) => {
    test.skip(process.env.QUEUE_WATCH !== "1", "QUEUE_WATCH=1 일 때만 — 5분 넘게 기다린다")
    test.setTimeout(8 * 60_000)
    await login(page, "사원1")
    const { roomId, userId } = await newRoom("사원1")
    await prisma.agentRun.create({ data: { roomId, userId, questionMessageId: "x", status: "RUNNING", model: "openai:test", messages: [] } })
    const t0 = Date.now()
    expect((await Promise.all(["글 하나", "글 둘", "글 셋"].map((c) => add(page, roomId, c)))).map((r) => r.status())).toEqual([202, 202, 202])
    await page.goto("about:blank")
    await page.waitForTimeout(290_000)
    expect((await items(roomId)).map((i) => i.status)).toEqual(["WAITING", "WAITING", "WAITING"])
    await expect.poll(async () => (await runs(roomId)).map((r) => r.status), { timeout: 120_000 }).toEqual(["RUNNING", "DONE"])
    console.log(`지킴이가 보낸 때: ${Math.round(((await runs(roomId))[1].createdAt.getTime() - t0) / 1000)}초 뒤`)
    expect((await mine(roomId, userId)).map((m) => m.content).sort()).toEqual(["글 둘", "글 셋", "글 하나"])
  })
})
