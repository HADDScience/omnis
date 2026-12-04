import "dotenv/config"
import { test, expect } from "@playwright/test"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { prisma } from "../../lib/db"
import { login } from "./_setup"

/**
 * 옴니스 코어 C1 — 분류 원천에 옴니스 1:1 방의 본인 글을 넣는다(OMNIS_CLASSIFY_SOURCES=company,omnis).
 * 실제 분류 코드를 로컬 DB 에서 돌리고, 모델만 가짜로 바꾼다(tests/feature/_classify-run.ts — Gemini 를 부르지 않는다).
 * 지키는 것: 1:1 방 글로 만든 제안은 그 방 사람(사원1)만 보고 사원2 에게는 없다. 늘 사람이 보고(자동 승인 없음),
 * 채택 화면에 「전사에 공개」 안내가 붙는다. 옴니스의 답 · 단톡방 글은 읽지 않는다. 기본값(company)에서는 1:1 방 글을 읽지 않는다.
 */
test.describe("분류 원천 — 옴니스 1:1 방의 본인 글", () => {
  const tag = randomUUID().slice(0, 8)
  const title = `시험 혁신상 수상 ${tag}`
  const content = `오늘 시험 혁신상 ${tag} 을 받았습니다. 시상은 2031-03-04 에 있었습니다`
  const roomIds: string[] = []
  const messageIds: string[] = []
  let human = ""
  let aiReply = ""
  let groupPost = ""
  let since = ""

  /** 분류 한 번 — 결과(읽은 글 id · 만든 제안 수) */
  const run = (sources: string, apply = false) => {
    const out = execFileSync("npx", ["tsx", "tests/feature/_classify-run.ts", "--tag", tag, "--title", title, "--since", since, "--sources", sources, ...(apply ? ["--apply"] : [])], {
      encoding: "utf8",
      env: process.env,
    })
    return JSON.parse(out.trim().split("\n").at(-1)!) as { msgIds: string[]; actions: number; applied: { created: number; autoApplied: number } | null }
  }

  test.beforeAll(async () => {
    const [owner, system] = await Promise.all([
      prisma.user.findFirstOrThrow({ where: { name: "사원1" }, select: { id: true } }),
      prisma.user.upsert({ where: { id: "system" }, update: {}, create: { id: "system", name: "Omnis", passwordHash: "!", role: "MEMBER", isActive: false, position: "시스템" }, select: { id: true } }),
    ])
    since = new Date(Date.now() - 1000).toISOString()
    const dm = await prisma.chatRoom.create({ data: { name: `시험 1:1 ${tag}`, kind: "OMNIS_DM", createdById: owner.id, members: { create: [{ userId: owner.id }] } } })
    const group = await prisma.chatRoom.create({ data: { name: `시험 단톡 ${tag}`, kind: "GROUP", members: { create: [{ userId: owner.id }] } } })
    roomIds.push(dm.id, group.id)
    human = (await prisma.chatMessage.create({ data: { roomId: dm.id, authorId: owner.id, content } })).id
    aiReply = (await prisma.chatMessage.create({ data: { roomId: dm.id, authorId: system.id, content: `축하드립니다. ${content}` } })).id
    groupPost = (await prisma.chatMessage.create({ data: { roomId: group.id, authorId: owner.id, content: `단톡에도 ${content}` } })).id
    messageIds.push(human, aiReply, groupPost)
  })

  test.afterAll(async () => {
    const props = await prisma.proposal.findMany({ where: { title: { contains: tag } }, select: { id: true } })
    await prisma.evidence.deleteMany({ where: { proposalId: { in: props.map((p) => p.id) } } })
    await prisma.proposal.deleteMany({ where: { id: { in: props.map((p) => p.id) } } })
    await prisma.chatMessage.deleteMany({ where: { id: { in: messageIds } } })
    await prisma.chatRoomMember.deleteMany({ where: { roomId: { in: roomIds } } })
    await prisma.chatRoom.deleteMany({ where: { id: { in: roomIds } } })
    await prisma.$disconnect()
  })

  test("기본(company)은 1:1 방 글을 읽지 않고, omnis 를 넣으면 본인 글만 읽는다", async () => {
    const off = run("company")
    expect(off.msgIds).not.toContain(human)
    expect(off.actions).toBe(0)

    const on = run("company,omnis")
    expect(on.msgIds).toContain(human)
    expect(on.msgIds).not.toContain(aiReply)
    expect(on.msgIds).not.toContain(groupPost)
  })

  test("1:1 방 글로 만든 제안은 사원1 만 보고, 사원2 에게는 없다", async ({ browser }) => {
    const r = run("company,omnis", true)
    expect(r.applied?.created).toBe(1)
    expect(r.applied?.autoApplied).toBe(0)

    const p = await prisma.proposal.findFirstOrThrow({ where: { title }, include: { evidence: true } })
    expect(p.status).toBe("pending")
    expect(p.needsWiden).toBe(true)
    expect(p.visibility).toContain(`room:${roomIds[0]}`)
    expect(p.evidence.length).toBeGreaterThan(0)
    expect(p.evidence.every((e) => e.sourceId === human)).toBe(true)

    const listAs = async (name: "사원1" | "사원2") => {
      const ctx = await browser.newContext()
      const page = await ctx.newPage()
      await login(page, name)
      const res = await page.request.get(`/api/proposals?type=record`)
      expect(res.ok()).toBe(true)
      const titles = ((await res.json()) as { proposals: { title: string }[] }).proposals.map((x) => x.title)
      return { ctx, page, titles }
    }

    const other = await listAs("사원2")
    expect(other.titles).not.toContain(title)
    await other.ctx.close()

    const owner = await listAs("사원1")
    expect(owner.titles).toContain(title)
    await owner.page.goto("/proposals?type=record")
    const card = owner.page.locator("article", { hasText: title })
    await expect(card.getByText("근거 범위 좁음")).toBeVisible()
    await expect(card.getByText("채택하면 이 내용이 전사에 공개됩니다")).toBeVisible()
    await owner.ctx.close()
  })
})
