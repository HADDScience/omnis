/**
 * 채팅 목록의 옴니스 방 아이콘 — 여럿이 쓰는 방은 사람 하나를 겹치고, 무지개 테두리는 실행 중일 때만 보이고 돈다.
 * 방 · 실행을 시험 DB 에 직접 넣는다 — 로컬 DB(CI · e2e-local)에서만 돈다.
 */
import { randomUUID } from "node:crypto"
import { expect, test, type Browser, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login, type DemoUser } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
test.skip(!LOCAL_DB, "시험 DB 를 직접 고친다")

const prisma = LOCAL_DB ? new PrismaClient() : (null as unknown as PrismaClient)
const ids = { solo: randomUUID(), soloRun: randomUUID(), shared: randomUUID(), sharedRun: randomUUID(), other: randomUUID() }
const user = new Map<string, string>()

async function startRun(roomId: string, by: DemoUser) {
  const run = await prisma.agentRun.create({
    data: { roomId, userId: user.get(by)!, questionMessageId: randomUUID(), model: "test:none", messages: [] },
  })
  return run.id
}
const setStatus = (id: string, status: "RUNNING" | "AWAITING_APPROVAL" | "DONE") => prisma.agentRun.update({ where: { id }, data: { status } })

const row = (page: Page, id: string) => page.locator(`a[href="/chat/${id}"]`).filter({ visible: true }).first()
const ring = (page: Page, id: string) => row(page, id).locator("[data-omnis-running]")

async function open(browser: Browser, by: DemoUser, opt: { phone?: boolean; dark?: boolean; still?: boolean } = {}) {
  const ctx = await browser.newContext({
    ...(opt.phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } }),
    deviceScaleFactor: 2,
    colorScheme: opt.dark ? "dark" : "light",
    reducedMotion: opt.still ? "reduce" : "no-preference",
  })
  await ctx.addInitScript((dark) => {
    localStorage.setItem("theme", dark ? "dark" : "light")
    localStorage.setItem("omnis:nudge-off:install", "1")
    localStorage.setItem("omnis:nudge-off:push", "1")
  }, !!opt.dark)
  const page = await ctx.newPage()
  await login(page, by)
  await page.goto("/chat")
  await row(page, ids.shared).waitFor({ timeout: 30_000 })
  return { ctx, page }
}

/** 무지개 테두리가 실제로 그려졌는가 · 도는가 */
const border = (page: Page, id: string) =>
  row(page, id).evaluate((el) => {
    const icon = el.querySelector(".ai-rainbow-border")
    if (!icon) return null
    const s = getComputedStyle(icon, "::before")
    return { painted: s.backgroundImage.includes("conic-gradient"), animation: s.animationName }
  })

