/**
 * 채팅 사진 묶음(2026-12-14) — 카톡 「묶어 보내기」 처럼 여러 장이 정사각 격자 한 덩어리로 보인다.
 * 채팅방은 고른 사진을 한 장씩 따로 보내므로(chat-panel sendFilesNow), 같은 사람이 짧은 간격으로 연달아 보낸 사진만 글을 화면에서 합친다(lib/photo-album.ts).
 * PC · 폰, 사람 방 · 업무 스레드에서 본다. 누르면 기존 뷰어로 묶음 전체를 넘겨 본다.
 * 사진 실물은 쓰지 않는다: /raw · /thumb 를 이 자리에서 만든 PNG 로 대신 받는다. 올리는 중 칸은 가짜 NAS 가 있을 때만(E2E_FAKE_NAS_URL).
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

test.describe("올리는 중", () => {
  test.skip(!process.env.E2E_FAKE_NAS_URL, "가짜 NAS 가 없다(E2E_FAKE_NAS_URL)")
  test.use({ viewport: { width: 1440, height: 900 } })

  test("여러 장을 고르면 올리는 동안에도 한 덩어리 격자 안에서 칸마다 「업로드 중」, 다 올라가도 그대로 한 덩어리", async ({ page }) => {
    await page.route("**/api/files", async (route) => {
      if (route.request().method() !== "POST") return route.fallback()
      await new Promise((r) => setTimeout(r, 2500))
      await route.continue().catch(() => {})
    })
    await open(page, `/chat/${roomId}`)
    await page.locator("[data-message-id]").getByText(`${tag} 사진 보내 주세요`, { exact: true }).waitFor({ timeout: 30_000 })
    const names = ["올림1.png", "올림2.png", "올림3.png"].map((n) => `${tag}-${n}`)
    await page.locator("[data-composer-photo-input]").first().setInputFiles(names.map((name) => ({ name, mimeType: "image/png", buffer: png })))
    const uploading = page.locator("[data-attachment-grid]").filter({ hasText: "업로드 중" }).last()
    await expect(uploading).toBeVisible()
    expect(await uploading.getAttribute("aria-label")).toBe("사진 3장")
    await expect(uploading.locator("[data-attachment-image]")).toHaveCount(3)
    // 다 올라가면 글 세 개 — 화면에서는 여전히 한 덩어리
    await expect.poll(() => prisma.chatMessage.count({ where: { roomId, files: { some: { name: { in: names } } } } }), { timeout: 30_000 }).toBe(3)
    const done = page.locator('[data-attachment-grid][aria-label="사진 3장"]').last()
    await expect(done).not.toContainText("업로드 중", { timeout: 15_000 })
    await expect(done.locator("[data-attachment-image]")).toHaveCount(3)
  })
})
