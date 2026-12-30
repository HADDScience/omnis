/**
 * 모든 방에서 업무 지시(2026-12-30) — 전사방 · 단톡방 · 1:1 · 나와의 대화가 같은 ＋ 「업무 지시」 와 `/업무` 를 쓴다.
 * 지시 글과 카드는 지시한 방에만 뜬다(lib/task-origin.ts). E2E_SHOTS_DIR 를 주면 화면을 거기에도 남긴다.
 */
import path from "node:path"
import { createHash, randomBytes } from "node:crypto"
import { expect, test, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login, peopleRoomId, type DemoUser } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
const prisma = LOCAL_DB ? new PrismaClient() : (null as unknown as PrismaClient)
const SHOTS = process.env.E2E_SHOTS_DIR
const COMPANY = "default-room"
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768
const box = (page: Page) => page.locator("[data-composer-pill] textarea").first()

const shot = async (page: Page, name: string) => {
  const body = await page.screenshot({ animations: "disabled", ...(SHOTS ? { path: path.join(SHOTS, name) } : {}) })
  await test.info().attach(name, { body, contentType: "image/png" })
}
const uid = async (name: DemoUser) => (await prisma.user.findFirstOrThrow({ where: { name }, select: { id: true } })).id
const roomIds = async (page: Page, roomId: string, taskId?: string) => {
  const res = await page.request.get(`/api/chat/messages?${new URLSearchParams({ roomId, take: "100", ...(taskId ? { taskId } : {}) })}`)
  if (!res.ok()) return null
  const data = (await res.json()) as { id: string }[] | { messages: { id: string }[] }
  return (Array.isArray(data) ? data : data.messages).map((m) => m.id)
}

// 만든 업무는 보관해 둔다 — 남기면 뒤에 도는 시험의 관계도가 길어져 맨 위 업무가 도구 막대에 깔린다
const MADE = ["ZQ 단톡 지시 ", "ZQ 사람방 ", "ZQ 전사방 지시 ", "ZQ 끼어들기 ", "ZQ 참여자만 ", "ZQ 근거 ", "ZQ MCP 방 ", "ZQ 폰 단톡 "]
test.afterAll(async () => {
  await prisma?.task.updateMany({ where: { OR: MADE.map((name) => ({ name: { startsWith: name } })) }, data: { archived: true } })
  await prisma?.$disconnect()
})

