/**
 * 글 전달(2026-12-31, lib/chat-forward.ts · components/chat/forward-sheet.tsx · 도구 forward_message).
 * 지키는 것: 전달은 그 글과 첨부만 연다 — 받는 사람은 원래 방 · 앞뒤 글 · 회의록 행 · 근거 글을 화면 API · 파일 주소 · MCP 어디로도 열지 못한다.
 * 못 보는 글과 없는 글은 같은 404 이고, 원문이나 다른 사본을 지워도 전달한 글과 파일은 남는다. 순수 규칙은 lib/chat-forward-rules.test.ts.
 * E2E_SHOTS_DIR 를 주면 PC · 폰 화면을 남긴다(보고용).
 */
import { createHash, randomBytes, randomUUID } from "node:crypto"
import path from "node:path"
import { hashSync } from "bcryptjs"
import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { ONBOARDING_VERSION } from "../../lib/onboarding-version"
import { DEMO_PASSWORD, hideSurveyBanner, login, type DemoUser } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
test.skip(!LOCAL_DB, "시험 DB 를 직접 본다")
test.skip(!process.env.E2E_FAKE_NAS_URL, "가짜 NAS 가 없다(E2E_FAKE_NAS_URL) — 파일 실물을 올리고 읽는다")
test.describe.configure({ mode: "serial" })
test.setTimeout(120_000)

const prisma = LOCAL_DB ? new PrismaClient() : (null as unknown as PrismaClient)
const SHOTS = process.env.E2E_SHOTS_DIR
const shot = async (page: Page, name: string) => {
  const body = await page.screenshot({ animations: "disabled", ...(SHOTS ? { path: path.join(SHOTS, name) } : {}) })
  await test.info().attach(name, { body, contentType: "image/png" })
}

const TAG = `ZQ전달${Date.now().toString(36)}`
const INTERN = `${TAG}인턴`
/** 팀장 — 두 방 모두 · 사원1 — 원래 방만 · 사원3 — 받는 방만 */
const LEAD: DemoUser = "팀장"
const MATE: DemoUser = "사원1"
const OUTSIDER: DemoUser = "사원3"
const ids: Record<string, string> = {}
const tokens: Record<string, string> = {}
const src = randomUUID()
const dst = randomUUID()
const closed = randomUUID()
const SRC_NAME = `${TAG} 원래방`
const DST_NAME = `${TAG} 받는방`
const NEIGHBOR = `${TAG} 앞뒤 비밀 글`
const EVIDENCE = `${TAG} 근거 글`
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF")

async function mcp(request: APIRequestContext, who: string, name: string, args: Record<string, unknown>) {
  const res = await request.post("/api/ip-mcp", {
    headers: { authorization: `Bearer ${tokens[who]}` },
    data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  })
  const body = (await res.json()) as { result?: { content?: { text: string }[]; isError?: boolean }; error?: { message: string } }
  return { text: body.result?.content?.map((c) => c.text).join("\n") ?? body.error?.message ?? "", isError: !!body.error || (body.result?.isError ?? false) }
}
async function as(browser: Browser, who: DemoUser) {
  const page = await (await browser.newContext()).newPage()
  await login(page, who)
  return page
}
async function loginIntern(page: Page) {
  await hideSurveyBanner(page)
  await page.goto("/login")
  await page.getByRole("textbox", { name: "이름" }).fill(INTERN)
  await page.getByRole("button", { name: "비밀번호로 로그인" }).click()
  await page.getByRole("textbox", { name: "비밀번호" }).fill(DEMO_PASSWORD)
  await page.getByRole("button", { name: "로그인", exact: true }).click()
  await page.waitForURL("**/chat", { timeout: 20_000 })
}
async function upload(page: Page, name: string, mimeType: string, buffer: Buffer) {
  const r = await page.request.post("/api/files", { multipart: { file: { name, mimeType, buffer }, scope: "private" } })
  expect(r.status(), await r.text()).toBe(201)
  return ((await r.json()) as { id: string }).id
}
async function post(page: Page, roomId: string, content: string, fileIds: string[] = []) {
  const r = await page.request.post("/api/chat/messages", { data: { roomId, content, ...(fileIds.length ? { fileIds } : {}) } })
  expect(r.status(), await r.text()).toBe(201)
  return ((await r.json()) as { id: string }).id
}
const forward = (page: Page, messageId: string, data: Record<string, unknown>) => page.request.post(`/api/chat/messages/${messageId}/forward`, { data })
const copyOf = (sourceMessageId: string, roomId: string) =>
  prisma.chatMessage.findFirstOrThrow({ where: { roomId, forward: { sourceMessageId } }, orderBy: { createdAt: "desc" }, include: { forward: true, files: true } })
