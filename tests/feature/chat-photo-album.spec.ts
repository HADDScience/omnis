/**
 * 채팅 사진 묶음(2026-12-14) — 카톡 「묶어 보내기」 처럼 여러 장이 정사각 격자 한 덩어리로 보인다.
 * 예전 글(사진 한 장씩 따로 보낸 글)은 같은 사람이 짧은 간격으로 연달아 보낸 것을 화면에서 합친다(lib/photo-album.ts). 2026-12-17 부터 여러 장을 고르면 한 글의 사진 묶음으로 보낸다(chat-panel sendFilesNow).
 * PC · 폰, 사람 방 · 업무 스레드에서 본다. 누르면 기존 뷰어로 묶음 전체를 넘겨 본다.
 * 사진 실물은 쓰지 않는다: /raw · /thumb 를 이 자리에서 만든 PNG 로 대신 받고, 올리기(/api/files POST)도 이 자리에서 파일 행만 만든다.
 */
import "dotenv/config"
import { randomUUID } from "node:crypto"
import sharp from "sharp"
import { expect, test, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
test.skip(!LOCAL_DB, "시험 DB 를 직접 고친다")
test.describe.configure({ mode: "serial" })

const prisma = LOCAL_DB ? new PrismaClient() : (null as unknown as PrismaClient)
const roomId = randomUUID()
const tag = `묶음시험${Date.now().toString(36)}`
const ids: Record<string, string[]> = {}
let taskId = ""
let png: Buffer

/** 사진 한 장짜리 글 — 채팅방이 사진을 보내는 모양 그대로 */
async function photoMessage(room: string, authorId: string, name: string, at: Date, task?: string) {
  const id = randomUUID()
  await prisma.chatMessage.create({ data: { id, roomId: room, authorId, content: "", createdAt: at, changedAt: at, taskId: task ?? null } })
  const fileId = randomUUID()
  await prisma.file.create({ data: { id: fileId, name, path: `/api/files/${fileId}/raw`, size: 2000, mimeType: "image/png", messageId: id, createdAt: at } })
  return id
}

test.beforeAll(async () => {
  const me = await prisma.user.findFirstOrThrow({ where: { name: "팀장" } })
  const a = await prisma.user.findFirstOrThrow({ where: { name: "사원1" } })
  png = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#7799cc" } }).png().toBuffer()
  await prisma.chatRoom.create({ data: { id: roomId, name: `${tag} 방`, kind: "GROUP", createdById: me.id, lastMessageAt: new Date(), members: { create: [{ userId: me.id }, { userId: a.id }] } } })
  const t0 = Date.now() - 20 * 60_000
  const at = (sec: number) => new Date(t0 + sec * 1000)
  await prisma.chatMessage.create({ data: { roomId, authorId: me.id, content: `${tag} 사진 보내 주세요`, createdAt: at(0), changedAt: at(0) } })
  // 사원1 이 세 장을 한 번에 — 글 세 개가 2초 간격으로
  ids.three = [await photoMessage(roomId, a.id, "하나.png", at(10)), await photoMessage(roomId, a.id, "둘.png", at(12)), await photoMessage(roomId, a.id, "셋.png", at(14))]
  // 글이 끼면 끊긴다
  await prisma.chatMessage.create({ data: { roomId, authorId: a.id, content: `${tag} 이건 따로`, createdAt: at(20), changedAt: at(20) } })
  // 팀장이 다섯 장 — 3장 줄 + 2장 줄
  ids.five = []
  for (let i = 0; i < 5; i++) ids.five.push(await photoMessage(roomId, me.id, `현장${i + 1}.png`, at(30 + i)))
  // 업무 스레드 — 같은 업무에 사원1 이 두 장
  const task = await prisma.task.create({ data: { name: `${tag} 업무`, slug: `${tag}-task`.toLowerCase(), instructorId: me.id, assignees: { create: [{ userId: a.id }] } } })
  taskId = task.id
  ids.task = [await photoMessage("default-room", a.id, "업무1.png", at(40), task.id), await photoMessage("default-room", a.id, "업무2.png", at(41), task.id)]
  // 4MB 넘는 사진(R2 로 바로 올라간 것, 2026-12-17 IMG_2206 4.8MB) — 파일 카드가 아니라 사진으로 보인다
  await prisma.chatMessage.create({ data: { roomId, authorId: a.id, content: `${tag} 큰 사진 앞`, createdAt: at(50), changedAt: at(50) } })
  ids.big = [await photoMessage(roomId, a.id, "IMG_2206.jpeg", at(52))]
  await prisma.file.updateMany({ where: { messageId: ids.big[0] }, data: { size: 5_069_386, mimeType: "image/jpeg" } })
  // 한 글에 열두 장(묶어 보내기) — 아홉 칸 + 「+3」
  await prisma.chatMessage.create({ data: { roomId, authorId: me.id, content: `${tag} 열두 장 앞`, createdAt: at(60), changedAt: at(60) } })
  const many = randomUUID()
  await prisma.chatMessage.create({ data: { id: many, roomId, authorId: me.id, content: "", createdAt: at(62), changedAt: at(62) } })
  for (let i = 0; i < 12; i++) {
    const fileId = randomUUID()
    await prisma.file.create({ data: { id: fileId, name: `열두${i + 1}.png`, path: `/api/files/${fileId}/raw`, size: 2000, mimeType: "image/png", messageId: many, createdAt: new Date(at(62).getTime() + i) } })
  }
  ids.many = [many]
})

test.afterAll(async () => {
  await prisma.file.deleteMany({ where: { message: { roomId } } })
  await prisma.chatMessage.deleteMany({ where: { roomId } })
  await prisma.chatRoom.deleteMany({ where: { id: roomId } })
  if (taskId) {
    await prisma.file.deleteMany({ where: { message: { taskId } } })
    await prisma.chatMessage.deleteMany({ where: { taskId } })
    await prisma.task.deleteMany({ where: { id: taskId } })
  }
  await prisma.$disconnect()
})

async function open(page: Page, path: string) {
  await page.route(/\/api\/files\/[^/]+\/(raw|thumb)/, (route) => route.fulfill({ status: 200, contentType: "image/png", body: png }))
  await login(page, "팀장")
  await page.goto(path)
}

// 보이는 것만 — 스트리밍 중에는 같은 줄이 숨은 조각(S:n)에 한 번 더 있다(로컬 운영 빌드에서 main 에서도 보인다)
const album = (page: Page, firstId: string) => page.locator(`[data-message-id="${firstId}"] [data-attachment-grid]`).filter({ visible: true })
/** 격자 칸 — [폭, 높이, 줄 위치] */
const tilesOf = (page: Page, firstId: string) =>
  album(page, firstId)
    .locator("[data-attachment-image]")
    .evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height), Math.round(r.top)] }))