async function openRoom(page: Page, roomId: string) {
  await page.goto(`/chat/${roomId}`)
  await box(page).waitFor({ timeout: 30_000 })
  await expect.poll(() => box(page).evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps"))), { timeout: 30_000 }).toBe(true)
}

/** ＋ 「업무 지시」 폼 → 업무 등록 창 → 만들기. 담당은 방 밖 사람도 고를 수 있다 */
async function instruct(page: Page, what: string, owner: DemoUser, shots?: string) {
  const press = (l: ReturnType<Page["locator"]>) => (isPhone(page) ? l.tap() : l.click())
  await box(page).fill(what)
  await press(page.locator('[data-composer-pill] button[aria-label="추가"]').first())
  await press(isPhone(page) ? page.locator("[data-composer-plus-sheet]").getByRole("button", { name: "업무 지시" }) : page.getByRole("menuitem", { name: "업무 지시" }))
  const sheet = page.locator("[data-task-sheet]")
  await press(sheet.locator('[data-task-step="1"] [data-step-next]'))
  await expect(sheet.locator(`[data-task-person="${owner}"]`)).toBeVisible({ timeout: 15_000 })
  if (shots) await shot(page, `${shots}-form-people.png`)
  const names = await sheet.locator("[data-task-person]").evaluateAll((els) => els.map((e) => e.getAttribute("data-task-person")))
  await press(sheet.locator(`[data-task-person="${owner}"]`))
  await press(sheet.locator('[data-task-step="2"] [data-step-next]'))
  await press(sheet.locator("[data-step-skip]"))
  await press(sheet.locator("[data-step-skip]"))
  await press(sheet.locator("[data-task-send]"))
  const dialog = page.getByRole("dialog", { name: "업무 등록" })
  // 로컬(next dev)에서는 목록 세 개(사람 · 프로젝트 · 제품)의 라우트를 그 자리에서 컴파일하기도 한다
  await expect(dialog.getByRole("group", { name: "담당자 선택" }).locator('button[aria-pressed="true"]').first()).toBeVisible({ timeout: 45_000 })
  const res = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/api/tasks"))
  await press(dialog.locator('button[type="submit"]'))
  const made = await res
  expect(made.ok(), await made.text()).toBe(true)
  await expect(dialog).toBeHidden({ timeout: 15_000 })
  return { id: ((await made.json()) as { id: string }).id, names }
}

test.describe("모든 방에서 업무 지시 @chat", () => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 본다")
  test.use({ viewport: { width: 1440, height: 900 } })
  test.setTimeout(180_000)

  // 지키는 것: 단톡방에서 지시하면 글과 카드가 그 방에만 뜬다 — 전사방에 없고, 방 밖 담당자는 업무방에서 카드만 받는다
  test("단톡방 — 그 방에만 뜨고, 방 밖 담당자는 업무방으로 받는다", async ({ page, browser }) => {
    await login(page, "팀장")
    const roomId = await peopleRoomId(page, [await uid("사원1"), await uid("사원2")], { name: `지시 단톡 ${Date.now()}` })
    await openRoom(page, roomId)
    const what = `ZQ 단톡 지시 ${Date.now()}`
    const { id, names } = await instruct(page, what, "사원3", "anyroom-group-pc")
    // 담당 고르기 — 이 방 참여자가 먼저
    expect(new Set(names.slice(0, 3))).toEqual(new Set(["팀장", "사원1", "사원2"]))
    expect(names.slice(3)).toContain("사원3")

    const card = page.locator(`a[href$="/tasks/${id}"]`).first()
    await expect(card).toBeVisible({ timeout: 15_000 })
    await shot(page, "anyroom-group-card-pc.png")

    const raw = await prisma.chatMessage.findFirstOrThrow({ where: { roomId, content: { contains: what } }, select: { id: true, taskId: true, threadOnly: true } })
    expect(raw).toMatchObject({ taskId: null, threadOnly: false })
    const cards = await prisma.chatMessage.findMany({ where: { taskId: id }, select: { id: true, roomId: true, kind: true, content: true } })
    expect(cards.map((c) => c.roomId).sort()).toEqual([roomId, id].sort())
    // 업무에 이어진 글에는 방에서 한 말이 없다
    for (const c of cards) expect(c.content).toBe(`__TASK_CREATED__:${id}`)
    const company = await roomIds(page, COMPANY)
    for (const m of [raw, ...cards]) expect(company).not.toContain(m.id)

    // 방 밖 담당자 — 방에 들어가지 않고, 알림과 업무방으로 받는다
    const outsider = await uid("사원3")
    expect(await prisma.chatRoomMember.count({ where: { roomId, userId: outsider } })).toBe(0)
    expect(await prisma.notification.count({ where: { userId: outsider, entityId: id, type: "task_assigned" } })).toBe(1)
    const ctx = await browser.newContext()
    const other = await ctx.newPage()
    await login(other, "사원3")
    expect(await roomIds(other, roomId)).toBeNull()
    expect(await roomIds(other, COMPANY, id)).toEqual([cards.find((c) => c.roomId === id)!.id])
    expect(await (await other.request.get("/api/chat/rooms")).text()).toContain(id)
    await ctx.close()
  })

  // 지키는 것: 1:1 · 나와의 대화에서도 같은 길로 지시하고, 카드는 그 방에만 뜬다
  test("1:1 · 나와의 대화 — 그 방에만 뜬다", async ({ page }) => {
    await login(page, "팀장")
    const dm = await peopleRoomId(page, [await uid("사원1")])
    const self = ((await (await page.request.post("/api/chat/self-room")).json()) as { roomId: string }).roomId
    for (const [roomId, owner] of [[dm, "사원1"], [self, "팀장"]] as const) {
      await openRoom(page, roomId)
      const { id } = await instruct(page, `ZQ 사람방 ${owner} ${Date.now()}`, owner)
      await expect(page.locator(`a[href$="/tasks/${id}"]`).first()).toBeVisible({ timeout: 15_000 })
      const rows = await prisma.chatMessage.findMany({ where: { taskId: id }, select: { roomId: true } })
      expect(rows.map((r) => r.roomId).sort()).toEqual([roomId, id].sort())
    }
  })

  // 지키는 것: 전사방도 같은 규칙이다 — 전사방에서 지시한 업무는 전사방에 뜬다
  test("전사방 — 전사방에 뜬다", async ({ page }) => {
    await login(page, "팀장")
    await openRoom(page, COMPANY)
    const { id } = await instruct(page, `ZQ 전사방 지시 ${Date.now()}`, "사원1")
    await expect(page.locator(`a[href$="/tasks/${id}"]`).first()).toBeVisible({ timeout: 15_000 })
    const rows = await prisma.chatMessage.findMany({ where: { taskId: id }, select: { roomId: true, threadOnly: true } })
    expect(rows).toEqual([{ roomId: COMPANY, threadOnly: false }, { roomId: COMPANY, threadOnly: false }])
  })

  // 지키는 것: 내가 들지 않은 방에는 관리자도 지시할 수 없고 업무도 생기지 않는다. 「참여자만」 업무는 단톡방에 올리지 않는다
  test("거부 — 남의 방 · 업무방, 「참여자만」 은 업무방에만", async ({ page, browser }) => {
    await login(page, "사원1")
    const roomId = await peopleRoomId(page, [await uid("사원2"), await uid("사원3")], { name: `남의 단톡 ${Date.now()}` })
    const ctx = await browser.newContext()
    const admin = await ctx.newPage()
    await login(admin, "팀장")
    const name = `ZQ 끼어들기 ${Date.now()}`
    const data = { name, ownerNames: ["사원1"], rawCommand: `/업무 ${name}`, postToChat: true, checklist: [], roomId }
    expect((await admin.request.post("/api/tasks", { data })).status()).toBe(404)
    expect(await prisma.task.count({ where: { name } })).toBe(0)
    await ctx.close()

    const secret = `ZQ 참여자만 ${Date.now()}`
    const res = await page.request.post("/api/tasks", { data: { ...data, name: secret, ownerNames: ["사원2"], rawCommand: `/업무 ${secret}`, visibility: "MEMBERS" } })
    expect(res.ok(), await res.text()).toBe(true)
    const { id, _postedIn } = (await res.json()) as { id: string; _postedIn: string }
    expect(_postedIn).toBe("task")
    expect(await prisma.chatMessage.count({ where: { roomId, content: { contains: secret } } })).toBe(0)
    expect(await prisma.chatMessage.count({ where: { taskId: id, roomId } })).toBe(0)
    expect(await prisma.chatMessage.count({ where: { taskId: id, roomId: id } })).toBe(2)
  })

  // 지키는 것: 단톡방 글을 근거로 붙여 만들어도 방에서 한 말이 카드 · 업무 스레드로 새지 않는다
  test("단톡방 글을 sourceMessages · messageIds 로 보내도 카드에 실리지 않는다", async ({ page }) => {
    await login(page, "사원1")
    const secret = `방 안의 말 ${Date.now()}`
    const roomId = await peopleRoomId(page, [await uid("사원2"), await uid("사원3")], { name: `근거 단톡 ${Date.now()}`, firstMessage: secret })
    const msg = await prisma.chatMessage.findFirstOrThrow({ where: { roomId, content: secret }, select: { id: true } })
    const res = await page.request.post("/api/tasks", {
      data: { name: `ZQ 근거 ${Date.now()}`, ownerNames: ["사원2"], messageIds: [msg.id], sourceMessages: [{ id: msg.id, content: secret }, { content: secret }] },
    })
    expect(res.ok(), await res.text()).toBe(true)
    const { id } = (await res.json()) as { id: string }
    expect(JSON.stringify(await prisma.task.findUniqueOrThrow({ where: { id } }))).not.toContain(secret)
    expect((await prisma.chatMessage.findUniqueOrThrow({ where: { id: msg.id }, select: { taskId: true } })).taskId).toBeNull()
  })

  // 지키는 것: MCP create_task 의 room 도 화면과 같은 함수로 막고, 그 방에만 올린다
  test("MCP create_task room — 든 방에만, 남의 방은 거절", async ({ page }) => {
    await login(page, "사원1")
    const roomName = `MCP 지시방 ${Date.now()}`
    const roomId = await peopleRoomId(page, [await uid("사원2"), await uid("사원3")], { name: roomName })
    const call = async (who: DemoUser, args: Record<string, unknown>) => {
      const token = `hadd_${randomBytes(24).toString("hex")}`
      await prisma.$executeRaw`INSERT INTO ip.mcp_tokens (user_id, name, token_hash, prefix) VALUES (${await uid(who)}, ${roomName}, ${createHash("sha256").update(token).digest("hex")}, ${token.slice(0, 12)})`
      const res = await page.request.post("/api/ip-mcp", {
        headers: { authorization: `Bearer ${token}` },
        data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_task", arguments: args } },
      })
      const body = (await res.json()) as { result?: { content?: { text: string }[]; isError?: boolean } }
      return { text: body.result?.content?.map((c) => c.text).join("\n") ?? "", isError: body.result?.isError ?? false }
    }
    const name = `ZQ MCP 방 ${Date.now()}`
    const denied = await call("팀장", { name, assignees: ["사원1"], room: roomId })
    expect(denied.isError, denied.text).toBe(true)
    expect(await prisma.task.count({ where: { name } })).toBe(0)
    const ok = await call("사원1", { name, assignees: ["사원2"], room: roomName, instruction: `${name} 원문` })
    expect(ok.isError, ok.text).toBe(false)
    expect(await prisma.chatMessage.count({ where: { roomId, content: `${name} 원문` } })).toBe(1)
    expect(await prisma.chatMessage.count({ where: { roomId: COMPANY, content: { contains: name } } })).toBe(0)
    await prisma.$executeRaw`DELETE FROM ip.mcp_tokens WHERE name = ${roomName}`
  })
})

test.describe("폰 — 단톡방에서 업무 지시 @mobile", () => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 본다")
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  // 지키는 것: 폰의 단톡방에서도 ＋ 시트로 업무를 지시하고 카드가 그 방에 뜬다
  test("단톡방 ＋ → 업무 지시 → 카드", async ({ page }) => {
    test.setTimeout(180_000)
    await login(page, "팀장")
    const roomId = await peopleRoomId(page, [await uid("사원1"), await uid("사원2")], { name: `폰 지시 ${Date.now()}` })
    await openRoom(page, roomId)
    const { id } = await instruct(page, `ZQ 폰 단톡 ${Date.now()}`, "사원1", "anyroom-group-phone")
    await expect(page.locator(`a[href$="/tasks/${id}"]`).first()).toBeVisible({ timeout: 15_000 })
    await shot(page, "anyroom-group-card-phone.png")
  })
})
