import "dotenv/config"
import { test, expect, type Browser } from "@playwright/test"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { prisma } from "../../lib/db"
import { login } from "./_setup"

/**
 * 옴니스 코어 C3 — 관계 가리기 + 반영 + 채팅 점 · 카드. 실제 코드를 로컬 DB 에서 돌리고 모델만 가짜로(tests/feature/_collect-relate-run.ts).
 * 서버는 화면만 켠다(OMNIS_COLLECT_MARKS=on, OMNIS_COLLECT 는 끔 — CI · scripts/e2e-local.mjs).
 * 지키는 것(설계 2판 C-6 C3 행):
 * - 「12/10 발표」 → 「12/12 로 바뀜」 두 글 → 대기 제안 한 줄, 앞 제안은 대체됨. 채팅에 「12/10 → 12/12로 고쳤어요」
 * - 되돌리기: 앞 제안이 다시 대기로, 새 제안은 따로 남는다. 맞아요: 대기 제안 채택. 아니에요: 거절. 기록은 collect.answer
 * - 점은 그 글 · 그 제안을 볼 수 있는 사람에게만
 */
test.describe("관계 가리기 · 채팅 점과 카드", () => {
  const tag = randomUUID().slice(0, 8)
  const title = `시험 성과보고회 발표 ${tag}`
  const ids: string[] = []
  const roomIds: string[] = []
  let room = ""
  let author = ""
  let m1 = ""
  let m2 = ""
  let m3 = ""

  const collect = (id: string) =>
    JSON.parse(execFileSync("npx", ["tsx", "tests/feature/_collect-relate-run.ts", "--id", id, "--tag", tag], { encoding: "utf8", env: process.env }).trim().split("\n").at(-1)!) as {
      skipped: string | null
      outcomes: Record<string, number>
    }
  const props = () => prisma.proposal.findMany({ where: { title }, orderBy: { createdAt: "asc" } })
  const as = async (browser: Browser, name: "사원1" | "사원2") => {
    const ctx = await browser.newContext()
    const page = await ctx.newPage()
    await login(page, name)
    return { ctx, page }
  }
  const marks = async (page: import("@playwright/test").Page, roomId: string, msgIds: string[]) => {
    const res = await page.request.get(`/api/collect/marks?roomId=${roomId}&ids=${msgIds.join(",")}`)
    expect(res.ok()).toBe(true)
    return (await res.json()) as { on: boolean; marks: Record<string, { status: string; target?: { kind: string; id: string }; change?: { from: string; to: string } }> }
  }

  test.beforeAll(async () => {
    const [company, owner] = await Promise.all([
      prisma.chatRoom.findFirstOrThrow({ where: { kind: "COMPANY" }, select: { id: true } }),
      prisma.user.findFirstOrThrow({ where: { name: "사원1" }, select: { id: true } }),
    ])
    room = company.id
    author = owner.id
    m1 = (await prisma.chatMessage.create({ data: { roomId: room, authorId: author, content: `${title} 는 12/10 입니다. 발표 자료는 금요일까지 올려 주세요` } })).id
    ids.push(m1)
    const r = collect(m1)
    expect(r.skipped).toBeNull()
    expect(r.outcomes.created).toBe(1)
  })

  test.afterAll(async () => {
    const ps = await prisma.proposal.findMany({ where: { title: { contains: tag } }, select: { id: true, objectId: true } })
    await prisma.evidence.deleteMany({ where: { OR: [{ proposalId: { in: ps.map((p) => p.id) } }, { sourceId: { in: ids } }] } })
    await prisma.proposal.updateMany({ where: { id: { in: ps.map((p) => p.id) } }, data: { supersededById: null } })
    await prisma.proposal.deleteMany({ where: { id: { in: ps.map((p) => p.id) } } })
    await prisma.companyRecord.deleteMany({ where: { title: { contains: tag } } })
    await prisma.activityLog.deleteMany({ where: { OR: [{ id: { in: ids.map((id) => `collect-${id}`) } }, { entity: "COLLECT", entityId: { in: ids } }, { title: { contains: tag } }] } })
    await prisma.chatMessage.deleteMany({ where: { id: { in: ids } } })
    await prisma.chatRoomMember.deleteMany({ where: { roomId: { in: roomIds } } })
    await prisma.chatRoom.deleteMany({ where: { id: { in: roomIds } } })
    await prisma.$disconnect()
  })

  test("12/10 → 12/12 두 글: 대기 제안 한 줄, 바뀐 줄 · 되돌리기 · 맞아요", async ({ browser }) => {
    const { ctx, page } = await as(browser, "사원1")
    await page.goto(`/chat/${room}`)
    // 개발 서버는 첫 컴파일이 느리다 — 다른 채팅 시험(chat-quality)처럼 목록이 뜰 때까지 30초
    await page.locator('[role="log"][aria-label="채팅 메시지"]').first().waitFor({ timeout: 30_000 })
    // 첫 글의 점(대기 제안)
    await expect(page.locator(`[data-message-id="${m1}"] [data-collect-dot="applied"]`).first()).toBeVisible({ timeout: 20_000 })

    // 방을 연 뒤에 말이 바뀐다
    m2 = (await prisma.chatMessage.create({ data: { roomId: room, authorId: author, content: `${title} 날짜가 12/12 로 바뀌었습니다. 시간 · 장소는 그대로입니다` } })).id
    ids.push(m2)
    const r = collect(m2)
    expect(r.outcomes.created).toBe(1)
    let [p1, p2] = await props()
    expect(p1.status).toBe("superseded")
    expect(p1.supersededById).toBe(p2.id)
    expect(p2.status).toBe("pending")
    expect((await props()).filter((p) => p.status === "pending")).toHaveLength(1)

    const line = page.locator(`[data-message-id="${m2}"] [data-collect-change]`)
    await expect(line).toContainText("12/10", { timeout: 30_000 })
    await expect(line).toContainText("12/12로 고쳤어요")

    // 되돌리기 — 앞 제안이 다시 대기, 새 제안은 따로
    await line.getByRole("button", { name: "되돌리기" }).click()
    await expect(line).toHaveCount(0, { timeout: 10_000 })
    ;[p1, p2] = await props()
    expect([p1.status, p1.supersededById, p2.status]).toEqual(["pending", null, "pending"])
    const undo = await prisma.activityLog.findFirstOrThrow({ where: { entity: "COLLECT", entityId: m2 } })
    expect(undo.metadata).toMatchObject({ answer: "undo", relation: { from: "fix", to: "new" }, restored: p1.id, byAuthor: true })

    // 맞아요 — 대기 제안 채택(일반 등급 · 공개)
    await page.locator(`[data-message-id="${m2}"] [data-collect-dot="applied"]`).first().click()
    await page.getByRole("button", { name: "맞아요" }).click()
    await expect.poll(async () => (await prisma.proposal.findUniqueOrThrow({ where: { id: p2.id } })).status, { timeout: 10_000 }).toBe("accepted")
    const rec = await prisma.companyRecord.findFirstOrThrow({ where: { title: { contains: tag } } })
    expect(rec.startsOn?.toISOString().slice(0, 10)).toBe("2026-12-12")
    const confirm = await prisma.activityLog.findFirstOrThrow({ where: { entity: "COLLECT", entityId: m2, metadata: { path: ["answer"], equals: "confirm" } } })
    expect(confirm.metadata).toMatchObject({ accepted: true, byAuthor: true, target: { kind: "proposal", id: p2.id } })
    // 채택한 뒤 점은 연혁을 가리킨다
    const after = await marks(page, room, [m2])
    expect(after.marks[m2]?.target).toEqual({ kind: "record", id: rec.id })
    await ctx.close()
  })

  test("점은 그 제안을 볼 수 있는 사람에게만 · 아니에요는 거절", async ({ browser }) => {
    // 근거 범위가 1:1 방(사원1)인 제안을 전사방 글에 잇는다
    const dm = await prisma.chatRoom.create({ data: { name: `시험 1:1 ${tag}`, kind: "OMNIS_DM", createdById: author, members: { create: [{ userId: author }] } } })
    roomIds.push(dm.id)
    m3 = (await prisma.chatMessage.create({ data: { roomId: room, authorId: author, content: `비공개 근거 시험 ${tag}` } })).id
    ids.push(m3)
    const version = (await prisma.objectType.findUniqueOrThrow({ where: { key: "record" } })).version
    const payload = { title: `시험 비공개 ${tag}`, kind: "forum", grade: "general", confidential: false, starts_on: "2026-12-20", period_raw: null, organizer: null }
    await prisma.proposal.create({
      data: {
        typeKey: "record", op: "create", status: "pending", payload, original: payload, title: `시험 비공개 ${tag}`, reason: "시험", schemaVersion: version,
        visibility: [`room:${dm.id}`], needsWiden: true, trigger: "classify",
        evidence: { create: [{ typeKey: "record", sourceKind: "chat_message", sourceId: m3, quote: "비공개 근거", quoteHash: "x", visibility: [`room:${dm.id}`] }] },
      },
    })

    const one = await as(browser, "사원1")
    const two = await as(browser, "사원2")
    expect((await marks(one.page, room, [m3])).marks[m3]?.status).toBe("applied")
    expect((await marks(two.page, room, [m3])).marks[m3]).toBeUndefined()
    // 볼 수 없는 제안에는 답할 수 없다
    const denied = await two.page.request.post("/api/collect/answer", { data: { messageId: m3, answer: { kind: "confirm" } } })
    expect(denied.status()).toBe(404)
    // 1:1 방에 없는 사람은 그 방 점을 묻지 못한다
    expect((await marks(two.page, dm.id, [m3])).marks).toEqual({})

    // 아니에요 — 사원2 가 볼 수 있는 전사방 제안(m1 의 대기 제안)을 거절
    const p1 = (await props())[0]
    expect(p1.status).toBe("pending")
    const no = await two.page.request.post("/api/collect/answer", { data: { messageId: m1, answer: { kind: "reject" } } })
    expect(no.ok()).toBe(true)
    expect((await prisma.proposal.findUniqueOrThrow({ where: { id: p1.id } })).status).toBe("rejected")
    const log = await prisma.activityLog.findFirstOrThrow({ where: { entity: "COLLECT", entityId: m1 } })
    expect(log.metadata).toMatchObject({ answer: "reject", reason: "채팅에서 아니라고 함", byAuthor: false })
    expect((await marks(two.page, room, [m1])).marks[m1]).toBeUndefined()
    await one.ctx.close()
    await two.ctx.close()
  })
})