const row = (page: Page, id: string) => page.locator(`[data-message-id="${id}"]`).first()
async function goRoom(page: Page, roomId: string) {
  await page.goto(`/chat/${roomId}`)
  await page.locator("[data-composer-pill] textarea").first().waitFor({ timeout: 30_000 })
}

test.beforeAll(async () => {
  for (const [key, name] of [["lead", LEAD], ["mate", MATE], ["outsider", OUTSIDER], ["other", "사원2"]] as const)
    ids[key] = (await prisma.user.findFirstOrThrow({ where: { name } })).id
  ids.intern = (await prisma.user.create({ data: { name: INTERN, role: "INTERN", position: "인턴", passwordHash: hashSync(DEMO_PASSWORD, 10), onboardingCompletedAt: new Date(), onboardingVersion: ONBOARDING_VERSION } })).id
  const room = (id: string, name: string, members: string[]) =>
    prisma.chatRoom.create({ data: { id, name, kind: "GROUP", createdById: members[0], lastMessageAt: new Date(), members: { create: members.map((userId) => ({ userId })) } } })
  await room(src, SRC_NAME, [ids.lead, ids.mate, ids.intern])
  await room(dst, DST_NAME, [ids.lead, ids.outsider])
  await room(closed, `${TAG} 남의방`, [ids.outsider, ids.other])
  ids.neighbor = (await prisma.chatMessage.create({ data: { roomId: src, authorId: ids.mate, content: NEIGHBOR } })).id
  ids.evidence = (await prisma.chatMessage.create({ data: { roomId: src, authorId: ids.mate, content: EVIDENCE } })).id
  ids.closedMsg = (await prisma.chatMessage.create({ data: { roomId: closed, authorId: ids.outsider, content: `${TAG} 남의 방 글` } })).id
  for (const key of ["lead", "mate", "outsider", "intern"]) {
    tokens[key] = `hadd_${randomBytes(24).toString("hex")}`
    const hash = createHash("sha256").update(tokens[key]).digest("hex")
    await prisma.$executeRaw`INSERT INTO ip.mcp_tokens (user_id, name, token_hash, prefix) VALUES (${ids[key]}, ${TAG}, ${hash}, ${tokens[key].slice(0, 12)})`
  }
})
test.afterAll(async () => {
  if (!prisma) return
  await prisma.$executeRaw`DELETE FROM ip.mcp_tokens WHERE name = ${TAG}`
  await prisma.$disconnect()
})

test("PC — 메뉴 「전달」 로 방을 골라 보내면, 못 보던 사람이 글을 읽고 원래 방 이름은 보지 못한다", async ({ page, browser }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const mate = await as(browser, MATE)
  ids.text = await post(mate, src, `${TAG} 장비 점검은 금요일 오전입니다`)
  await login(page, LEAD)
  await goRoom(page, src)
  await row(page, ids.text).hover()
  await shot(page, "pc-1-menu.png")
  await row(page, ids.text).getByRole("button", { name: "전달", exact: true }).click()
  const sheet = page.locator("[data-forward-sheet]")
  await expect(sheet.locator(`[data-forward-room="${dst}"]`)).toBeVisible({ timeout: 20_000 })
  await expect(sheet.locator(`[data-forward-room="${src}"]`)).toHaveCount(0)
  await expect(sheet.locator("[data-forward-send]")).toBeDisabled()
  await shot(page, "pc-2-rooms.png")
  await sheet.getByLabel("방 찾기").fill(DST_NAME)
  await sheet.locator(`[data-forward-room="${dst}"]`).click()
  // 받는 방에 원래 글을 못 보던 사람이 있다
  await expect(sheet.locator("[data-forward-wider]")).toHaveText("이 방 사람들도 보게 됩니다")
  await sheet.getByLabel("한마디").fill("금요일 일정 참고해 주세요")
  await shot(page, "pc-3-comment.png")
  await sheet.locator("[data-forward-send]").click()
  await expect(sheet).toHaveCount(0, { timeout: 20_000 })

  const copy = await copyOf(ids.text, dst)
  ids.textCopy = copy.id
  expect(copy.authorId).toBe(ids.lead)
  // 원래 방을 볼 수 있는 사람에게는 원래 방 이름과 그 글로 가는 주소
  await goRoom(page, dst)
  const mine = row(page, copy.id)
  await expect(mine.locator("[data-forward-mark]")).toContainText(`전달됨· ${MATE}`)
  await expect(mine.locator("[data-forward-comment]")).toHaveText("금요일 일정 참고해 주세요")
  await expect(mine.locator("[data-forward-body]")).toHaveText(`${TAG} 장비 점검은 금요일 오전입니다`)
  await expect(mine.locator("[data-forward-source]")).toHaveText(SRC_NAME)
  await expect(mine.locator("[data-forward-source]")).toHaveAttribute("href", new RegExp(`/chat/${src}#m-${ids.text}`))
  // 전달한 글은 고치지 못한다
  await expect(mine.getByRole("button", { name: "수정" })).toHaveCount(0)
  expect((await page.request.patch(`/api/chat/messages/${copy.id}`, { data: { content: "바꾼 글" } })).status()).toBe(400)
  await shot(page, "pc-4-forwarded.png")

  const out = await as(browser, OUTSIDER)
  await goRoom(out, dst)
  await expect(row(out, copy.id).locator("[data-forward-body]")).toContainText("장비 점검은 금요일")
  await expect(row(out, copy.id).locator("[data-forward-source]")).toHaveCount(0)
  const api = await (await out.request.get(`/api/chat/messages?roomId=${dst}`)).text()
  expect(api).toContain("장비 점검은 금요일")
  for (const hidden of [SRC_NAME, src, ids.text, NEIGHBOR]) expect(api).not.toContain(hidden)
  await mate.context().close()
  await out.context().close()
})

