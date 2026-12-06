/**
 * 옴니스가 먼저 묻는 통로(PR3) — 아침 묶음이 옴니스 방에 카드를 남기고, 카드 · MCP 도구가 같은 답을 낸다.
 * 같은 일로 두 번 묻지 않고, 두 번 눌러도 뒷일은 한 번이다.
 *
 *   pnpm run test:e2e:local tests/feature/omnis-proactive.spec.ts
 *
 * 서버는 OMNIS_PROACTIVE=on · CRON_SECRET 시험 자리값으로 돈다(scripts/e2e-local.mjs · CI).
 * 받는 사람(기능 스위치 proactive.users — 가짜 Global Config)은 이 시험이 관리자 API 로 넣고 지운다 — 다른 시험에는 카드가 생기지 않는다.
 * 관리자 API 로 바꿔야 서버의 30초 캐시가 바로 비워진다(lib/flags.ts).
 */
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login, quickLogin } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
const CRON = process.env.CRON_SECRET ?? ""
const SHOTS = process.env.PROACTIVE_SHOTS_DIR

test.describe.configure({ mode: "serial" })

test.describe("옴니스가 먼저 묻기 @chat", () => {
  test.skip(!LOCAL_DB || !CRON, "DB 에 직접 넣고 크론을 부른다")
  const prisma = new PrismaClient()
  const stamp = Date.now()
  const nameA = `먼저 묻기 A ${stamp}`
  const nameB = `먼저 묻기 B ${stamp}`
  let userId = ""
  let taskA = ""
  let taskB = ""
  let token = ""

  const morning = (request: APIRequestContext) => request.get("/api/cron/morning", { headers: { authorization: `Bearer ${CRON}` } })

  async function mcp(request: APIRequestContext, name: string, args: Record<string, unknown>) {
    const res = await request.post("/api/ip-mcp", {
      headers: { authorization: `Bearer ${token}` },
      data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    })
    expect(res.ok()).toBe(true)
    const body = (await res.json()) as { result?: { content?: { text: string }[] } }
    return body.result?.content?.map((c) => c.text).join("\n") ?? ""
  }

  /** 받는 사람 바꾸기 — 관리자(팀장)로 /api/admin/flags. null 이면 저장값을 지운다 */
  async function setReceivers(browser: Browser, ids: string[] | null) {
    const admin = await browser.newPage()
    await quickLogin(admin, "팀장")
    const res = await admin.request.put("/api/admin/flags", { data: { kind: "people", key: "proactive.users", value: ids ? { ids, all: false } : null } })
    expect(res.ok()).toBe(true)
    await admin.close()
  }

  test.beforeAll(async ({ browser }) => {
    userId = (await prisma.user.findFirstOrThrow({ where: { name: "사원1" }, select: { id: true } })).id
    await setReceivers(browser, [userId])
    const past = new Date(Date.now() - 60_000)
    for (const [key, name, set] of [["a", nameA, (id: string) => (taskA = id)], ["b", nameB, (id: string) => (taskB = id)]] as const) {
      const t = await prisma.task.create({
        data: { name, slug: `proactive-${key}-${stamp}`, instructorId: userId, status: "IN_PROGRESS", assignees: { create: [{ userId }] } },
      })
      set(t.id)
      await prisma.notification.create({
        data: { userId, type: "task_done_confirm", title: `완료 확인: ${name}`, content: "완료로 표시할까요?", entityId: t.id, actionType: "confirm_done", snoozedUntil: past, createdAt: new Date(Date.now() - 86_400_000) },
      })
    }
    token = `hadd_${randomBytes(24).toString("hex")}`
    const hash = createHash("sha256").update(token).digest("hex")
    await prisma.$executeRaw`INSERT INTO ip.mcp_tokens (user_id, name, token_hash, prefix) VALUES (${userId}, ${`시험 ${stamp}`}, ${hash}, ${token.slice(0, 12)})`
  })

  test.afterAll(async ({ browser }) => {
    await setReceivers(browser, null)
    await prisma.omnisPrompt.deleteMany({ where: { userId } })
    await prisma.omnisPromptPref.deleteMany({ where: { userId } })
    await prisma.notification.deleteMany({ where: { userId, title: { contains: String(stamp) } } })
    await prisma.task.deleteMany({ where: { id: { in: [taskA, taskB] } } })
    await prisma.$disconnect()
  })

  // 지키는 것: 아침 묶음 한 번 → 옴니스 방 하나 · 글 하나 · 카드 둘. 다시 불러도 같은 일로 또 묻지 않는다
  test("아침 묶음 — 옴니스 방에 글 하나, 카드 둘 · 다시 불러도 늘지 않는다", async ({ request }) => {
    const r = await morning(request)
    expect(r.ok()).toBe(true)
    expect(await r.json()).toMatchObject({ ok: true, queued: 2, sent: 1 })
    const room = await prisma.chatRoom.findUniqueOrThrow({ where: { inboxOfUserId: userId }, select: { id: true, kind: true, name: true } })
    expect(room).toMatchObject({ kind: "OMNIS_DM", name: "옴니스" })
    const prompts = await prisma.omnisPrompt.findMany({ where: { userId } })
    expect(prompts.map((p) => p.status)).toEqual(["sent", "sent"])
    expect(new Set(prompts.map((p) => p.messageId)).size).toBe(1)
    const msg = await prisma.chatMessage.findUniqueOrThrow({ where: { id: prompts[0].messageId! } })
    expect(msg.content).toBe("확인할 게 2건 있어요.")

    expect(await (await morning(request)).json()).toMatchObject({ queued: 0, sent: 0 })
    expect(await prisma.omnisPrompt.count({ where: { userId } })).toBe(2)
    expect(await prisma.chatMessage.count({ where: { roomId: room.id } })).toBe(1)
  })

  async function openInbox(page: Page) {
    const room = await prisma.chatRoom.findUniqueOrThrow({ where: { inboxOfUserId: userId }, select: { id: true } })
    const t0 = Date.now()
    await page.goto(`/chat/${room.id}`)
    await expect(page.locator('[data-prompt-card="sent"]').first()).toBeVisible({ timeout: 30_000 })
    return Date.now() - t0
  }

  // 지키는 것: 카드의 [아직이요] 는 벨의 「아직이요」 와 같다 — 알림이 미뤄지고 카드는 한 줄로 접힌다. 두 번 눌러도 한 번
  test("카드 — [아직이요] 를 누르면 한 줄로 접히고 알림이 미뤄진다 · 라이트 · 다크", async ({ page }) => {
    await login(page, "사원1")
    const ms = await openInbox(page)
    if (SHOTS) fs.appendFileSync(path.join(SHOTS, "timing.txt"), `inbox-open ${ms}ms\n`)
    const cardA = page.locator('[data-prompt-card="sent"]', { hasText: nameA })
    await expect(cardA.getByRole("button", { name: "완료로 표시" })).toBeVisible()
    await expect(page.locator('[data-prompt-card="sent"]', { hasText: nameB })).toBeVisible()
    // 옴니스 방에는 공유 단추가 없다
    await expect(page.locator("[data-session-share-open]")).toHaveCount(0)
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "pr3-card-light.png") })

    await cardA.getByRole("button", { name: "아직이요" }).click()
    const folded = page.locator('[data-prompt-card="answered"]', { hasText: nameA })
    await expect(folded).toBeVisible()
    await expect(folded).toContainText("아직이요")
    await expect(folded.getByRole("button")).toHaveCount(0)

    const n = await prisma.notification.findFirstOrThrow({ where: { userId, entityId: taskA, actionType: "confirm_done" } })
    expect(n.resolvedAt).toBeNull()
    expect(n.snoozedUntil!.getTime()).toBeGreaterThan(Date.now())
    const pA = await prisma.omnisPrompt.findFirstOrThrow({ where: { userId, refId: n.id } })
    expect([pA.status, pA.answer, pA.answeredVia]).toEqual(["answered", "later", "button"])

    // 같은 답을 한 번 더 — 이미 답한 것으로 돌아오고 알림은 그대로
    const again = await page.request.post(`/api/omnis/prompts/${pA.id}/answer`, { data: { answer: "later" } })
    expect(await again.json()).toMatchObject({ ok: true, alreadyAnswered: true })
    const n2 = await prisma.notification.findUniqueOrThrow({ where: { id: n.id } })
    expect(n2.snoozedUntil).toEqual(n.snoozedUntil)

    // 다크 — 테마를 저장하고 다시 연다(두 번째 열기는 컴파일이 끝난 뒤라 방 진입 시간으로 남긴다)
    await page.evaluate(() => localStorage.setItem("theme", "dark"))
    const warm = await openInbox(page)
    if (SHOTS) fs.appendFileSync(path.join(SHOTS, "timing.txt"), `inbox-open-warm ${warm}ms\n`)
    await expect(page.locator('[data-prompt-card="answered"]', { hasText: nameA })).toBeVisible()
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "pr3-card-dark.png") })
  })

  // 지키는 것: MCP 의 answer_prompt 는 카드 버튼과 같은 길 — confirm 없이는 쓰지 않고, 완료하면 업무가 끝난다
  test("MCP — list_prompts 로 보고 answer_prompt 로 완료", async ({ request }) => {
    const listed = await mcp(request, "list_prompts", {})
    expect(listed).toContain(nameB)
    expect(listed).not.toContain(nameA)
    const id = /prompt=([^\s·)]+)/.exec(listed)![1]
    const preview = await mcp(request, "answer_prompt", { prompt: id, answer: "confirm_done" })
    expect(preview).toContain("완료로 표시")
    expect((await prisma.task.findUniqueOrThrow({ where: { id: taskB } })).status).toBe("IN_PROGRESS")
    await mcp(request, "answer_prompt", { prompt: id, answer: "confirm_done", confirm: true })
    await expect.poll(async () => (await prisma.task.findUniqueOrThrow({ where: { id: taskB } })).status).toBe("DONE")
    const p = await prisma.omnisPrompt.findUniqueOrThrow({ where: { id } })
    expect([p.status, p.answer, p.answeredVia]).toEqual(["answered", "confirm_done", "tool"])
    expect(await mcp(request, "list_prompts", {})).toContain("답을 기다리는 물음이 없습니다")
  })

  // 지키는 것: 설정 → 알림 설정에 종류별 스위치가 받는 사람에게만 보이고, 끄면 저장된다
  test("설정 — 「옴니스가 먼저 묻는 것」 스위치", async ({ page }) => {
    await login(page, "사원1")
    await page.goto("/settings?tab=notify")
    const card = page.locator("[data-prompt-kinds]")
    await expect(card).toBeVisible()
    const sw = card.getByRole("switch", { name: "업무 완료 확인" })
    await expect(sw).toBeChecked()
    // dev 서버는 이 라우트를 처음 부를 때 컴파일한다 — 응답을 기다린 뒤 DB 를 본다
    const saved = page.waitForResponse((r) => r.url().includes("/api/omnis/prompt-prefs") && r.request().method() === "PATCH", { timeout: 60_000 })
    await sw.click()
    expect((await saved).ok()).toBe(true)
    await expect(sw).not.toBeChecked()
    await expect.poll(async () => (await prisma.omnisPromptPref.findUnique({ where: { userId_kind: { userId, kind: "confirm_done" } } }))?.level).toBe(3)
  })
})
