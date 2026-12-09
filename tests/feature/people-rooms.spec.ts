/**
 * 나와의 대화 · 같은 상대의 1:1 은 하나 · 방 밖 사람의 접근.
 * 규칙의 단위 시험: lib/chat-people-rules.test.ts
 */
import { expect, test, type Browser, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { dmKeyOf } from "../../lib/chat-people-rules"
import { login, peopleRoomId, type DemoUser } from "./_setup"

async function as(browser: Browser, name: DemoUser) {
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  await login(page, name)
  return { ctx, page }
}

async function userId(page: Page, name: string) {
  const list = (await (await page.request.get("/api/users")).json()) as { id: string; name: string }[]
  return list.find((u) => u.name === name)!.id
}

/** 방 밖 사람에게 이 방은 어느 길로도 열리지 않는다 */
async function expectLockedOut(page: Page, roomId: string, secret: string) {
  // 로딩 화면을 먼저 흘려보내므로 상태 코드는 200 일 수 있다 — 내려온 내용으로 본다
  const screen = await page.goto(`/chat/${roomId}`)
  expect(await screen?.text(), "방 화면 응답").not.toContain(secret)
  await expect(page.locator("[data-composer-pill]"), "방 화면 입력창").toHaveCount(0)
  await expect(page.getByText(secret), "방 화면 글").toHaveCount(0)
  expect((await page.request.get(`/api/chat/people-rooms/${roomId}`)).status(), "방 정보").toBe(404)
  const read = await page.request.get(`/api/chat/messages?roomId=${roomId}`)
  expect(read.ok(), "글 읽기").toBe(false)
  const write = await page.request.post("/api/chat/messages", { data: { roomId, content: "끼어들기" } })
  expect(write.ok(), "글 쓰기").toBe(false)
  expect((await page.request.post(`/api/chat/people-rooms/${roomId}/members`, { data: { userIds: [await userId(page, "사원3")] } })).status(), "초대").toBe(404)
  const list = await (await page.request.get("/api/chat/rooms")).text()
  expect(list, "방 목록").not.toContain(roomId)
  const search = await page.request.get(`/api/chat/search?roomId=${roomId}&q=${encodeURIComponent(secret)}`)
  expect(await search.text(), "검색").not.toContain(secret)
}

test("「사람과 대화」 에서 나와의 대화를 열어 글을 남기고, 다시 열면 같은 방이다", async ({ page }) => {
  await login(page, "팀장")
  await page.goto("/chat/new/people")
  await page.locator("[data-self-room]").click()
  // 아직 없으면 임시 방(주소 그대로) — 첫 글을 보내야 생긴다. 이미 있으면(다른 시험이 먼저 만들었다) 그 방으로 간다
  const draft = page.locator('[data-people-draft="DM"]')
  await expect.poll(async () => (await draft.count()) > 0 || /\/chat\/(?!new)[^/]+$/.test(page.url()), { timeout: 30_000 }).toBe(true)
  await expect(page.getByRole("heading", { name: "나와의 대화" })).toBeVisible()
  await expect(page.getByText("나만 보는 방이에요")).toBeVisible()

  const memo = `내 메모 ${Date.now()}`
  const box = page.locator("[data-composer-pill] textarea").first()
  await expect.poll(() => box.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps")))).toBe(true)
  await box.fill(memo)
  await box.press("Enter")
  await page.waitForURL(/\/chat\/(?!new)[^/]+$/, { timeout: 30_000 })
  const roomId = page.url().split("/").pop()!
  await expect(page.getByText(memo).first()).toBeVisible({ timeout: 30_000 })

  const again = await (await page.request.post("/api/chat/people-rooms", { data: { self: true } })).json()
  expect(again).toMatchObject({ roomId, existing: true })
  const list = await (await page.request.get("/api/chat/rooms")).text()
  expect(list).toContain(roomId)
  expect(list).toContain("나와의 대화")
})

test("거부 — 다른 사람은 나와의 대화에 들어오지 못하고, 자기 방은 따로 열린다", async ({ browser }) => {
  const owner = await as(browser, "팀장")
  const other = await as(browser, "사원2")
  const { roomId } = await (await owner.page.request.post("/api/chat/self-room")).json()
  const secret = `혼자 메모 ${Date.now()}`
  expect((await owner.page.request.post("/api/chat/messages", { data: { roomId, content: secret } })).ok()).toBe(true)

  await expectLockedOut(other.page, roomId, secret)

  const mine = await (await other.page.request.post("/api/chat/self-room")).json()
  expect(mine.roomId).not.toBe(roomId)
  expect(await (await owner.page.request.get(`/api/chat/people-rooms/${roomId}`)).json()).toMatchObject({ self: true, title: "나와의 대화" })
  await owner.ctx.close()
  await other.ctx.close()
})

test("거부 — 남의 1:1 에 들어오지 못한다", async ({ browser }) => {
  const a = await as(browser, "팀장")
  const b = await as(browser, "사원1")
  const outsider = await as(browser, "사원2")
  const roomId = await peopleRoomId(a.page, [await userId(a.page, "사원1")])
  const secret = `둘만 ${Date.now()}`
  expect((await a.page.request.post("/api/chat/messages", { data: { roomId, content: secret } })).ok()).toBe(true)
  expect((await b.page.request.get(`/api/chat/messages?roomId=${roomId}`)).ok(), "상대는 읽는다").toBe(true)
  await expectLockedOut(outsider.page, roomId, secret)
  for (const c of [a, b, outsider]) await c.ctx.close()
})

test("같은 상대의 1:1 은 어느 쪽이 열어도 그 방이고, 단체 대화는 새로 만든다", async ({ browser }) => {
  const a = await as(browser, "팀장")
  const b = await as(browser, "사원3")
  const first = { roomId: await peopleRoomId(a.page, [await userId(a.page, "사원3")]) }
  const mine = await (await a.page.request.post("/api/chat/people-rooms", { data: { userIds: [await userId(a.page, "사원3")] } })).json()
  const theirs = await (await b.page.request.post("/api/chat/people-rooms", { data: { userIds: [await userId(b.page, "팀장")] } })).json()
  expect(mine).toMatchObject({ roomId: first.roomId, existing: true })
  expect(theirs).toMatchObject({ roomId: first.roomId, existing: true })

  // 단톡방은 글 없이 열면 임시 방뿐(아무것도 만들지 않는다), 첫 글과 함께 열 때마다 새로 생긴다
  const ids = [await userId(a.page, "사원3"), await userId(a.page, "사원1")]
  const peek = await (await a.page.request.post("/api/chat/people-rooms", { data: { userIds: ids } })).json()
  expect(peek.roomId).toBeUndefined()
  expect(peek.draft).toMatchObject({ kind: "GROUP" })
  const g1 = await a.page.request.post("/api/chat/people-rooms", { data: { userIds: ids, message: { content: "하나" } } })
  const g2 = await a.page.request.post("/api/chat/people-rooms", { data: { userIds: ids, message: { content: "둘" } } })
  expect(g1.status()).toBe(201)
  expect(g2.status()).toBe(201)
  expect((await g2.json()).roomId).not.toBe((await g1.json()).roomId)
  await a.ctx.close()
  await b.ctx.close()
})

test.describe("격리된 시험 DB 에서만", () => {
  test.skip(process.env.E2E_ISOLATED !== "true", "카톡에서 옮겨 온 방을 DB 에 직접 넣는다")

  test("카톡에서 이식된 1:1 이 있으면 새 방을 만들지 않고 그 방을 연다", async ({ page }) => {
    const prisma = new PrismaClient()
    try {
      await login(page, "부팀장")
      const me = await userId(page, "부팀장")
      const peer = await userId(page, "사원3")
      const dmKey = dmKeyOf(me, peer)
      await prisma.chatRoom.deleteMany({ where: { dmKey } })
      // 이식 도구(import-tools/kakao-common.ts)가 만드는 모양 — id 가 kakao-dm-* 이고 만든 사람이 없다
      const roomId = `kakao-dm-시험-${Date.now()}`
      await prisma.chatRoom.create({
        data: { id: roomId, name: "부팀장, 사원3", kind: "DM", dmKey, members: { create: [{ userId: me }, { userId: peer }] } },
      })
      await page.goto("/chat/new/people")
      const res = await page.request.post("/api/chat/people-rooms", { data: { userIds: [peer] } })
      expect(res.status()).toBe(200)
      expect(await res.json()).toMatchObject({ roomId, kind: "DM", existing: true })
      expect(await prisma.chatRoom.count({ where: { kind: "DM", members: { every: { userId: { in: [me, peer] } } }, dmKey } })).toBe(1)
    } finally {
      await prisma.$disconnect()
    }
  })

  test("거부 — 나와의 대화에 붙은 파일은 다른 사람이 받지 못한다", async ({ browser }) => {
    const prisma = new PrismaClient()
    const owner = await as(browser, "팀장")
    const other = await as(browser, "사원2")
    try {
      const { roomId } = await (await owner.page.request.post("/api/chat/self-room")).json()
      const me = await userId(owner.page, "팀장")
      const message = await prisma.chatMessage.create({ data: { roomId, authorId: me, content: "첨부 시험" } })
      const file = await prisma.file.create({
        data: { name: "메모.png", path: "/x", size: 1, mimeType: "image/png", messageId: message.id, privateToUserId: me },
      })
      expect([403, 404]).toContain((await other.page.request.get(`/api/files/${file.id}/raw`)).status())
      expect((await other.page.request.get(`/api/files/${file.id}`)).ok()).toBe(false)
      expect(await (await other.page.request.get("/api/files")).text()).not.toContain(file.id)
      expect(await (await owner.page.request.get("/api/files")).text()).toContain(file.id)
    } finally {
      await prisma.$disconnect()
      await owner.ctx.close()
      await other.ctx.close()
    }
  })
})

/** 화면 캡처 — 보고서용(시험 결과에 붙는다) */
const shot = async (page: Page, name: string) => {
  const body = await page.screenshot({ animations: "disabled" })
  await test.info().attach(name, { body, contentType: "image/png" })
}

/** 「사람과 대화」 에서 사원1 · 사원2 를 골라 이름을 붙이고 단톡방 만들기 — 임시 방이 뜬다 */
async function draftGroup(page: Page, name: string) {
  await page.goto("/chat/new/people")
  const people = page.getByRole("list", { name: "구성원" })
  for (const n of ["사원1", "사원2"]) await people.getByRole("checkbox", { name: new RegExp(n) }).click()
  await page.getByLabel("단톡방 이름").fill(name)
  await page.getByRole("button", { name: "3명 단톡방 만들기" }).click()
  await expect(page.locator('[data-people-draft="GROUP"]')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole("heading", { name })).toBeVisible()
}

const roomsText = async (page: Page) => (await page.request.get("/api/chat/rooms")).text()

for (const device of ["PC", "폰"] as const) {
  test.describe(`단톡방은 첫 글과 함께 생기고, 이름은 참여자 누구나 바꾼다 — ${device} @chat${device === "폰" ? " @mobile" : ""}`, () => {
    if (device === "폰") test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    else test.use({ viewport: { width: 1440, height: 900 } })

    // 지키는 것(2026-12-09): 방을 고르기만 하고 떠나면 아무것도 남지 않는다. 첫 글을 보내면 방 · 글이 함께 생기고 그 방으로 간다.
    // 이름을 바꾸면 방에 「○○ 님이 방 이름을 …로 바꿨습니다」 가 남고, 비우면 참여자 이름 나열로 돌아간다
    test("임시 방 → 떠나면 없음 → 첫 글로 생김 → 이름 바꾸기 · 비우기", async ({ page }) => {
      await login(page, "팀장")
      const tag = device === "PC" ? "pc" : "phone"
      const gone = `떠난 방 ${tag} ${Date.now()}`
      await draftGroup(page, gone)
      expect(page.url()).toMatch(/\/chat\/new\/people$/)
      await shot(page, `room-draft-${tag}.png`)
      await page.goto("/chat")
      expect(await roomsText(page)).not.toContain(gone)

      const name = `첫 글 방 ${tag} ${Date.now()}`
      await draftGroup(page, name)
      const first = `안녕하세요 ${Date.now()}`
      const box = page.locator("[data-composer-pill] textarea").first()
      await expect.poll(() => box.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps")))).toBe(true)
      await box.fill(first)
      if (device === "PC") await box.press("Enter")
      else await page.getByRole("button", { name: "보내기" }).tap()
      await page.waitForURL(/\/chat\/(?!new)[^/]+$/, { timeout: 30_000 })
      const roomId = page.url().split("/").pop()!
      await expect(page.locator("[data-message-id]").filter({ hasText: first }).first()).toBeVisible({ timeout: 30_000 })
      expect(await roomsText(page)).toContain(name)
      await shot(page, `room-created-${tag}.png`)

      // 머리의 방 이름을 누르면 설정이 열린다 — 이름을 바꾸면 안내 한 줄
      const renamed = `바꾼 이름 ${tag} ${Date.now()}`
      await page.locator("[data-room-title-edit]").click()
      const dialog = page.getByRole("dialog")
      await dialog.getByLabel("방 이름").fill(renamed)
      await dialog.locator("[data-room-rename]").click()
      await expect(page.locator("[data-system-pill]").filter({ hasText: `팀장 님이 방 이름을 「${renamed}」(으)로 바꿨습니다` })).toBeVisible({ timeout: 30_000 })
      // 설정 창이 열려 있으면 뒤 화면은 접근성 트리에서 빠진다 — 닫고 머리를 본다
      await page.keyboard.press("Escape")
      await expect(dialog).toBeHidden()
      await expect(page.getByRole("heading", { name: renamed })).toBeVisible()
      await shot(page, `room-renamed-${tag}.png`)

      // 비우면 참여자 이름 나열
      await page.locator("[data-room-title-edit]").click()
      await dialog.getByLabel("방 이름").fill("")
      await dialog.locator("[data-room-rename]").click()
      await expect(page.locator("[data-system-pill]").filter({ hasText: "(으)로 바꿨습니다" }).last()).toContainText("사원1")
      const view = await (await page.request.get(`/api/chat/people-rooms/${roomId}`)).json()
      expect(view.name).toContain("사원1")
      expect(view.name).toContain("사원2")
    })
  })
}