test("사진 · 파일 · 회의록 — 받는 사람이 열고, 원래 방 · 원본 파일 · 회의록 행 · 근거 글은 열지 못한다", async ({ page, browser, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const mate = await as(browser, MATE)
  const photo = await mate.screenshot()
  const photoId = await upload(mate, `${TAG} 사진.png`, "image/png", photo)
  const pdfId = await upload(mate, `${TAG} 자료.pdf`, "application/pdf", PDF)
  ids.photoMsg = await post(mate, src, "", [photoId])
  ids.fileMsg = await post(mate, src, `${TAG} 자료 올립니다`, [pdfId])
  const meetingPhoto = await upload(mate, `${TAG} 회의.png`, "image/png", photo)
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" })
  const made = await mcp(request, "mate", "create_meeting_note", {
    kind: "internal", title: `${TAG} 주간 회의`, date: today, attendees: [{ member: MATE }], agenda: [{ title: "장비 점검", notes: ["금요일 오전"] }],
    room: src, source_messages: [ids.evidence], file_ids: [meetingPhoto], confirm: true,
  })
  expect(made.isError, made.text).toBe(false)
  const note = await prisma.meetingNote.findFirstOrThrow({ where: { title: `${TAG} 주간 회의` } })
  ids.meetingMsg = note.messageId!
  ids.note = note.id

  await login(page, LEAD)
  for (const id of [ids.photoMsg, ids.fileMsg, ids.meetingMsg]) {
    const r = await forward(page, id, { roomId: dst })
    expect(r.status(), await r.text()).toBe(201)
  }
  // 회의록 행은 늘지 않는다
  expect(await prisma.meetingNote.count({ where: { title: note.title } })).toBe(1)

  const out = await as(browser, OUTSIDER)
  await out.setViewportSize({ width: 1440, height: 900 })
  const get = (url: string) => out.request.get(url)
  const pairs: [string, Buffer][] = [[ids.photoMsg, photo], [ids.fileMsg, PDF], [ids.meetingMsg, photo]]
  for (const [source, bytes] of pairs) {
    const copy = await copyOf(source, dst)
    expect(copy.files).toHaveLength(1)
    const raw = await get(copy.files[0].path)
    expect(raw.status()).toBe(200)
    expect((await raw.body()).equals(bytes)).toBe(true)
    // 원본 파일 행은 그대로 닫혀 있다
    const original = await prisma.file.findFirstOrThrow({ where: { messageId: source } })
    expect((await get(`/api/files/${original.id}/raw`)).status()).toBe(404)
  }

  const meeting = await copyOf(ids.meetingMsg, dst)
  ids.meetingCopy = meeting.id
  await goRoom(out, dst)
  await expect(row(out, meeting.id)).toContainText(`${TAG} 주간 회의`)
  await expect(row(out, meeting.id).locator("[data-forward-mark]")).toContainText(MATE)
  await row(out, meeting.id).scrollIntoViewIfNeeded()
  await shot(out, "pc-5-meeting-received.png")
  const pdf = await get(`/api/chat/messages/${meeting.id}/meeting-pdf`)
  expect(pdf.status()).toBe(200)
  expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-")

  // 원래 방 · 회의록 행 — 화면 API
  expect([403, 404]).toContain((await get(`/api/chat/messages?roomId=${src}`)).status())
  expect((await get(`/api/meeting-notes/${ids.note}/pdf`)).status()).toBe(404)
  // 원래 글의 주소로도 회의록 PDF 를 받지 못한다
  expect((await get(`/api/chat/messages/${ids.meetingMsg}/meeting-pdf`)).status()).toBe(404)
  const api = await (await get(`/api/chat/messages?roomId=${dst}`)).text()
  for (const hidden of [SRC_NAME, src, ids.note, ids.meetingMsg, ids.evidence, EVIDENCE, photoId, pdfId, meetingPhoto]) expect(api, hidden).not.toContain(hidden)
  // MCP
  const list = await mcp(request, "outsider", "list_chat", { view: "room", room: dst })
  expect(list.text).toContain(`[전달 · ${MATE}]`)
  const srcList = await mcp(request, "outsider", "list_chat", { view: "room", room: src })
  expect(srcList.text).not.toContain(TAG + " 앞뒤")
  const obj = await mcp(request, "outsider", "get_object", { type: "meeting", id: ids.note })
  expect(obj.text).not.toContain("금요일 오전")
  expect(obj.text).not.toContain(EVIDENCE)
  await mate.context().close()
  await out.context().close()
})

test("권한 — 못 보는 글 · 못 쓰는 방은 없는 것과 같은 404, 화면 API 와 MCP 가 같다", async ({ page, request }) => {
  await login(page, OUTSIDER)
  const none = randomUUID()
  const before = await prisma.chatMessageForward.count()
  const answers: string[] = []
  for (const id of [ids.text, none]) {
    const r = await forward(page, id, { roomId: dst })
    expect(r.status()).toBe(404)
    answers.push(await r.text())
    expect((await page.request.get(`/api/chat/messages/${id}/forward?roomId=${dst}`)).status()).toBe(404)
  }
  expect(answers[0]).toBe(answers[1])
  // 볼 수 있는 글이라도 못 쓰는 방 · 없는 방으로는 보내지 못한다
  const rooms: string[] = []
  for (const roomId of [src, none]) {
    const r = await forward(page, ids.textCopy, { roomId })
    expect(r.status()).toBe(404)
    rooms.push(await r.text())
  }
  expect(rooms[0]).toBe(rooms[1])

  const hidden = await mcp(request, "outsider", "forward_message", { message: ids.text, room: dst, confirm: true })
  const missing = await mcp(request, "outsider", "forward_message", { message: none, room: dst, confirm: true })
  expect(hidden.isError).toBe(true)
  expect(hidden.text.replaceAll(ids.text, none)).toBe(missing.text)
  const room = await mcp(request, "outsider", "forward_message", { message: ids.textCopy, room: src, confirm: true })
  expect(room.isError).toBe(true)
  expect(room.text).not.toContain(SRC_NAME)
  expect(await prisma.chatMessageForward.count()).toBe(before)
})

test("MCP — confirm 없이는 미리보기만, 있으면 전사방까지 전달하고 업무 재구성 · 분류 대상이 되지 않는다", async ({ request }) => {
  const args = { message: ids.meetingMsg, room: "전사방", comment: `${TAG} 공유합니다` }
  const plan = await mcp(request, "lead", "forward_message", args)
  expect(plan.isError, plan.text).toBe(false)
  expect(plan.text).toContain("아직 쓰지 않았습니다")
  expect(plan.text).toContain("이 방 사람들도 보게 됩니다")
  expect(await prisma.chatMessage.count({ where: { roomId: "default-room", forward: { sourceMessageId: ids.meetingMsg } } })).toBe(0)
  const done = await mcp(request, "lead", "forward_message", { ...args, confirm: true })
  expect(done.isError, done.text).toBe(false)
  const copy = await copyOf(ids.meetingMsg, "default-room")
  expect(copy).toMatchObject({ authorId: ids.lead, taskId: null })
  expect(await prisma.chatMessage.count({ where: { roomId: "default-room", createdAt: { gt: copy.createdAt }, content: { contains: TAG } } })).toBe(0)
})

test("인턴 — 볼 수 있는 글을 볼 수 있는 방으로만 전달한다", async ({ page, request }) => {
  // 인턴과 팀장만 있는 방
  const own = randomUUID()
  await prisma.chatRoom.create({ data: { id: own, name: `${TAG} 인턴방`, kind: "GROUP", createdById: ids.lead, lastMessageAt: new Date(), members: { create: [{ userId: ids.intern }, { userId: ids.lead }] } } })
  await loginIntern(page)
  expect((await forward(page, ids.text, { roomId: own })).status()).toBe(201)
  for (const roomId of [dst, closed, "default-room"]) expect((await forward(page, ids.text, { roomId })).status(), roomId).toBe(404)
  expect((await forward(page, ids.closedMsg, { roomId: own })).status()).toBe(404)
  expect((await mcp(request, "intern", "forward_message", { message: ids.text, room: "전사방", confirm: true })).isError).toBe(true)
  // 전달받은 회의록 PDF 는 그 글을 볼 수 있을 때만
  expect((await page.request.get(`/api/chat/messages/${ids.meetingCopy}/meeting-pdf`)).status()).toBe(404)
  const r = await forward(page, ids.meetingMsg, { roomId: own })
  expect(r.status()).toBe(201)
  const { id } = (await r.json()) as { id: string }
  expect((await page.request.get(`/api/chat/messages/${id}/meeting-pdf`)).status()).toBe(200)
})

test("같은 clientId 는 한 번만 저장하고, 원문을 고치거나 지워도 전달한 글과 파일이 남는다", async ({ page, browser }) => {
  await login(page, LEAD)
  const clientId = randomUUID()
  const first = await forward(page, ids.text, { roomId: dst, clientId })
  const again = await forward(page, ids.text, { roomId: dst, clientId })
  expect([first.status(), again.status()]).toEqual([201, 200])
  expect(((await again.json()) as { id: string }).id).toBe(((await first.json()) as { id: string }).id)

  const mate = await as(browser, MATE)
  expect((await mate.request.patch(`/api/chat/messages/${ids.text}`, { data: { content: `${TAG} 고친 원문` } })).ok()).toBe(true)
  for (const id of [ids.photoMsg, ids.text]) expect((await mate.request.delete(`/api/chat/messages/${id}`)).ok()).toBe(true)
  // 지운 글은 다시 전달하지 못한다
  expect([400, 404]).toContain((await forward(page, ids.photoMsg, { roomId: dst })).status())

  const out = await as(browser, OUTSIDER)
  const text = await (await out.request.get(`/api/chat/messages?roomId=${dst}`)).text()
  expect(text).toContain("장비 점검은 금요일")
  expect(text).not.toContain("고친 원문")
  const photo = await copyOf(ids.photoMsg, dst)
  expect((await out.request.get(photo.files[0].path)).status()).toBe(200)

  // 반대쪽 — 전달한 글을 지워도 원본 파일은 남는다
  const file = await copyOf(ids.fileMsg, dst)
  expect((await page.request.delete(`/api/chat/messages/${file.id}`)).ok()).toBe(true)
  expect(await (await out.request.get(`/api/chat/messages?roomId=${dst}`)).text()).not.toContain(`${TAG} 자료 올립니다`)
  const original = await prisma.file.findFirstOrThrow({ where: { messageId: ids.fileMsg } })
  expect((await mate.request.get(`/api/files/${original.id}/raw`)).status()).toBe(200)
  await mate.context().close()
  await out.context().close()
})

test.describe("폰", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  test("폰 · 다크 — 길게 눌러 전달하고, 화면이 옆으로 넘치지 않는다", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("theme", "dark"))
    await login(page, LEAD)
    await goRoom(page, src)
    const target = row(page, ids.meetingMsg)
    await target.scrollIntoViewIfNeeded()
    const box = (await target.locator("[data-message-body]").first().boundingBox())!
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + 40, y: box.y + 20 }] })
    await expect(page.locator(`[data-message-actions="${ids.meetingMsg}"]`)).toHaveAttribute("data-open", "")
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    await shot(page, "phone-dark-1-menu.png")
    await target.getByRole("button", { name: "전달", exact: true }).tap()
    const sheet = page.locator("[data-forward-sheet]")
    await expect(sheet.locator(`[data-forward-room="${dst}"]`)).toBeVisible({ timeout: 20_000 })
    await shot(page, "phone-dark-2-rooms.png")
    await sheet.locator(`[data-forward-room="${dst}"]`).tap()
    await expect(sheet.locator("[data-forward-wider]")).toBeVisible()
    await sheet.getByLabel("한마디").fill("회의록 공유합니다")
    await shot(page, "phone-dark-3-comment.png")
    await sheet.locator("[data-forward-send]").tap()
    await expect(sheet).toHaveCount(0, { timeout: 20_000 })
    const copy = await copyOf(ids.meetingMsg, dst)
    await goRoom(page, dst)
    await expect(row(page, copy.id).locator("[data-forward-comment]")).toHaveText("회의록 공유합니다")
    await row(page, copy.id).scrollIntoViewIfNeeded()
    await shot(page, "phone-dark-4-forwarded.png")
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
})
