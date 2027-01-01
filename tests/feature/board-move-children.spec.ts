/**
 * 보드에서 상위 업무를 옮기면 하위 업무도 옮길지 묻는다(2026-12-31). 판정은 lib/task-children-move.ts.
 *
 * 차림(시험마다 새로 만든다. 옮기는 사람은 팀장)
 *   P  할 일
 *   ├ A  할 일
 *   │ └ G  진행 중(손자)
 *   ├ D  완료
 *   ├ V  할 일 · 보관
 *   └ H  할 일 · 「참여자만」 — 팀장은 참여자가 아니다(hidden 을 켠 시험만)
 *   L  할 일, 하위 없음
 */
import { expect, test, type Locator, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
test.skip(!LOCAL_DB, "시험 DB 에 업무를 만든다 — 로컬 DB 에서만")
test.setTimeout(120_000)

const shots = process.env.E2E_SHOTS
const prisma = LOCAL_DB ? new PrismaClient() : (null as unknown as PrismaClient)
type Status = "TODO" | "IN_PROGRESS" | "REVIEW" | "DONE"
const LEAD = "팀장"

let tag = ""
let ids: Record<string, string> = {}
const userId = async (name: string) => (await prisma.user.findFirstOrThrow({ where: { name }, select: { id: true } })).id

async function plant({ hidden = false } = {}) {
  tag = `함께${Date.now().toString(36)}`
  ids = {}
  const [lead, s1, s2] = await Promise.all([LEAD, "사원1", "사원2"].map(userId))
  const mk = async (key: string, parent: string | null, status: Status, extra: { archived?: boolean; visibility?: "MEMBERS"; completedAt?: Date } = {}) => {
    const mine = !extra.visibility
    const t = await prisma.task.create({
      data: {
        name: `${tag} ${key}`,
        slug: `${tag}-${key}`.toLowerCase(),
        status,
        instructorId: mine ? lead : s1,
        parentTaskId: parent ? ids[parent] : null,
        assignees: { create: [{ userId: mine ? s1 : s2 }] },
        ...extra,
      },
    })
    ids[key] = t.id
  }
  await mk("P", null, "TODO")
  await mk("A", "P", "TODO")
  await mk("G", "A", "IN_PROGRESS")
  await mk("D", "P", "DONE", { completedAt: new Date("2026-12-01T00:00:00Z") })
  await mk("V", "P", "TODO", { archived: true })
  if (hidden) await mk("H", "P", "TODO", { visibility: "MEMBERS" })
  await mk("L", null, "TODO")
}

const savedChoice = async () => ((await prisma.user.findFirstOrThrow({ where: { name: LEAD }, select: { workspaceLayout: true } })).workspaceLayout as Record<string, unknown> | null)?.boardMoveChildren ?? null
const forget = () => prisma.$executeRaw`UPDATE "User" SET "workspaceLayout" = "workspaceLayout" - 'boardMoveChildren' WHERE "name" = ${LEAD} AND jsonb_typeof("workspaceLayout") = 'object'`
/** 지금 DB 의 상태 — 「P:TODO A:TODO …」 */
const states = async () => {
  const rows = await prisma.task.findMany({ where: { id: { in: Object.values(ids) } }, select: { id: true, status: true } })
  const by = new Map(rows.map((r) => [r.id, r.status]))
  return Object.entries(ids).map(([k, id]) => `${k}:${by.get(id)}`).join(" ")
}

test.beforeEach(async () => {
  await forget()
})
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" })
  await prisma.task.deleteMany({ where: { id: { in: Object.values(ids) } } })
  await forget()
})
test.afterAll(async () => {
  await prisma?.$disconnect()
})

async function open(page: Page, url = "/tasks?scope=company") {
  await page.addInitScript(() => {
    localStorage.setItem("omnis:nudge-off:install", "1")
    localStorage.setItem("omnis:nudge-off:push", "1")
    localStorage.setItem("omnis:tasks-view", "board")
  })
  await login(page, LEAD)
  await page.goto(url)
  await expect(card(page, "P")).toBeVisible({ timeout: 30_000 })
}

const column = (page: Page, label: string) =>
  page.locator("div.rounded-lg.border").filter({ has: page.locator("[data-status-head]").filter({ hasText: label }) })