function expectSquareRows(tiles: number[][], rows: number[]) {
  expect(tiles).toHaveLength(rows.reduce((a, b) => a + b, 0))
  for (const t of tiles) expect(Math.abs(t[0] - t[1]), `정사각 ${t}`).toBeLessThanOrEqual(1)
  const tops = [...new Set(tiles.map((t) => t[2]))]
  expect(tops.map((top) => tiles.filter((t) => t[2] === top).length)).toEqual(rows)
}

for (const [name, use] of [
  ["PC", { viewport: { width: 1440, height: 900 } }],
  ["폰", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }],
] as const) {
  test.describe(name, () => {
    test.use(use)

    test("사람 방 — 연달아 보낸 사진 글은 한 덩어리 격자, 글이 끼면 끊기고, 다섯 장은 3 + 2 줄", async ({ page }) => {
      await open(page, `/chat/${roomId}`)
      await expect(album(page, ids.three[0])).toBeVisible({ timeout: 30_000 })
      expect(await album(page, ids.three[0]).getAttribute("aria-label")).toBe("사진 3장")
      expectSquareRows(await tilesOf(page, ids.three[0]), [3])
      // 묶인 글은 말풍선 하나 — 이름 · 아바타가 한 번만, 나머지 글은 자리(앵커)만 남는다
      await expect(page.locator(`[data-message-id="${ids.three[0]}"][data-photo-album="3"]`).filter({ visible: true })).toHaveCount(1)
      for (const id of ids.three.slice(1)) await expect(page.locator(`[data-message-id="${id}"] [data-attachment-image]`).filter({ visible: true })).toHaveCount(0)
      expectSquareRows(await tilesOf(page, ids.five[0]), [3, 2])
      // 한 덩어리 — 칸 사이가 2px 이고 바깥 틀이 둥글다
      const box = await album(page, ids.five[0]).evaluate((el) => ({ gap: getComputedStyle(el).rowGap, radius: parseFloat(getComputedStyle(el).borderTopLeftRadius), overflow: getComputedStyle(el).overflow }))
      expect(box.gap).toBe("2px")
      expect(box.radius).toBeGreaterThan(0)
      expect(box.overflow).toBe("hidden")
      // 칸은 모서리를 둥글리지 않는다 — 한 덩어리로 보이게(폰 말풍선의 링크 모서리 규칙이 칸에 먹지 않는다)
      const radii = await album(page, ids.five[0]).locator("[data-attachment-image]").evaluateAll((els) => els.map((e) => getComputedStyle(e).borderTopLeftRadius))
      expect(new Set(radii)).toEqual(new Set(["0px"]))
    })

    test("묶음 사진을 누르면 뷰어가 묶음 전체를 넘겨 본다", async ({ page }) => {
      await open(page, `/chat/${roomId}`)
      await expect(album(page, ids.three[0])).toBeVisible({ timeout: 30_000 })
      await album(page, ids.three[0]).locator("[data-attachment-image]").nth(2).click()
      const v = page.getByRole("dialog", { name: "사진 보기" })
      await expect(v).toBeVisible()
      await expect(v).toContainText("3장 중 3번")
      await v.getByRole("button", { name: "1번째 사진" }).click()
      await expect(v).toContainText("3장 중 1번")
      await page.keyboard.press("Escape")
      await expect(v).toHaveCount(0)
    })

    test("업무 스레드 — 같은 사람이 연달아 보낸 사진은 한 덩어리", async ({ page }) => {
      await open(page, `/chat/task/${taskId}`)
      await expect(album(page, ids.task[0])).toBeVisible({ timeout: 30_000 })
      expectSquareRows(await tilesOf(page, ids.task[0]), [2])
    })
  })
}

