import "dotenv/config"
import { test, expect } from "@playwright/test"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { prisma } from "../../lib/db"
import { login } from "./_setup"

/**
 * 방별 수집 설정(2026-12-08) — 방 서랍 「설정」 의 수집 토글 · PATCH /api/chat/rooms/[roomId]/collect · 분류 원천.
 * 지키는 것: 단톡방은 기본 끔이라 분류가 읽지 않고, 참여자가 켜면 읽는다(옴니스 답은 빼고, 카톡 바깥 사람 글은 넣고).
 * 참여자가 아니면 없는 방과 같고(404), 전사방은 관리자만 바꾼다(403). 바꾸면 ActivityLog(room.collect)가 남는다.
 * 분류는 tests/feature/_classify-run.ts — 모델을 가짜로 바꿔 Gemini 를 부르지 않는다.
 */
test.describe("방별 수집 설정", () => {
  const tag = randomUUID().slice(0, 8)
  const title = `시험 방수집 수상 ${tag}`
  const content = `오늘 시험 방수집 상 ${tag} 을 받았습니다. 시상은 2031-05-06 에 있었습니다`
  let groupId = ""
  let post = ""
  let aiReply = ""
  let kakaoPost = ""
  let speakerId = ""
  let since = ""

  const run = () => {
    const out = execFileSync("npx", ["tsx", "tests/feature/_classify-run.ts", "--tag", tag, "--title", title, "--since", since, "--sources", "company"], { encoding: "utf8", env: process.env })
    return JSON.parse(out.trim().split("\n").at(-1)!) as { msgIds: string[] }
  }

  test.beforeAll(async () => {
    const [owner, system] = await Promise.all([
      prisma.user.findFirstOrThrow({ where: { name: "사원1" }, select: { id: true } }),
      prisma.user.upsert({ where: { id: "system" }, update: {}, create: { id: "system", name: "Omnis", passwordHash: "!", role: "MEMBER", isActive: false, position: "시스템" }, select: { id: true } }),
    ])
    since = new Date(Date.now() - 1000).toISOString()
    const group = await prisma.chatRoom.create({ data: { name: `시험 수집방 ${tag}`, kind: "GROUP", members: { create: [{ userId: owner.id }] } } })
    groupId = group.id
    post = (await prisma.chatMessage.create({ data: { roomId: group.id, authorId: owner.id, content } })).id
    aiReply = (await prisma.chatMessage.create({ data: { roomId: group.id, authorId: system.id, content: `축하드립니다. ${content}` } })).id
    // 카톡에서 옮긴 바깥 사람 글 — 작성자는 system, 화자가 따로 있다(import-tools). 옴니스 답과 달리 읽어야 한다
    speakerId = (await prisma.externalSpeaker.create({ data: { id: `test-speaker-${tag}`, name: `시험 바깥사람 ${tag}` } })).id
    kakaoPost = (await prisma.chatMessage.create({ data: { roomId: group.id, authorId: system.id, externalSpeakerId: speakerId, content: `바깥에서 본 ${content}` } })).id
  })

  test.afterAll(async () => {
    await prisma.activityLog.deleteMany({ where: { action: "room.collect", entityId: groupId } })
    await prisma.chatMessage.deleteMany({ where: { roomId: groupId } })
    await prisma.chatRoomMember.deleteMany({ where: { roomId: groupId } })
    await prisma.chatRoom.deleteMany({ where: { id: groupId } })
    await prisma.externalSpeaker.deleteMany({ where: { id: speakerId } })
    await prisma.$disconnect()
  })

  test("단톡방은 기본 끔 — 참여자가 서랍에서 켜면 분류가 읽고, 기록이 남는다", async ({ page }) => {
    expect(run().msgIds).not.toContain(post)

    await login(page, "사원1")
    await page.goto(`/chat/${groupId}`)
    await page.locator("[data-room-drawer-button]").click()
    await page.getByRole("tab", { name: "설정" }).click()
    const toggle = page.locator("[data-room-collect]").getByRole("switch", { name: "수집" })
    await expect(toggle).not.toBeChecked()
    await toggle.click()
    await expect(toggle).toBeChecked()
    await expect.poll(async () => (await prisma.chatRoom.findUniqueOrThrow({ where: { id: groupId } })).collect).toBe(true)

    const log = await prisma.activityLog.findFirstOrThrow({ where: { action: "room.collect", entityId: groupId } })
    expect(log.title).toContain("끔 → 켬")

    const on = run()
    expect(on.msgIds).toContain(post)
    expect(on.msgIds).not.toContain(aiReply)
    expect(on.msgIds).toContain(kakaoPost)
  })

  test("참여자가 아니면 404, 전사방은 관리자만", async ({ browser }) => {
    const as = async (name: "사원1" | "사원2" | "팀장") => {
      const ctx = await browser.newContext()
      const page = await ctx.newPage()
      await login(page, name)
      return { ctx, page }
    }
    const other = await as("사원2")
    expect((await other.page.request.patch(`/api/chat/rooms/${groupId}/collect`, { data: { collect: false } })).status()).toBe(404)
    expect((await other.page.request.get(`/api/chat/rooms/${groupId}/collect`)).status()).toBe(404)
    const company = await other.page.request.get(`/api/chat/rooms/default-room/collect`)
    expect(company.ok()).toBe(true)
    expect(await company.json()).toMatchObject({ collect: true, isDefault: true, canEdit: false })
    expect((await other.page.request.patch(`/api/chat/rooms/default-room/collect`, { data: { collect: false } })).status()).toBe(403)
    await other.ctx.close()

    const admin = await as("팀장")
    const view = await admin.page.request.get(`/api/chat/rooms/default-room/collect`)
    expect(await view.json()).toMatchObject({ canEdit: true })
    await admin.ctx.close()
  })
})