const card = (scope: Page | Locator, k: string) => scope.locator(`div.cursor-grab:has(> a[href$="/tasks/${ids[k]}"])`)
const dialog = (page: Page) => page.locator("[data-move-children]")
/** 물음이 뜬다 — 개발 서버는 저장 라우트를 처음 부를 때 묶느라 오래 걸린다 */
const asks = (page: Page, text: string) => expect(dialog(page)).toContainText(text, { timeout: 45_000 })
const button = (page: Page, name: string) => dialog(page).getByRole("button", { name, exact: true })
const shot = async (page: Page, name: string) => {
  if (!shots) return
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${shots}/${name}.png` })
}

/** 카드의 슬러그 줄을 잡아 열로 끈다 */
async function drag(page: Page, k: string, to: string) {
  const grip = card(page, k).getByText(`#${tag}-${k}`.toLowerCase(), { exact: true })
  await grip.scrollIntoViewIfNeeded()
  const a = (await grip.boundingBox())!
  const b = (await column(page, to).locator("[data-status-head]").boundingBox())!
  const [x, y, tx, ty] = [a.x + a.width / 2, a.y + a.height / 2, b.x + b.width / 2, b.y + b.height + 30]
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (let i = 1; i <= 12; i++) await page.mouse.move(x + ((tx - x) * i) / 12, y + ((ty - y) * i) / 12)
  await page.mouse.up()
}
const patched = (page: Page) => page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().includes("/api/tasks/"))