for (const [name, use] of [
  ["PC", { viewport: { width: 1440, height: 900 } }],
  ["폰", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }],
] as const) {
  test.describe(`${name} — 큰 사진 · 열두 장`, () => {
    test.use(use)

    test("4MB 넘는 사진도 미리보기, 열두 장 한 글은 아홉 칸 + 「+3」 이고 뷰어로 열두 장을 넘겨 본다", async ({ page }) => {
      await open(page, `/chat/${roomId}`)
      const big = page.locator(`[data-message-id="${ids.big[0]}"]`).filter({ visible: true })
      await expect(big.locator("[data-attachment-image]")).toHaveCount(1, { timeout: 30_000 })
      await expect(big.locator("[data-file-card], [data-file-share]")).toHaveCount(0)
      const grid = album(page, ids.many[0])
      await expect(grid).toHaveAttribute("aria-label", "사진 12장")
      expectSquareRows(await tilesOf(page, ids.many[0]), [3, 3, 3])
      await expect(grid.locator("[data-album-more]")).toHaveText("+3")
      await grid.locator("[data-attachment-image]").last().click()
      const v = page.getByRole("dialog", { name: "사진 보기" })
      await expect(v).toContainText("12장 중 9번")
      await page.keyboard.press("ArrowRight")
      await expect(v).toContainText("12장 중 10번")
      await page.keyboard.press("Escape")
      await expect(v).toHaveCount(0)
    })
  })
}

/** 올리기(/api/files POST)를 이 자리에서 받는다 — 가짜 NAS 없이 파일 행만 만든다. gate 가 풀릴 때까지 응답을 미룬다 */
async function fakeUploads(page: Page, gate: () => Promise<void>) {
  const me = await prisma.user.findFirstOrThrow({ where: { name: "팀장" } })
  await page.route("**/api/files", async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    const body = route.request().postDataBuffer()?.toString("latin1") ?? ""
    const name = Buffer.from(/filename="([^"]+)"/.exec(body)?.[1] ?? "x.png", "latin1").toString("utf8")
    const mimeType = name.endsWith(".pdf") ? "application/pdf" : "image/png"
    await gate()
    const id = randomUUID()
    const row = await prisma.file.create({ data: { id, name, path: `/api/files/${id}/raw`, size: png.length, mimeType, privateToUserId: me.id } })
    await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify(row) }).catch(() => {})
  })
}

