/**
 * 「오늘 할 일」 시트 API — 아침 크론이 사람마다 두 덱(오늘 할 일 · 대화 확인)을 만들고, 답하기 · 고르기 · 대화 보기 · 완료가 계약대로 돈다.
 * 계약: omnis-reports/today-sheet/api.md. 화면은 따로(omnis-chat-ui) — 여기서는 API 만 본다.
 *
 *   pnpm run test:e2e:local tests/feature/today-sheet-api.spec.ts
 *
 * 서버는 OMNIS_TODAY=on · OMNIS_TODAY_MODEL=off · CRON_SECRET 시험 자리값으로 돈다(scripts/e2e-local.mjs · CI).
 * 받는 사람(today.users — 가짜 Global Config)은 이 시험이 관리자 API 로 넣고 지운다.
 */
import { expect, test, type APIRequestContext, type Browser } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login, quickLogin } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
const CRON = process.env.CRON_SECRET ?? ""

test.describe.configure({ mode: "serial" })

test.describe("오늘 할 일 시트 API @chat", () => {
  test.skip(!LOCAL_DB || !CRON, "DB 에 직접 넣고 크론을 부른다")
  const prisma = new PrismaClient()
  const stamp = Date.now()
  const names = ["가", "나", "다", "라"].map((k) => `오늘 시트 ${k} ${stamp}`)
  const question = `@사원1 단가표는 A안 B안 중 어느 것으로 할까요? ${stamp}`
  const routed = `시제품 단가표 이번 주에 정리해 주실 수 있을까요? ${stamp}`
  let me = ""
  let ceo = ""
  let other = ""
  let roomId = ""
  let dmId = ""
  let questionId = ""
  let routedId = ""
  let answeredId = ""
  let taskIds: string[] = []
  const madeMessages: string[] = []

  const morning = (request: APIRequestContext) => request.get("/api/cron/morning", { headers: { authorization: `Bearer ${CRON}` } })

  async function setToday(browser: Browser, ids: string[] | null) {
    const admin = await browser.newPage()
    await quickLogin(admin, "팀장")
    const res = await admin.request.put("/api/admin/flags", { data: { kind: "people", key: "today.users", value: ids ? { ids, all: false } : null } })
    expect(res.ok()).toBe(true)
    await admin.close()
  }

  test.beforeAll(async ({ browser }) => {
    const id = async (name: string) => (await prisma.user.findFirstOrThrow({ where: { name }, select: { id: true } })).id
    ;[me, ceo, other] = [await id("사원1"), await id("팀장"), await id("사원2")]
    // 사원2 도 받는 사람이라야 「방 밖이면 404」 를 볼 수 있다
    await setToday(browser, [me, other])
    roomId = (await prisma.chatRoom.findFirstOrThrow({ where: { kind: "COMPANY" }, select: { id: true } })).id
    const tasks = []
    for (const [i, name] of names.entries()) {
      tasks.push(
        await prisma.task.create({
          data: { name, slug: `today-${i}-${stamp}`, instructorId: ceo, status: i === 3 ? "DONE" : "IN_PROGRESS", assignees: { create: [{ userId: i === 0 ? me : other }] } },
        }),
      )
    }
    taskIds = tasks.map((t) => t.id)
    // 오늘 할 일 — 대표님(팀장)이 내 업무 스레드에서 나에게 고르라고 물었다
    const q = await prisma.chatMessage.create({
      data: { roomId, authorId: ceo, content: question, taskId: taskIds[0], createdAt: new Date(Date.now() - 3600_000), mentions: { create: [{ type: "USER", userId: me }] } },
    })
    questionId = q.id
    // 대화 확인 — 어느 업무인지 묻기로 끝난 글(업무 연결 없음)
    const r = await prisma.chatMessage.create({ data: { roomId, authorId: other, content: routed, mentions: { create: [{ type: "USER", userId: me }] } } })
    routedId = r.id
    await prisma.activityLog.create({
      data: {
        id: `route-${r.id}`,
        action: "classify.run",
        entity: "CLASSIFY",
        entityId: "dry",
        title: "글 분류 dry",
        metadata: {
          trigger: "route",
          messageId: r.id,
          mode: "dry",
          pieces: [
            {
              from: "body",
              start: 0,
              end: routed.length,
              class: "work",
              task: { candidates: taskIds.map((taskId, i) => ({ taskId, score: 0.9 - i * 0.05 })), choice: "x", taskId: taskIds[1], p: 0.6, action: "ask", state: null },
            },
          ],
        },
      },
    })
    // 대화 보기 권한 — 사원1 · 팀장만 든 방
    const dm = await prisma.chatRoom.create({ data: { name: `오늘 시트 ${stamp}`, kind: "GROUP", members: { create: [{ userId: me }, { userId: ceo }] } } })
    dmId = dm.id
    const d = await prisma.chatMessage.create({ data: { roomId: dmId, authorId: ceo, content: `방 글 ${stamp}` } })
    madeMessages.push(d.id)
  })

  test.afterAll(async ({ browser }) => {
    await setToday(browser, null)
    await prisma.routeLabel.deleteMany({ where: { messageId: routedId } })
    await prisma.todayMark.deleteMany({ where: { userId: { in: [me, other] } } })
    await prisma.todayDeck.deleteMany({ where: { userId: { in: [me, other] } } })
    await prisma.activityLog.deleteMany({ where: { id: `route-${routedId}` } })
    const answers = await prisma.chatMessage.findMany({ where: { taskId: { in: taskIds } }, select: { id: true } })
    await prisma.chatMessage.deleteMany({ where: { replyToId: { in: [questionId] } } })
    await prisma.chatMessage.deleteMany({ where: { id: { in: [questionId, routedId, ...madeMessages, ...answers.map((a) => a.id)] } } })
    await prisma.notification.deleteMany({ where: { entityId: { in: taskIds } } })
    await prisma.chatRoom.deleteMany({ where: { id: dmId } })
    await prisma.task.deleteMany({ where: { id: { in: taskIds } } })
    await prisma.$disconnect()
  })

  // 지키는 것: 크론이 받는 사람마다 두 덱을 만든다. 받지 않는 사람(대표님)은 덱도 API 도 없다
  test("아침 크론 — 두 덱을 만든다", async ({ request }) => {
    const r = await morning(request)
    expect(r.ok()).toBe(true)
    const body = await r.json()
    expect(body.today.skipped).toBeNull()
    const deck = await prisma.todayDeck.findFirstOrThrow({ where: { userId: me } })
    expect((deck.brief as unknown[]).length).toBeGreaterThanOrEqual(1)
    expect((deck.review as unknown[]).length).toBeGreaterThanOrEqual(1)
    expect(deck.quota).toBe(5)
    expect(await prisma.todayDeck.count({ where: { userId: ceo } })).toBe(0)
  })

  // 지키는 것: 덱 모양 — 오늘 할 일 항목(누가 · 언제 · 원문 · 종류), 대화 확인 카드(묶음 · 후보 3~5 · AI 판단 없음)
  test("시트 읽기 · 카드 안에서 답하기 · 고르기 · 완료", async ({ page }) => {
    await login(page, "사원1")
    const sheet = await (await page.request.get("/api/today-sheet")).json()
    const task = sheet.brief.find((t: { taskId: string }) => t.taskId === taskIds[0])
    expect(task).toBeTruthy()
    const item = task.items.find((i: { messageId: string }) => i.messageId === questionId)
    expect(item).toMatchObject({ kind: "decide", author: { id: ceo }, roomId, text: question })
    const card = sheet.review.find((c: { messages: { messageId: string }[] }) => c.messages.some((m) => m.messageId === routedId))
    expect(card).toBeTruthy()
    expect(card.messages[0].pieces[0].text).toBe(routed)
    expect(card.candidates.length).toBeGreaterThanOrEqual(3)
    expect(card.candidates.length).toBeLessThanOrEqual(5)
    expect(JSON.stringify(card)).not.toMatch(/score|"p"|sources|chosen/)

    // 답하기 — 업무 스레드에 내 글로(원문에 답글), 그 항목은 닫힌다
    const answered = await page.request.post("/api/today-sheet/answer", { data: { itemId: item.id, text: `A안으로 하겠습니다 ${stamp}` } })
    expect(answered.ok()).toBe(true)
    const { messageId } = await answered.json()
    answeredId = messageId
    const posted = await prisma.chatMessage.findUniqueOrThrow({ where: { id: messageId } })
    expect([posted.authorId, posted.taskId, posted.replyToId, posted.roomId]).toEqual([me, taskIds[0], questionId, roomId])
    expect((await page.request.post("/api/today-sheet/answer", { data: { itemId: item.id, text: "다시" } })).status()).toBe(409)
    const after = await (await page.request.get("/api/today-sheet")).json()
    expect(after.brief.flatMap((t: { items: { id: string }[] }) => t.items).some((i: { id: string }) => i.id === item.id)).toBe(false)

    // 고르기 — 사람 정답만. 글의 업무 연결은 그대로
    const pick = card.candidates[0].taskId
    const picked = await page.request.post("/api/today-sheet/review", { data: { cardId: card.id, pick: { taskId: pick } } })
    expect(await picked.json()).toMatchObject({ ok: true, remaining: [] })
    const labels = await prisma.routeLabel.findMany({ where: { messageId: routedId } })
    expect(labels.map((l) => [l.userId, l.choice, l.taskId, l.source, l.via])).toEqual([[me, "task", pick, "route", "sheet"]])
    expect((await prisma.chatMessage.findUniqueOrThrow({ where: { id: routedId } })).taskId).toBeNull()
    expect((await page.request.post("/api/today-sheet/review", { data: { cardId: card.id, pick: { taskId: "nope" } } })).status()).toBe(400)

    const done = await page.request.post("/api/today-sheet/done", { data: { deck: "brief" } })
    expect(await done.json()).toEqual({ done: { brief: true, review: false } })
  })

  // 지키는 것: 대화 보기는 그 글을 가운데로 앞뒤를 페이지로 잇고, 방 밖 사람 · 받지 않는 사람은 404
  test("대화 보기 — 페이지 · 권한", async ({ page, browser }) => {
    await login(page, "사원1")
    const around = await (await page.request.get(`/api/today-sheet/conversation?roomId=${roomId}&around=${routedId}&limit=6`)).json()
    expect(around.messages.some((m: { id: string }) => m.id === routedId)).toBe(true)
    expect(around.messages.length).toBeLessThanOrEqual(6)
    if (around.before) {
      const up = await (await page.request.get(`/api/today-sheet/conversation?roomId=${roomId}&before=${around.before}&limit=6`)).json()
      expect(new Date(up.messages[up.messages.length - 1].at).getTime()).toBeLessThanOrEqual(new Date(around.messages[0].at).getTime())
      expect(up.messages.some((m: { id: string }) => around.messages.some((a: { id: string }) => a.id === m.id))).toBe(false)
    }
    // 답장 대상 미리보기 — limit 1 이라 대상 글이 페이지 밖에 있어도 id · 글쓴이 · 글이 같이 온다
    const reply = await (await page.request.get(`/api/today-sheet/conversation?roomId=${roomId}&around=${answeredId}&limit=1`)).json()
    const ans = reply.messages.find((m: { id: string }) => m.id === answeredId)
    expect(reply.messages.some((m: { id: string }) => m.id === questionId)).toBe(false)
    expect(ans.replyTo).toBe(questionId)
    expect(ans.replyPreview).toMatchObject({ id: questionId, author: { id: ceo }, text: expect.stringContaining("단가표") })
    const dm = await page.request.get(`/api/today-sheet/conversation?roomId=${dmId}&around=${madeMessages[0]}`)
    expect(dm.ok()).toBe(true)

    const outsider = await browser.newPage()
    await login(outsider, "사원2")
    expect((await outsider.request.get(`/api/today-sheet/conversation?roomId=${dmId}&around=${madeMessages[0]}`)).status()).toBe(404)
    await outsider.close()

    const notTarget = await browser.newPage()
    await login(notTarget, "사원3")
    expect((await notTarget.request.get("/api/today-sheet")).status()).toBe(404)
    await notTarget.close()
  })
})