test.describe("상위 업무를 옮길 때 하위 업무 @tasks", () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  // 지키는 것: 손자까지 옮기고, 완료 · 보관한 하위는 그대로. 업무마다 이력이 한 줄씩 남고 사람에게 새 알림은 가지 않는다
  test("함께 옮기기 — 손자까지. 완료 · 보관한 하위는 그대로, 이력은 업무마다, 새 알림 없음", async ({ page }) => {
    await plant()
    await open(page)
    const notices = await prisma.notification.count()
    await drag(page, "P", "리뷰")
    await asks(page, "하위 업무 2개도 리뷰로 옮길까요?")
    await expect(dialog(page)).not.toContainText("권한")
    // 고르기 전에는 아무것도 바뀌지 않았다. 카드는 새 칸에서 기다린다
    expect(await states()).toBe("P:TODO A:TODO G:IN_PROGRESS D:DONE V:TODO L:TODO")
    await expect(card(column(page, "리뷰"), "P")).toBeVisible()
    await shot(page, "dialog-1440")
    await button(page, "함께 옮기기").click()
    await expect.poll(states).toBe("P:REVIEW A:REVIEW G:REVIEW D:DONE V:TODO L:TODO")
    await expect(dialog(page)).toHaveCount(0)
    await expect(column(page, "리뷰").locator(`[data-tree-toggle="${ids.P}"]`)).toContainText("하위 업무 2")
    const events = await prisma.taskEvent.findMany({ where: { taskId: { in: Object.values(ids) } }, select: { taskId: true, field: true, after: true } })
    expect(events.map((e) => `${e.taskId} ${e.field} ${e.after}`).sort()).toEqual([ids.P, ids.A, ids.G].map((id) => `${id} status REVIEW`).sort())
    expect(await prisma.notification.count()).toBe(notices)
    // 기억하지 않았다
    expect(await savedChoice()).toBeNull()
  })

  test("완료로 함께 — 완료 시각이 찍히고, 전에 끝난 하위의 완료 시각은 그대로", async ({ page }) => {
    await plant()
    await open(page)
    await drag(page, "P", "완료")
    await asks(page, "하위 업무 2개도 완료로 옮길까요?")
    await button(page, "함께 옮기기").click()
    await expect.poll(states).toBe("P:DONE A:DONE G:DONE D:DONE V:TODO L:TODO")
    const at = async (k: string) => (await prisma.task.findUniqueOrThrow({ where: { id: ids[k] }, select: { completedAt: true } })).completedAt?.toISOString()
    expect(await at("A")).toBeTruthy()
    expect(await at("G")).toBe(await at("P"))
    expect(await at("D")).toBe("2026-12-01T00:00:00.000Z")
  })

  test("이 업무만 — 하위는 그대로", async ({ page }) => {
    await plant()
    await open(page)
    await drag(page, "P", "진행 중")
    // 손자는 이미 진행 중이라 세지 않는다
    await asks(page, "하위 업무 1개도 진행 중으로 옮길까요?")
    await button(page, "이 업무만").click()
    await expect.poll(states).toBe("P:IN_PROGRESS A:TODO G:IN_PROGRESS D:DONE V:TODO L:TODO")
    await expect(card(column(page, "진행 중"), "P")).toBeVisible()
  })

  // 지키는 것: 취소는 저장도 기억도 하지 않는다 — 「다시 보지 않기」 를 켜 두었어도
  test("취소(Esc · 바깥 누르기) — 카드가 제자리로, 체크해 두었어도 기억하지 않는다", async ({ page }) => {
    await plant()
    await open(page)
    for (const close of [() => page.keyboard.press("Escape"), () => page.mouse.click(20, 450)]) {
      await drag(page, "P", "리뷰")
      await expect(dialog(page)).toBeVisible()
      await dialog(page).getByRole("checkbox").click()
      await close()
      await expect(dialog(page)).toHaveCount(0)
      await expect(card(column(page, "할 일"), "P")).toBeVisible()
      await expect(card(column(page, "리뷰"), "P")).toHaveCount(0)
    }
    expect(await states()).toBe("P:TODO A:TODO G:IN_PROGRESS D:DONE V:TODO L:TODO")
    expect(await savedChoice()).toBeNull()
  })

  test("다시 보지 않기 — 두 선택을 기억해 묻지 않고, 필터 메뉴에서 매번 묻기로 되돌린다", async ({ page }) => {
    await plant()
    await open(page)
    const remember = async (name: string) => {
      await dialog(page).getByRole("checkbox").click()
      await button(page, name).click()
      await expect(dialog(page)).toHaveCount(0)
    }
    const setting = async (key: string) => {
      await page.getByRole("button", { name: "필터", exact: true }).click()
      await expect(page.locator('[data-children-move][aria-checked="true"]')).toHaveCount(1)
      await page.locator(`[data-children-move="${key}"]`).click()
      await expect.poll(savedChoice).toBe(key)
      await page.keyboard.press("Escape")
      await expect(page.locator("[data-children-move]")).toHaveCount(0)
    }

    await drag(page, "P", "리뷰")
    await expect(dialog(page)).toBeVisible()
    await remember("함께 옮기기")
    await expect.poll(states).toBe("P:REVIEW A:REVIEW G:REVIEW D:DONE V:TODO L:TODO")
    await expect.poll(savedChoice).toBe("with")

    // 새로 열어도 기억한다 — 묻지 않고 함께
    await page.reload()
    await expect(card(page, "P")).toBeVisible({ timeout: 30_000 })
    await drag(page, "P", "할 일")
    await expect.poll(states).toBe("P:TODO A:TODO G:TODO D:DONE V:TODO L:TODO")
    await expect(dialog(page)).toHaveCount(0)

    // 되돌리면 다시 묻는다
    await setting("ask")
    await drag(page, "P", "리뷰")
    await expect(dialog(page)).toBeVisible()
    await remember("이 업무만")
    await expect.poll(savedChoice).toBe("only")
    await expect.poll(states).toBe("P:REVIEW A:TODO G:TODO D:DONE V:TODO L:TODO")
    await page.reload()
    await expect(card(page, "P")).toBeVisible({ timeout: 30_000 })
    await drag(page, "P", "진행 중")
    await expect.poll(states).toBe("P:IN_PROGRESS A:TODO G:TODO D:DONE V:TODO L:TODO")
    await expect(dialog(page)).toHaveCount(0)
    if (shots) {
      await page.getByRole("button", { name: "필터", exact: true }).click()
      await shot(page, "setting-1440")
    }
  })

  // 지키는 것: 볼 수 없는 하위는 옮기지 않고 수만 알린다. 이름 · id 는 응답에 없다
  test("거부 — 권한 없는 하위는 옮기지 않고 수만 적는다. 이름 · id 는 응답에 없다", async ({ page }) => {
    await plant({ hidden: true })
    await open(page)
    const res = patched(page)
    await drag(page, "P", "리뷰")
    const body = await (await res).text()
    expect(JSON.parse(body)).toEqual({ ask: { ids: [ids.A, ids.G].sort(), blocked: 1 } })
    expect(body).not.toContain(ids.H)
    await asks(page, "하위 업무 2개도 리뷰로 옮길까요?")
    await expect(dialog(page)).toContainText("권한이 없는 하위 업무 1개는 옮기지 않습니다")
    await shot(page, "dialog-blocked-1440")
    await button(page, "함께 옮기기").click()
    await expect.poll(states).toBe("P:REVIEW A:REVIEW G:REVIEW D:DONE V:TODO H:TODO L:TODO")
  })

  test("하위 없는 카드 · 옮길 하위가 없는 카드는 묻지 않는다", async ({ page }) => {
    await plant()
    await open(page)
    for (const [k, to, want] of [["L", "리뷰", "REVIEW"], ["A", "진행 중", "IN_PROGRESS"]] as const) {
      if (k === "A") await column(page, "할 일").locator(`[data-tree-toggle="${ids.P}"]`).click()
      const res = patched(page)
      await drag(page, k, to)
      expect(await (await res).json()).not.toHaveProperty("ask")
      await expect.poll(async () => (await states()).includes(`${k}:${want}`)).toBe(true)
      await expect(dialog(page)).toHaveCount(0)
    }
  })

  test("필터에 가려진 하위도 세고 옮긴다", async ({ page }) => {
    await plant()
    // 사원3 을 P 에만 넣는다 — 사원3 의 업무로 거르면 P 만 보인다
    const s3 = await userId("사원3")
    await prisma.taskAssignee.create({ data: { taskId: ids.P, userId: s3 } })
    await open(page, `/tasks?assignee=${s3}`)
    await expect(card(page, "A")).toHaveCount(0)
    await drag(page, "P", "리뷰")
    await asks(page, "하위 업무 2개도 리뷰로 옮길까요?")
    await button(page, "함께 옮기기").click()
    await expect.poll(states).toBe("P:REVIEW A:REVIEW G:REVIEW D:DONE V:TODO L:TODO")
  })

  test("저장이 실패하면 상위 · 하위가 모두 제자리로 돌아가고 알린다", async ({ page }) => {
    await plant()
    await open(page)
    await column(page, "할 일").locator(`[data-tree-toggle="${ids.P}"]`).click()
    await expect(card(column(page, "할 일"), "A")).toBeVisible()
    await drag(page, "P", "리뷰")
    await expect(dialog(page)).toBeVisible()
    await page.route("**/api/tasks/*", async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback()
      await new Promise((r) => setTimeout(r, 800))
      await route.fulfill({ status: 500, json: { error: "시험 실패" } })
    })
    await button(page, "함께 옮기기").click()
    await expect(card(column(page, "리뷰"), "A")).toBeVisible()
    await expect(page.getByText("상태 변경 실패")).toBeVisible()
    for (const k of ["P", "A"]) await expect(card(column(page, "할 일"), k)).toBeVisible()
    await expect(card(column(page, "진행 중"), "G")).toBeVisible()
    expect(await states()).toBe("P:TODO A:TODO G:IN_PROGRESS D:DONE V:TODO L:TODO")
  })

  test("children 은 status 와만 — 다른 칸과 섞거나 모르는 값이면 400, 바뀌는 것 없음", async ({ page }) => {
    await plant()
    await login(page, LEAD)
    for (const data of [{ children: "with" }, { status: "REVIEW", children: "all" }, { status: "REVIEW", children: "with", name: "x" }, { status: "NOPE", children: "with" }])
      expect((await page.request.patch(`/api/tasks/${ids.P}`, { data })).status(), JSON.stringify(data)).toBe(400)
    expect(await states()).toBe("P:TODO A:TODO G:IN_PROGRESS D:DONE V:TODO L:TODO")
  })
})

