/**
 * 반복 업무(2026-12-30) — 단톡방에서 매주 · 셋이 차례로 지시하고, 새벽 크론이 회차를 만든다.
 * 실제 예의 날짜(2027-01-08 …)는 lib/task-series.test.ts 가 본다. 여기는 오늘 기준 다음 금요일로 같은 모양을 만든다.
 * 크론은 진짜 시계로 돌아서, 「차례가 왔다」 는 DB 의 마감일을 앞당겨 만든다. E2E_SHOTS_DIR 를 주면 화면을 거기에도 남긴다.
 */
import path from "node:path"
import { createHash, randomBytes } from "node:crypto"
import { expect, test, type APIRequestContext, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { addDays, buildRounds, deadlineAt, seoulToday } from "../../lib/task-series"
import { login, peopleRoomId, type DemoUser } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
const CRON = process.env.CRON_SECRET ?? ""
const prisma = LOCAL_DB ? new PrismaClient() : (null as unknown as PrismaClient)
const SHOTS = process.env.E2E_SHOTS_DIR
const COMPANY = "default-room"
// 차례 — 실제 예(백승민 → 정윤서 → 양진우)처럼 목록 순서와 다르게 고른다
const TURNS: DemoUser[] = ["사원2", "사원3", "사원1"]
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768

const uid = async (name: DemoUser) => (await prisma.user.findFirstOrThrow({ where: { name }, select: { id: true } })).id
const shot = async (page: Page, name: string) => {
  const body = await page.screenshot({ animations: "disabled", ...(SHOTS ? { path: path.join(SHOTS, name) } : {}) })
  await test.info().attach(name, { body, contentType: "image/png" })
}
const cron = async (request: APIRequestContext) => {
  const res = await request.get("/api/cron/daily", { headers: { authorization: `Bearer ${CRON}` }, timeout: 120_000 })
  const body = (await res.json()) as { taskSeries?: { ok: boolean } }
  expect(body.taskSeries?.ok, JSON.stringify(body.taskSeries)).toBe(true)
}
/** 다음 금요일(오늘이 금요일이면 다음 주) */
const nextFriday = () => {
  const t = seoulToday()
  return addDays(t, ((5 - new Date(`${t}T00:00:00Z`).getUTCDay() + 7) % 7) || 7)
}
const roundsOf = (seriesId: string) => prisma.taskSeriesRound.findMany({ where: { seriesId }, orderBy: { seq: "asc" } })

/** API 로 만든다 — 단톡방, 매주, 셋이 차례로 count 회 */
async function make(page: Page, name: string, count: number, extra: Record<string, unknown> = {}) {
  const ids = await Promise.all(TURNS.map(uid))
  const roomId = await peopleRoomId(page, ids, { name: `반복 단톡 ${Date.now()}` })
  const rounds = buildRounds({ start: nextFriday(), freq: "WEEKLY", end: { count }, owners: ids, rotate: true })
  const res = await page.request.post("/api/tasks", {
    data: { name, ownerIds: ids, rawCommand: `/업무 ${name}`, postToChat: true, checklist: ["초안 쓰기"], background: "칼럼", roomId, series: { freq: "WEEKLY", rotate: true, rounds }, ...extra },
  })
  expect(res.ok(), await res.text()).toBe(true)
  const { id } = (await res.json()) as { id: string }
  const { seriesId } = await prisma.taskSeriesRound.findUniqueOrThrow({ where: { taskId: id }, select: { seriesId: true } })
  return { id, seriesId, roomId, ids, rounds }
}
/** 모든 회차의 마감을 days 만큼 앞당긴다 — 그만큼 시간이 흐른 것과 같다 */
async function passDays(seriesId: string, days: number) {
  for (const r of await roundsOf(seriesId)) await prisma.taskSeriesRound.update({ where: { id: r.id }, data: { dueDate: addDays(r.dueDate, -days) } })
}
const daysUntil = (ymd: string) => Math.round((Date.parse(ymd) - Date.parse(seoulToday())) / 86400_000)

// 만든 업무는 보관해 둔다 — 남기면 뒤에 도는 시험의 관계도가 길어져 맨 위 업무가 도구 막대에 깔린다
const MADE = ["ZQ 칼럼 초안 ", "ZQ 크론 반복 ", "ZQ 끊김 ", "ZQ 비활성 ", "ZQ 거부 ", "ZQ MCP 반복 ", "ZQ 폰 칼럼 "]
test.afterAll(async () => {
  await prisma?.task.updateMany({ where: { OR: MADE.map((name) => ({ name: { startsWith: name } })) }, data: { archived: true } })
  await prisma?.$disconnect()
})

/** ＋ 「업무 지시」 폼 → 매주 · 날짜로 끝 · 차례로 → 회차 맞바꾸기 → 업무 등록 창 → 만들기 */
async function instructWeekly(page: Page, roomId: string, what: string, tag: string) {
  const press = (l: ReturnType<Page["locator"]>) => (isPhone(page) ? l.tap() : l.click())
  const start = nextFriday()
  await page.goto(`/chat/${roomId}`)
  const box = page.locator("[data-composer-pill] textarea").first()
  await box.waitFor({ timeout: 30_000 })
  await expect.poll(() => box.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps"))), { timeout: 30_000 }).toBe(true)
  await box.fill(what)
  await press(page.locator('[data-composer-pill] button[aria-label="추가"]').first())
  await press(isPhone(page) ? page.locator("[data-composer-plus-sheet]").getByRole("button", { name: "업무 지시" }) : page.getByRole("menuitem", { name: "업무 지시" }))
  const sheet = page.locator("[data-task-sheet]")
  await press(sheet.locator('[data-task-step="1"] [data-step-next]'))
  for (const name of TURNS) await press(sheet.locator(`[data-task-person="${name}"]`))
  await press(sheet.locator('[data-task-step="2"] [data-step-next]'))
  const step3 = sheet.locator('[data-task-step="3"]')
  await step3.locator('input[type="date"]').first().fill(start)
  await press(step3.locator('[data-task-freq="WEEKLY"]'))
  await press(step3.locator('[data-task-end="date"]'))
  await step3.getByLabel("반복 끝 날짜").fill(addDays(start, 42))
  await press(step3.locator('[data-task-rotate="turns"]'))
  await expect(step3.locator("[data-task-repeat-range]")).toContainText("7회")
  await step3.locator("[data-task-repeat-range]").scrollIntoViewIfNeeded()
  await shot(page, `series-form-repeat-${tag}.png`)
  await press(step3.locator("[data-step-next]"))
  await press(sheet.locator("[data-step-skip]"))
  // 고른 순서대로 한 명씩
  for (let i = 0; i < 7; i++) await expect(sheet.locator(`[data-series-round="${i + 1}"]`)).toContainText(TURNS[i % 3])
  // 회차 미리보기 — 둘째 · 셋째 담당을 맞바꾼다
  const list = sheet.locator("[data-series-rounds]")
  await expect(list.locator("[data-series-round]")).toHaveCount(7)
  for (const [seq, who] of [[2, TURNS[2]], [3, TURNS[1]]] as const) {
    const row = list.locator(`[data-series-round="${seq}"]`)
    await press(row.locator("button[aria-expanded]"))
    if (seq === 2) await shot(page, `series-form-round-edit-${tag}.png`)
    await press(row.locator(`[data-round-person="${who}"]`))
    await expect(row).toContainText(who)
  }
  await list.scrollIntoViewIfNeeded()
  await shot(page, `series-form-preview-${tag}.png`)
  // 폭을 넘치지 않는다
  expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await press(sheet.locator("[data-task-send]"))
  const dialog = page.getByRole("dialog", { name: "업무 등록" })
  await expect(dialog.locator("[data-series-round]")).toHaveCount(7, { timeout: 45_000 })
  await shot(page, `series-modal-${tag}.png`)
  const wait = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/api/tasks"))
  await press(dialog.locator('button[type="submit"]'))
  const made = await wait
  expect(made.ok(), await made.text()).toBe(true)
  await expect(dialog).toBeHidden({ timeout: 15_000 })
  const id = ((await made.json()) as { id: string }).id
  await expect(page.locator(`a[href$="/tasks/${id}"]`).first()).toBeVisible({ timeout: 15_000 })
  await shot(page, `series-room-card-${tag}.png`)
  return id
}

async function checkWeekly(id: string, roomId: string) {
  const { seriesId } = await prisma.taskSeriesRound.findUniqueOrThrow({ where: { taskId: id } })
  const [a, b, c] = await Promise.all(TURNS.map(uid))
  const start = nextFriday()
  const rows = await roundsOf(seriesId)
  expect(rows.map((r) => r.dueDate)).toEqual([0, 7, 14, 21, 28, 35, 42].map((d) => addDays(start, d)))
  expect(rows.map((r) => r.assigneeIds)).toEqual([[a], [c], [b], [a], [b], [c], [a]])
  // 첫 회차만 업무로 만들어졌다
  expect(rows.map((r) => !!r.taskId)).toEqual([true, false, false, false, false, false, false])
  const task = await prisma.task.findUniqueOrThrow({ where: { id }, include: { assignees: true } })
  expect(task.assignees.map((x) => x.userId)).toEqual([a])
  expect(task.deadline?.toISOString()).toBe(deadlineAt(start).toISOString())
  expect(await prisma.taskSeries.findUniqueOrThrow({ where: { id: seriesId } })).toMatchObject({ roomId, freq: "WEEKLY", rotate: true, instructorId: await uid("팀장") })
  return { seriesId, name: task.name }
}

test.describe("반복 업무 @tasks", () => {
  test.skip(!LOCAL_DB || !CRON, "시험 DB 를 직접 보고 크론을 부른다")
  test.use({ viewport: { width: 1440, height: 900 } })
  test.setTimeout(180_000)

  // 지키는 것: 단톡방에서 매주 · 셋이 차례로 · 맞바꾼 그대로 저장되고, 상세에서 반복이 보이며 지시자만 고친다
  test("단톡방 폼 → 회차 맞바꾸기 → 상세에서 고치기 · 멈추기", async ({ page, browser }) => {
    await login(page, "팀장")
    const roomId = await peopleRoomId(page, await Promise.all(TURNS.map(uid)), { name: `칼럼 단톡 ${Date.now()}` })
    const what = `ZQ 칼럼 초안 ${Date.now()}`
    const id = await instructWeekly(page, roomId, what, "pc")
    const { seriesId, name } = await checkWeekly(id, roomId)
    expect(name).toBe(what)

    await page.goto(`/tasks/${id}`)
    const panel = page.locator(`[data-task-series="${seriesId}"]`)
    await expect(panel).toContainText("매주 · 1/7회차")
    // 카드 표식이 피드백 칸에 글자로 보이지 않는다
    await expect(page.getByText(/^__TASK_CREATED__/)).toHaveCount(0)
    await panel.scrollIntoViewIfNeeded()
    await shot(page, "series-detail-pc.png")
    await page.emulateMedia({ colorScheme: "dark" })
    await page.evaluate(() => document.documentElement.classList.add("dark"))
    await shot(page, "series-detail-pc-dark.png")
    // 만든 회차는 못 고치고, 남은 회차는 고친다
    await expect(panel.locator('[data-series-round="1"] button')).toHaveCount(0)
    await panel.getByRole("button", { name: "4회차 건너뛰기" }).click()
    await expect(panel.locator('[data-series-round="4"]')).toHaveAttribute("data-skipped", "true")
    expect((await roundsOf(seriesId))[3].skipped).toBe(true)

    // 담당자는 보기만 한다 — 화면에도 서버에도 길이 없다
    const ctx = await browser.newContext()
    const other = await ctx.newPage()
    await login(other, TURNS[0])
    await other.goto(`/tasks/${id}`)
    await expect(other.locator(`[data-task-series="${seriesId}"]`)).toBeVisible()
    await expect(other.locator("[data-series-stop]")).toHaveCount(0)
    expect((await other.request.patch(`/api/task-series/${seriesId}`, { data: { stop: true } })).status()).toBe(404)
    await ctx.close()

    await panel.locator("[data-series-stop]").click()
    await page.locator("[data-series-stop-confirm]").click()
    await expect(panel).toContainText("멈춤")
    expect((await prisma.taskSeries.findUniqueOrThrow({ where: { id: seriesId } })).stoppedAt).not.toBeNull()
    expect(await prisma.task.count({ where: { id } })).toBe(1)
  })

  // 지키는 것: 차례가 오면 회차마다 업무 하나 — 겹쳐 돌아도 하나, 며칠 빠지면 밀린 것까지, 지워도 다시 안 만든다. 전사방에는 안 뜬다
  test("크론 — 겹쳐 돌리기 · 하루 누락 · 멈추기", async ({ page }) => {
    await login(page, "팀장")
    const name = `ZQ 크론 반복 ${Date.now()}`
    const { seriesId, roomId, ids, rounds } = await make(page, name, 5)
    const tasks = () => prisma.task.findMany({ where: { name }, include: { assignees: true, checklists: true }, orderBy: { deadline: "asc" } })
    // 마감 당일에는 아직 만들지 않는다
    await passDays(seriesId, daysUntil(rounds[0].dueDate))
    await cron(page.request)
    expect(await tasks()).toHaveLength(1)
    // 마감 다음 날 — 동시에 두 번 불러도 하나
    await passDays(seriesId, 1)
    await Promise.all([cron(page.request), cron(page.request)])
    await cron(page.request)
    let rows = await tasks()
    expect(rows).toHaveLength(2)
    const second = rows.find((t) => t.assignees[0].userId === ids[1])!
    expect(second).toMatchObject({ background: "칼럼", instructorId: await uid("팀장") })
    expect(second.checklists.map((c) => c.name)).toEqual(["초안 쓰기"])
    expect(second.deadline?.toISOString()).toBe(deadlineAt((await roundsOf(seriesId))[1].dueDate).toISOString())
    expect(await prisma.notification.count({ where: { userId: ids[1], entityId: second.id, type: "task_assigned" } })).toBe(1)
    const cards = await prisma.chatMessage.findMany({ where: { taskId: second.id }, select: { roomId: true, kind: true } })
    expect(cards.map((c) => c.roomId).sort()).toEqual([roomId, second.id].sort())
    expect(cards.every((c) => c.kind === "TASK_CREATED")).toBe(true)
    expect(await prisma.chatMessage.count({ where: { roomId: COMPANY, taskId: second.id } })).toBe(0)

    // 두 주 동안 크론이 안 돌았다 — 밀린 둘을 함께 만든다
    await passDays(seriesId, 14)
    await cron(page.request)
    rows = await tasks()
    expect(rows).toHaveLength(4)
    expect((await roundsOf(seriesId)).map((r) => !!r.announcedAt)).toEqual([true, true, true, true, false])

    // 만든 업무를 지워도 다시 만들지 않는다. 멈추면 남은 회차도 만들지 않는다
    await prisma.task.delete({ where: { id: second.id } })
    await cron(page.request)
    expect(await tasks()).toHaveLength(3)
    expect((await page.request.patch(`/api/task-series/${seriesId}`, { data: { stop: true } })).ok()).toBe(true)
    await passDays(seriesId, 14)
    await cron(page.request)
    expect(await tasks()).toHaveLength(3)
  })

  // 지키는 것: 만들고 나서 알림 전에 끊긴 회차는 다음 크론이 알림 · 카드를 한 번만 마저 한다
  test("크론 — 끊긴 알림 이어 하기", async ({ page }) => {
    await login(page, "팀장")
    const { id, seriesId, ids, roomId } = await make(page, `ZQ 끊김 ${Date.now()}`, 2)
    await prisma.notification.deleteMany({ where: { entityId: id } })
    await prisma.chatMessage.deleteMany({ where: { taskId: id } })
    await prisma.taskSeriesRound.updateMany({ where: { seriesId, seq: 1 }, data: { announcedAt: null, announcingAt: new Date(Date.now() - 3600_000) } })
    await cron(page.request)
    await cron(page.request)
    expect(await prisma.notification.count({ where: { entityId: id, userId: ids[0], type: "task_assigned" } })).toBe(1)
    expect(await prisma.chatMessage.count({ where: { taskId: id, roomId } })).toBe(1)
  })

  // 지키는 것: 담당자가 재직 중이 아니면 만들지 않고 지시자에게 한 번 알린다. 담당을 바꾸면 바로 만들어진다
  test("크론 — 비활성 담당자", async ({ page }) => {
    await login(page, "팀장")
    const name = `ZQ 비활성 ${Date.now()}`
    const { id, seriesId, ids, rounds } = await make(page, name, 3)
    // 다른 시험이 쓰는 계정은 끄지 않는다 — 이 시험만의 사람을 담당으로 둔다
    const gone = await prisma.user.create({ data: { name: `퇴사자 ${Date.now()}`, email: `gone-${Date.now()}@example.com`, passwordHash: "x", isActive: false } })
    try {
      await prisma.taskSeriesRound.updateMany({ where: { seriesId, seq: 2 }, data: { assigneeIds: [gone.id] } })
      await passDays(seriesId, daysUntil(rounds[0].dueDate) + 1)
      await cron(page.request)
      await cron(page.request)
      expect(await prisma.task.count({ where: { name } })).toBe(1)
      const boss = await uid("팀장")
      expect(await prisma.notification.findMany({ where: { type: "task_series_blocked", entityId: id }, select: { userId: true } })).toEqual([{ userId: boss }])
      const res = await page.request.patch(`/api/task-series/${seriesId}`, { data: { rounds: [{ seq: 2, assigneeIds: [ids[2]] }] } })
      expect(res.ok(), await res.text()).toBe(true)
      expect(await prisma.task.count({ where: { name, assignees: { some: { userId: ids[2] } } } })).toBe(1)
    } finally {
      await prisma.user.delete({ where: { id: gone.id } })
    }
  })

  // 지키는 것: 서버가 회차 값을 다시 본다 — 어긋나면 업무도 반복도 생기지 않는다
  test("거부 — 지난 날짜 · 거꾸로 된 날짜 · 이미 만든 회차", async ({ page }) => {
    await login(page, "팀장")
    const me = await uid("사원1")
    const name = `ZQ 거부 ${Date.now()}`
    const post = (rounds: { dueDate: string }[]) =>
      page.request.post("/api/tasks", { data: { name, ownerIds: [me], series: { freq: "WEEKLY", rotate: false, rounds: rounds.map((r) => ({ assigneeIds: [me], skipped: false, ...r })) } } })
    const f = nextFriday()
    expect((await post([{ dueDate: addDays(seoulToday(), -1) }])).status()).toBe(400)
    expect((await post([{ dueDate: f }, { dueDate: f }])).status()).toBe(400)
    expect((await post([{ dueDate: "2027-02-30" }])).status()).toBe(400)
    expect(await prisma.task.count({ where: { name } })).toBe(0)
    expect(await prisma.taskSeries.count({ where: { name } })).toBe(0)
    const { seriesId } = await make(page, name, 2)
    expect((await page.request.patch(`/api/task-series/${seriesId}`, { data: { rounds: [{ seq: 1, skipped: true }] } })).status()).toBe(409)
  })

  // 지키는 것: MCP 도 같은 함수로 만들고 · 보고 · 고치고 · 멈춘다. 지시자가 아니면 못 고친다
  test("MCP — 만들기 · 목록 · 맞바꾸기 · 멈추기", async ({ page }) => {
    const tokenName = `반복 MCP ${Date.now()}`
    const call = async (who: DemoUser, tool: string, args: Record<string, unknown>) => {
      const token = `hadd_${randomBytes(24).toString("hex")}`
      await prisma.$executeRaw`INSERT INTO ip.mcp_tokens (user_id, name, token_hash, prefix) VALUES (${await uid(who)}, ${tokenName}, ${createHash("sha256").update(token).digest("hex")}, ${token.slice(0, 12)})`
      const res = await page.request.post("/api/ip-mcp", { headers: { authorization: `Bearer ${token}` }, data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } } })
      const body = (await res.json()) as { result?: { content?: { text: string }[]; isError?: boolean } }
      return { text: body.result?.content?.map((c) => c.text).join("\n") ?? "", isError: body.result?.isError ?? false }
    }
    try {
      const name = `ZQ MCP 반복 ${Date.now()}`
      const ids = await Promise.all(TURNS.map(uid))
      const made = await call("팀장", "create_task", { name, assignees: TURNS, deadline: nextFriday(), repeat: { every: "week", count: 4, rotate: true } })
      expect(made.isError, made.text).toBe(false)
      const series = await prisma.taskSeries.findFirstOrThrow({ where: { name } })
      expect((await roundsOf(series.id)).map((r) => r.assigneeIds[0])).toEqual([ids[0], ids[1], ids[2], ids[0]])
      expect((await call(TURNS[0], "list_task_series", {})).text).toContain(series.id)
      const swap = { series: series.id, rounds: [{ seq: 2, assignees: [TURNS[2]] }, { seq: 3, assignees: [TURNS[1]] }] }
      const before = (await call("팀장", "update_task_series", swap)).text
      expect(before).toContain("2회차")
      expect((await roundsOf(series.id))[1].assigneeIds).toEqual([ids[1]])
      await call(TURNS[0], "update_task_series", { ...swap, confirm: true })
      expect((await roundsOf(series.id))[1].assigneeIds).toEqual([ids[1]])
      await call("팀장", "update_task_series", { ...swap, confirm: true })
      expect((await roundsOf(series.id)).map((r) => r.assigneeIds[0])).toEqual([ids[0], ids[2], ids[1], ids[0]])
      await call("팀장", "update_task_series", { series: series.id, stop: true, confirm: true })
      expect((await prisma.taskSeries.findUniqueOrThrow({ where: { id: series.id } })).stoppedAt).not.toBeNull()
    } finally {
      await prisma.$executeRaw`DELETE FROM ip.mcp_tokens WHERE name = ${tokenName}`
    }
  })
})

test.describe("폰 — 반복 업무 @mobile", () => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 본다")
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  // 지키는 것: 폰의 단톡방에서도 반복 단계 · 회차 미리보기를 지나 같은 값으로 저장된다
  test("단톡방 폼 → 회차 맞바꾸기 → 상세", async ({ page }) => {
    test.setTimeout(150_000)
    await login(page, "팀장")
    const roomId = await peopleRoomId(page, await Promise.all(TURNS.map(uid)), { name: `폰 칼럼 ${Date.now()}` })
    const id = await instructWeekly(page, roomId, `ZQ 폰 칼럼 ${Date.now()}`, "phone")
    const { seriesId } = await checkWeekly(id, roomId)
    await page.goto(`/tasks/${id}`)
    await expect(page.locator(`[data-task-series="${seriesId}"]`)).toBeVisible()
    await page.locator(`[data-task-series="${seriesId}"]`).evaluate((el) => el.scrollIntoView({ block: "center" }))
    await shot(page, "series-detail-phone.png")
    await page.evaluate(() => document.documentElement.classList.add("dark"))
    await shot(page, "series-detail-phone-dark.png")
  })
})