for (const [name, use] of [
  ["PC", { viewport: { width: 1440, height: 900 } }],
  ["폰", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }],
] as const) {
  test.describe(`${name} — 묶어 보내기`, () => {
    test.use(use)

    test("사진 넷 + PDF 하나를 고르면 사진은 한 글의 격자(가운데 X · 「n / 4」), PDF 는 따로. 다 올라가면 글 하나에 네 장", async ({ page }) => {
      let release!: () => void
      const opened = new Promise<void>((r) => (release = r))
      await fakeUploads(page, () => opened)
      await open(page, `/chat/${roomId}`)
      await page.locator("[data-message-id]").getByText(`${tag} 열두 장 앞`, { exact: true }).first().waitFor({ timeout: 30_000 })
      const names = [1, 2, 3, 4].map((n) => `${tag}-${name}-묶음${n}.png`)
      const pdf = `${tag}-${name}-문서.pdf`
      await page.locator("[data-composer-file-input]").first().setInputFiles([
        ...names.map((n) => ({ name: n, mimeType: "image/png", buffer: png })),
        { name: pdf, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF\n") },
      ])
      const sending = page.locator('[data-attachment-grid][data-album-uploading]').filter({ visible: true }).last()
      await expect(sending).toHaveAttribute("aria-label", "사진 4장")
      expectSquareRows(await sending.locator("[data-attachment-image]").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height), Math.round(r.top)] })), [2, 2])
      await expect(sending.locator("[data-album-count]")).toHaveText("0 / 4")
      const cancel = sending.locator("[data-album-cancel]")
      const box = await cancel.boundingBox()
      expect(box!.width).toBeGreaterThanOrEqual(44)
      // 격자 한가운데
      const g = await sending.boundingBox()
      expect(Math.abs(box!.x + box!.width / 2 - (g!.x + g!.width / 2))).toBeLessThanOrEqual(2)
      // PDF 는 격자 밖 파일 카드
      await expect(sending.getByText(pdf)).toHaveCount(0)
      release()
      await expect.poll(() => prisma.chatMessage.findMany({ where: { roomId, files: { some: { name: { in: names } } } }, select: { _count: { select: { files: true } } } }), { timeout: 30_000 }).toEqual([{ _count: { files: 4 } }])
      await expect.poll(() => prisma.chatMessage.count({ where: { roomId, files: { some: { name: pdf } } } }), { timeout: 30_000 }).toBe(1)
      const done = page.locator('[data-attachment-grid][aria-label="사진 4장"]').filter({ visible: true }).last()
      await expect(done.locator("[data-album-progress]")).toHaveCount(0, { timeout: 15_000 })
      await expect(done.locator("[data-attachment-image]")).toHaveCount(4)
    })

    test("올리는 중 가운데 X — 묶음 전체를 멈추고 말풍선을 거두며 글은 남지 않는다", async ({ page }) => {
      await fakeUploads(page, () => new Promise(() => {}))
      await open(page, `/chat/${roomId}`)
      await page.locator("[data-message-id]").getByText(`${tag} 열두 장 앞`, { exact: true }).first().waitFor({ timeout: 30_000 })
      const names = [1, 2, 3].map((n) => `${tag}-${name}-취소${n}.png`)
      await page.locator("[data-composer-photo-input]").first().setInputFiles(names.map((n) => ({ name: n, mimeType: "image/png", buffer: png })))
      const sending = page.locator('[data-attachment-grid][data-album-uploading]').filter({ visible: true }).last()
      await expect(sending.locator("[data-album-count]")).toHaveText("0 / 3")
      await sending.locator("[data-album-cancel]").click()
      await expect(page.locator('[data-attachment-grid][data-album-uploading]')).toHaveCount(0)
      expect(await prisma.chatMessage.count({ where: { roomId, files: { some: { name: { in: names } } } } })).toBe(0)
    })
  })
}