test.describe("폰 @tasks @mobile", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("물음 창이 폭 안에 들어오고 단추는 44px, 설정도 필터 메뉴에 있다", async ({ page }) => {
    await plant({ hidden: true })
    await open(page)
    // 꾹 눌러 끄는 대신 마우스로 — 놓는 자리는 상태 탭
    const grip = card(page, "P").getByText(`#${tag}-p`, { exact: true })
    await grip.scrollIntoViewIfNeeded()
    const a = (await grip.boundingBox())!
    const b = (await page.getByRole("tab", { name: /리뷰/ }).boundingBox())!
    const [x, y, tx, ty] = [a.x + a.width / 2, a.y + a.height / 2, b.x + b.width / 2, b.y + b.height / 2]
    await page.mouse.move(x, y)
    await page.mouse.down()
    for (let i = 1; i <= 12; i++) await page.mouse.move(x + ((tx - x) * i) / 12, y + ((ty - y) * i) / 12)
    await page.mouse.up()
    await asks(page, "하위 업무 2개도 리뷰로 옮길까요?")
    await shot(page, "dialog-390")
    // 창은 95% 크기에서 커지며 뜬다 — 다 커진 뒤에 잰다
    for (const name of ["함께 옮기기", "이 업무만"]) await expect.poll(async () => (await button(page, name).boundingBox())!.height).toBeGreaterThanOrEqual(44)
    const box = (await dialog(page).boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(390)
    await button(page, "이 업무만").tap()
    await expect.poll(states).toBe("P:REVIEW A:TODO G:IN_PROGRESS D:DONE V:TODO H:TODO L:TODO")
    await page.getByRole("button", { name: "필터", exact: true }).tap()
    await expect(page.locator("[data-children-move]")).toHaveCount(3)
    await shot(page, "setting-390")
  })
})
