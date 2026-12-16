/**
 * 어느 일 얘기인지 묻기(분류 확인) — 글 분류 기록(route)에서 묻기로 끝난 조각을 아침 묶음이 옴니스 방 카드로 묻고,
 * 누른 답은 사람 정답(RouteLabel)으로만 남는다. 업무 연결은 바뀌지 않는다.
 *
 *   pnpm run test:e2e:local tests/feature/omnis-ask.spec.ts
 *
 * 서버는 OMNIS_ASK=on · CRON_SECRET 시험 자리값으로 돈다(scripts/e2e-local.mjs · CI).
 * 받는 사람(ask.users — 가짜 Global Config)은 이 시험이 관리자 API 로 넣고 지운다.
 */
import { expect, test, type APIRequestContext, type Browser } from "@playwright/test"
import fs from "node:fs"
import path from "node:path"
import { PrismaClient } from "../../generated/prisma/client"
import { login, quickLogin } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
const CRON = process.env.CRON_SECRET ?? ""
const SHOTS = process.env.PROACTIVE_SHOTS_DIR

test.describe.configure({ mode: "serial" })

test.describe("어느 일 얘기인지 묻기 @chat", () => {
  test.skip(!LOCAL_DB || !CRON, "DB 에 직접 넣고 크론을 부른다")
  const prisma = new PrismaClient()
  const stamp = Date.now()
  const names = ["가", "나", "다", "라"].map((k) => `분류 확인 ${k} ${stamp}`)
  const text = `시제품 단가표 이번 주에 정리해 주실 수 있을까요? ${stamp}`
  let me = ""
  let ceo = ""
  let author = ""
  let messageId = ""
  let taskIds: string[] = []

  const morning = (request: APIRequestContext) => request.get("/api/cron/morning", { headers: { authorization: `Bearer ${CRON}` } })

  async function setAskers(browser: Browser, ids: string[] | null) {
    const admin = await browser.newPage()
    await quickLogin(admin, "팀장")
    const res = await admin.request.put("/api/admin/flags", { data: { kind: "people", key: "ask.users", value: ids ? { ids, all: false } : null } })
    expect(res.ok()).toBe(true)
    await admin.close()
  }

  test.beforeAll(async ({ browser }) => {
    const id = async (name: string) => (await prisma.user.findFirstOrThrow({ where: { name }, select: { id: true } })).id
    ;[me, ceo, author] = [await id("사원1"), await id("팀장"), await id("사원2")]
    // 받는 사람에 대표님(팀장)을 넣어도 대표님께는 묻지 않는다
    await setAskers(browser, [ceo, me])
    const room = await prisma.chatRoom.findFirstOrThrow({ where: { kind: "COMPANY" }, select: { id: true } })
    const tasks = []
    for (const [i, name] of names.entries()) {
      tasks.push(
        await prisma.task.create({
          data: { name, slug: `ask-${i}-${stamp}`, instructorId: author, status: i === 3 ? "DONE" : "IN_PROGRESS", assignees: { create: [{ userId: i === 0 ? me : author }] } },
        }),
      )
    }
    taskIds = tasks.map((t) => t.id)
    const msg = await prisma.chatMessage.create({
      data: { roomId: room.id, authorId: author, content: text, mentions: { create: [{ type: "USER", userId: ceo }, { type: "USER", userId: me }] } },
    })
    messageId = msg.id
    await prisma.activityLog.create({
      data: {
        id: `route-${msg.id}`,
        action: "classify.run",
        entity: "CLASSIFY",
        entityId: "dry",
        title: "글 분류 dry",
        metadata: {
          trigger: "route",
          messageId: msg.id,
          mode: "dry",
          pieces: [
            {
              from: "body",
              start: 0,
              end: text.length,
              class: "work",
              task: { candidates: taskIds.map((taskId, i) => ({ taskId, score: 0.9 - i * 0.05 })), choice: "x", taskId: taskIds[1], p: 0.6, action: "ask", state: null },
            },
          ],
        },
      },
    })
  })

  test.afterAll(async ({ browser }) => {
    await setAskers(browser, null)
    await prisma.routeLabel.deleteMany({ where: { messageId } })
    // 아침 묶음 글(옴니스 방)도 지운다 — 같은 사람(사원1)을 쓰는 omnis-proactive 시험이 방의 글 수를 센다
    const posted = await prisma.omnisPrompt.findMany({ where: { userId: { in: [me, ceo] }, kind: "classify_check" }, select: { messageId: true } })
    await prisma.omnisPrompt.deleteMany({ where: { userId: { in: [me, ceo] }, kind: "classify_check" } })
    const ids = posted.map((p) => p.messageId).filter((x): x is string => !!x)
    if (ids.length) await prisma.chatMessage.deleteMany({ where: { id: { in: ids } } })
    await prisma.omnisPromptPref.deleteMany({ where: { userId: me, kind: "classify_check" } })
    await prisma.activityLog.deleteMany({ where: { id: `route-${messageId}` } })
    await prisma.chatMessage.deleteMany({ where: { id: messageId } })
    await prisma.task.deleteMany({ where: { id: { in: taskIds } } })
    await prisma.$disconnect()
  })

  // 지키는 것: 질문을 받은 사람에게(대표님은 건너뛴다), 브리핑 한 줄 · 카드 하나. 다시 불러도 또 묻지 않는다
  test("아침 묶음 — 질문 받은 사람에게 한 장, 대표님께는 묻지 않는다", async ({ request }) => {
    const r = await morning(request)
    expect(r.ok()).toBe(true)
    expect(await r.json()).toMatchObject({ ok: true, asked: 1 })
    const prompts = await prisma.omnisPrompt.findMany({ where: { kind: "classify_check", refId: { startsWith: messageId } } })
    expect(prompts.map((p) => [p.userId, p.status])).toEqual([[me, "sent"]])
    const msg = await prisma.chatMessage.findUniqueOrThrow({ where: { id: prompts[0].messageId! } })
    expect(msg.content).toBe("전사방 글 한 건, 어느 일 얘기인지 골라 주세요.")
    expect((await (await morning(request)).json()).asked).toBe(0)
    expect(await prisma.omnisPrompt.count({ where: { kind: "classify_check", refId: { startsWith: messageId } } })).toBe(1)
  })

  // 지키는 것: 카드에 원문 · 후보 넷(끝난 업무 포함) · 그 밖 선택지. 앞뒤 대화가 시트로 열린다. 한 번 누르면 정답 한 줄이 남고 업무 연결은 그대로
  test("카드 — 앞뒤 대화를 보고 후보를 고르면 사람 정답만 남는다", async ({ page }) => {
    await login(page, "사원1")
    const room = await prisma.chatRoom.findUniqueOrThrow({ where: { inboxOfUserId: me }, select: { id: true } })
    await page.goto(`/chat/${room.id}`)
    const card = page.locator("[data-classify-card]")
    await expect(card).toBeVisible({ timeout: 30_000 })
    await expect(card).toContainText(text)
    await expect(card).toContainText("나에게 물은 글")
    await expect(card.locator("[data-classify-answer^=c]")).toHaveCount(4)
    for (const n of names) await expect(card).toContainText(n)
    for (const l of ["새 일이에요", "업무 아님", "잘 모르겠어요", "나중에"]) await expect(card.getByRole("button", { name: l })).toBeVisible()
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "ask-card.png") })

    await card.locator("[data-classify-context]").click()
    const sheet = page.locator("[data-classify-sheet]")
    await expect(sheet.locator('[data-context-line="focus"]')).toContainText(text, { timeout: 60_000 })
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "ask-context.png") })
    await page.keyboard.press("Escape")
    await expect(sheet).toBeHidden()

    // dev 서버는 답 라우트를 처음 부를 때 컴파일한다 — 응답을 기다린 뒤 본다
    const saved = page.waitForResponse((r) => r.url().includes("/answer") && r.request().method() === "POST", { timeout: 60_000 })
    await card.getByRole("button", { name: new RegExp(names[0]) }).click()
    expect((await saved).ok()).toBe(true)
    const done = page.locator('[data-classify-done="answered"]')
    await expect(done).toContainText(names[0])
    await expect(page.locator("[data-classify-card]")).toHaveCount(0)
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "ask-done.png") })

    const labels = await prisma.routeLabel.findMany({ where: { messageId } })
    expect(labels.map((l) => [l.userId, l.choice, l.taskId, l.source, l.via])).toEqual([[me, "task", taskIds[0], "route", "button"]])
    expect([...(labels[0].shown as string[])].sort()).toEqual([...taskIds].sort())
    expect((await prisma.chatMessage.findUniqueOrThrow({ where: { id: messageId } })).taskId).toBeNull()
    if (SHOTS) fs.appendFileSync(path.join(SHOTS, "timing.txt"), `ask-label ${labels[0].id}\n`)
  })

  // 지키는 것: 내 카드가 아니면 앞뒤 대화를 못 읽는다
  test("앞뒤 대화 — 남의 카드는 404", async ({ page }) => {
    await login(page, "사원3")
    const p = await prisma.omnisPrompt.findFirstOrThrow({ where: { userId: me, kind: "classify_check" } })
    expect((await page.request.get(`/api/omnis/prompts/${p.id}/context`)).status()).toBe(404)
  })
})