test.describe("채팅 목록 옴니스 방 아이콘 @chat", () => {
  test.describe.configure({ mode: "serial" })

  test.beforeAll(async () => {
    for (const u of await prisma.user.findMany({ where: { name: { in: ["팀장", "사원1", "사원2"] } }, select: { id: true, name: true } })) user.set(u.name, u.id)
    const at = Date.now()
    const room = (id: string, name: string, people: DemoUser[], order: number) =>
      prisma.chatRoom.create({
        data: {
          id, name, kind: "OMNIS_DM", createdById: user.get(people[0])!, lastMessageAt: new Date(at + 60_000 - order * 1000),
          members: { create: people.map((p, i) => ({ userId: user.get(p)!, joinedAt: new Date(at + i) })) },
        },
      })
    await room(ids.solo, "혼자 · 멈춤", ["팀장"], 0)
    await room(ids.soloRun, "혼자 · 실행", ["팀장"], 1)
    await room(ids.shared, "여럿 · 멈춤", ["사원1", "팀장"], 2)
    await room(ids.sharedRun, "여럿 · 실행", ["사원1", "팀장"], 3)
    await room(ids.other, "남의 방", ["사원2"], 4)
  })

  test.afterEach(async () => {
    await prisma.agentRun.deleteMany({ where: { roomId: { in: Object.values(ids) } } })
  })

  test.afterAll(async () => {
    await prisma?.chatRoom.deleteMany({ where: { id: { in: Object.values(ids) } } })
    await prisma?.$disconnect()
  })

  // 지키는 것: 여럿이 쓰는 방만 옴니스 아이콘 + 주인 얼굴 하나를 단톡방과 같은 자리에 겹치고, 멈춘 방에는 테두리가 없다
  test("여럿이 쓰는 방은 겹친 아이콘, 멈추면 테두리가 없다", async ({ browser }) => {
    const { ctx, page } = await open(browser, "팀장", { phone: true })
    const faces = row(page, ids.shared).locator("[data-omnis-faces]")
    await expect(faces).toBeVisible()
    await expect(row(page, ids.solo).locator("[data-omnis-faces]")).toHaveCount(0)
    const g = await faces.evaluate((el) => {
      const [a, b] = [...el.children].map((c) => c.getBoundingClientRect())
      const f = el.getBoundingClientRect()
      return { frame: f.width, n: el.children.length, sizes: [a.width, b.width], overlap: a.right - b.left, left: a.left - f.left, right: f.right - b.right, icon: !!el.children[0].querySelector("svg"), face: el.children[1].textContent }
    })
    expect(g).toMatchObject({ frame: 47, n: 2, sizes: [31, 31], left: 0, right: 0, icon: true })
    expect(g.overlap).toBeGreaterThan(0)
    expect(g.face).toBeTruthy()
    for (const id of [ids.solo, ids.shared]) expect(await border(page, id)).toBeNull()
    await ctx.close()
  })

  // 지키는 것: 남이 시킨 실행도 새로고침 없이 켜지고, 승인 대기 · 끝남 · 5분 넘은 실행이면 꺼진다. 걸린 시간을 보고서에 남긴다
  test("실행하면 돌고, 승인 대기 · 끝 · 죽은 실행이면 사라진다", async ({ browser }, info) => {
    test.setTimeout(120_000)
    const { ctx, page } = await open(browser, "팀장")
    const on: number[] = []
    const off: number[] = []
    for (let i = 0; i < 6; i++) {
      await page.waitForTimeout(i * 470)
      let t = Date.now()
      const id = await startRun(ids.shared, "사원1")
      await expect(ring(page, ids.shared)).toHaveCount(1, { timeout: 8000 })
      on.push(Date.now() - t)
      if (i === 0) expect(await border(page, ids.shared)).toEqual({ painted: true, animation: "ai-rainbow-spin" })
      expect(await border(page, ids.solo)).toBeNull()
      await page.waitForTimeout(i * 330)
      t = Date.now()
      if (i === 5) await prisma.$executeRaw`UPDATE "AgentRun" SET "updatedAt" = now() - interval '1 day' WHERE id = ${id}`
      else await setStatus(id, i % 2 ? "AWAITING_APPROVAL" : "DONE")
      await expect(ring(page, ids.shared)).toHaveCount(0, { timeout: 8000 })
      off.push(Date.now() - t)
      expect(await border(page, ids.shared)).toBeNull()
      await prisma.agentRun.deleteMany({ where: { id } })
    }
    const api = await page.evaluate(async () => {
      const out: number[] = []
      for (let i = 0; i < 10; i++) {
        const t = performance.now()
        await (await fetch("/api/chat/rooms/running")).json()
        out.push(Math.round(performance.now() - t))
      }
      return out
    })
    await info.attach("latency", { body: JSON.stringify({ on, off, api }), contentType: "application/json" })
    await ctx.close()
  })

  // 지키는 것: 참여자가 아닌 사람 · 지운 방에는 실행 여부가 나가지 않는다
  test("참여자가 아닌 방의 실행은 나가지 않는다", async ({ browser }) => {
    await startRun(ids.other, "사원2")
    await startRun(ids.shared, "사원1")
    const { ctx, page } = await open(browser, "팀장")
    const mine = await (await page.request.get("/api/chat/rooms/running")).json()
    expect(mine.rooms).toEqual([ids.shared])
    const key = { userId: user.get("팀장")!, roomKey: `room:${ids.shared}` }
    await prisma.chatRoomPref.upsert({ where: { userId_roomKey: key }, create: { ...key, hiddenAt: new Date() }, update: { hiddenAt: new Date() } })
    expect((await (await page.request.get("/api/chat/rooms/running")).json()).rooms).toEqual([])
    await prisma.chatRoomPref.deleteMany({ where: key })
    await ctx.close()
    const out = await browser.newContext()
    const p = await out.newPage()
    await login(p, "사원2")
    expect((await (await p.request.get("/api/chat/rooms/running")).json()).rooms).toEqual([ids.other])
    await out.close()
  })

  // 지키는 것: 서버 답이 끊기면 옛 답으로 계속 돌지 않는다. 움직임을 줄인 기기는 테두리만 보인다
  test("답이 끊기면 멈추고, 움직임 줄이기면 돌지 않는다", async ({ browser }) => {
    test.setTimeout(90_000)
    await startRun(ids.shared, "사원1")
    const { ctx, page } = await open(browser, "팀장", { still: true })
    await expect(ring(page, ids.shared)).toHaveCount(1, { timeout: 8000 })
    expect(await border(page, ids.shared)).toEqual({ painted: true, animation: "none" })
    await page.route("**/api/chat/rooms/running", (r) => r.abort())
    await expect(ring(page, ids.shared)).toHaveCount(0, { timeout: 20_000 })
    await ctx.close()
  })

  // 지키는 것: 폰 · PC × 밝음 · 어두움에서 네 모양이 다 그려진다(캡처를 보고서에 남긴다)
  for (const phone of [true, false])
    for (const dark of [false, true])
      test(`네 모양 — ${phone ? "폰" : "PC"} ${dark ? "어두움" : "밝음"}`, async ({ browser }, info) => {
        await startRun(ids.soloRun, "팀장")
        await startRun(ids.sharedRun, "사원1")
        const { ctx, page } = await open(browser, "팀장", { phone, dark })
        for (const id of [ids.soloRun, ids.sharedRun]) await expect(ring(page, id)).toHaveCount(1, { timeout: 8000 })
        for (const id of [ids.solo, ids.shared]) await expect(ring(page, id)).toHaveCount(0)
        expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(dark)
        // 얼굴 뒤의 테두리가 비치지 않는다 — 불투명한 바탕을 깐다
        const back = await row(page, ids.sharedRun).locator("[data-omnis-faces] > :nth-child(2)").evaluate((el) => {
          const c = getComputedStyle(el).backgroundColor
          return { same: c === getComputedStyle(document.body).backgroundColor, clear: c === "rgba(0, 0, 0, 0)" || c.includes("/") }
        })
        expect(back).toEqual({ same: true, clear: false })
        const a = (await row(page, ids.solo).boundingBox())!
        const b = (await row(page, ids.sharedRun).boundingBox())!
        const shot = await page.screenshot({ clip: { x: a.x, y: a.y, width: Math.min(a.width, 420), height: b.y + b.height - a.y } })
        await info.attach(`shot-${phone ? "phone" : "pc"}-${dark ? "dark" : "light"}`, { body: shot, contentType: "image/png" })
        await ctx.close()
      })
})
