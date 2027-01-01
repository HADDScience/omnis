/**
 * 업무 목록 · 보드 — 위계끼리 묶어 보이고 펼치고 접는다(2026-12-30). 묶기 규칙은 lib/task-groups.ts.
 *
 * 차림
 *   R   진행 중 — 지시 · 담당 팀장
 *   ├ C1  진행 중 · 마감 지남
 *   │ └ G1  진행 중
 *   ├ C2  할 일 — 담당 사원3(사원3 의 내 업무에는 이것만 걸린다)
 *   └ C3  할 일
 *   D   완료
 *   └ DC  리뷰
 *   H   「참여자만」 — 지시 사원1 · 담당 사원2
 *   └ HC  공개. 팀장은 HC 를 보지만 상위 H 의 이름 · id 는 받지 않는다
 */
import { expect, test, type Locator, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
test.skip(!LOCAL_DB, "시험 DB 에 업무를 만든다 — 로컬 DB 에서만")
test.setTimeout(120_000)

const shots = process.env.E2E_SHOTS
const prisma = LOCAL_DB ? new PrismaClient() : (null as unknown as PrismaClient)
const tag = `묶음${Date.now().toString(36)}`
const ids: Record<string, string> = {}
const nameOf = (k: string) => `${tag} ${k}`

type Status = "TODO" | "IN_PROGRESS" | "REVIEW" | "DONE"
const statuses: Record<string, Status> = { R: "IN_PROGRESS", C1: "IN_PROGRESS", G1: "IN_PROGRESS", C2: "TODO", C3: "TODO", D: "DONE", DC: "REVIEW", H: "TODO", HC: "TODO" }

test.beforeAll(async () => {
  const user = async (name: string) => (await prisma.user.findFirstOrThrow({ where: { name }, select: { id: true } })).id
  const [lead, s1, s2, s3] = await Promise.all(["팀장", "사원1", "사원2", "사원3"].map(user))
  const mk = async (key: string, parent: string | null, instructorId: string, owner: string | null, extra: { deadline?: Date; visibility?: "MEMBERS" } = {}) => {
    const t = await prisma.task.create({
      data: {
        name: nameOf(key),
        slug: `${tag}-${key}`.toLowerCase(),
        status: statuses[key],
        instructorId,
        parentTaskId: parent ? ids[parent] : null,
        assignees: owner ? { create: [{ userId: owner }] } : undefined,
        ...extra,
      },
    })
    ids[key] = t.id
  }
  await mk("R", null, lead, lead)
  await mk("C1", "R", s1, s1, { deadline: new Date(Date.now() - 3 * 86400_000) })
  await mk("G1", "C1", s1, s1)
  await mk("C2", "R", s1, s3)
  await mk("C3", "R", s1, s1)
  await mk("D", null, s1, s1)
  await mk("DC", "D", s1, s1)
  await mk("H", null, s1, s2, { visibility: "MEMBERS" })
  await mk("HC", "H", s1, s1)
})

test.afterAll(async () => {
  await prisma?.task.deleteMany({ where: { id: { in: Object.values(ids).reverse() } } })
  await prisma?.$disconnect()
})

async function open(page: Page, user: "팀장" | "사원2" | "사원3", view: "list" | "board", url = "/tasks?scope=company") {
  await page.addInitScript((v) => {
    localStorage.setItem("omnis:nudge-off:install", "1")
    localStorage.setItem("omnis:nudge-off:push", "1")
    if (!localStorage.getItem("omnis:tasks-view")) localStorage.setItem("omnis:tasks-view", v)
  }, view)
  await login(page, user)
  await page.goto(url)
  await expect(page.locator("[data-task-count]")).toBeVisible({ timeout: 30_000 })
  // 서버는 보드로 그리고 저장한 보기로 바꾼다 — 목록이 뜬 뒤에 본다
  if (view === "list") await expect(page.getByPlaceholder("업무명 / 담당자 / 제품 검색")).toBeVisible()
}

const row = (page: Page, k: string) => page.locator(`[data-task-row="${ids[k]}"]`)
const toggle = (scope: Page | Locator, k: string) => scope.locator(`[data-tree-toggle="${ids[k]}"]`)
const head = (scope: Page | Locator, k: string) => scope.locator(`[data-tree-head="${ids[k]}"]`)
/** 보드 열 — 열 머리 글자로 찾는다 */
const column = (page: Page, label: string) =>
  page.locator("div.rounded-lg.border").filter({ has: page.locator("[data-status-head]").filter({ hasText: label }) })
const card = (scope: Page | Locator, k: string) => scope.locator(`div.cursor-grab:has(> a[href$="/tasks/${ids[k]}"])`)
const countIn = async (col: Locator) => Number(await col.locator("[data-status-head] span").last().textContent())
const shot = async (page: Page, name: string) => {
  if (!shots) return
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${shots}/${name}.png` })
}

/** 카드의 슬러그 줄을 잡아 열로 끈다 */
async function drag(page: Page, from: Locator, col: Locator) {
  const a = (await from.boundingBox())!
  const b = (await col.locator("[data-status-head]").boundingBox())!
  const [x, y] = [a.x + a.width / 2, a.y + a.height / 2]
  const [tx, ty] = [b.x + b.width / 2, b.y + b.height + 30]
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (let i = 1; i <= 12; i++) await page.mouse.move(x + ((tx - x) * i) / 12, y + ((ty - y) * i) / 12)
  await page.mouse.up()
}
const slug = (scope: Locator, k: string) => card(scope, k).getByText(`#${tag}-${k}`.toLowerCase(), { exact: true })
const statusOf = async (k: string) => (await prisma.task.findUniqueOrThrow({ where: { id: ids[k] }, select: { status: true } })).status

test.describe("목록 @tasks", () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  // 지키는 것: 하위 업무는 상위 밑에 접혀 있고, 접힌 채로도 몇 건이 있고 늦은 것이 있는지 안다. 펼친 것은 새로고침 · 뒤로 가기에도 남는다
  test("접힘 → 펼침 → 새로고침 · 상세 갔다 뒤로 가도 그대로, hydration 오류 없음", async ({ page }) => {
    const errors: string[] = []
    page.on("console", (m) => m.type() === "error" && /hydrat/i.test(m.text()) && errors.push(m.text()))
    page.on("pageerror", (e) => errors.push(e.message))
    await open(page, "팀장", "list")
    await expect(row(page, "R")).toBeVisible()
    await expect(toggle(page, "R")).toHaveAttribute("aria-expanded", "false")
    await expect(toggle(page, "R")).toHaveAccessibleName(`${nameOf("R")} 하위 업무 4건, 지연 1건`)
    for (const k of ["C1", "G1", "C2", "C3"]) await expect(row(page, k)).toHaveCount(0)
    await shot(page, "list-collapsed-1440")

    await toggle(page, "R").click()
    await expect(toggle(page, "R")).toHaveAttribute("aria-expanded", "true")
    // 상태가 달라도 상위 밑에. 손자는 한 번 더 펼친다
    for (const k of ["C1", "C2", "C3"]) await expect(row(page, k)).toBeVisible()
    await expect(row(page, "G1")).toHaveCount(0)
    await toggle(page, "C1").click()
    await expect(page.locator("[data-tree-depth='2']").filter({ has: row(page, "G1") })).toBeVisible()
    const x = async (k: string) => (await row(page, k).boundingBox())!.x
    expect(await x("C1")).toBeGreaterThan(await x("R"))
    expect(await x("G1")).toBeGreaterThan(await x("C1"))
    await shot(page, "list-expanded-1440")

    await page.reload()
    await expect(row(page, "G1")).toBeVisible({ timeout: 30_000 })
    await row(page, "G1").getByRole("link").click()
    await page.waitForURL(`**/tasks/${ids.G1}`)
    await page.goBack()
    await expect(row(page, "G1")).toBeVisible({ timeout: 30_000 })
    await toggle(page, "R").click()
    await expect(row(page, "C1")).toHaveCount(0)
    expect(errors).toEqual([])
  })

  // 지키는 것: 상위가 완료여도 안 끝난 하위가 완료 구획에 묻히지 않고, 구획 건수의 합은 전체 건수다
  test("완료한 상위의 묶음은 안 끝난 하위의 구획에 · 구획 건수의 합 = 전체", async ({ page }) => {
    await open(page, "팀장", "list")
    await expect(toggle(page, "D")).toBeAttached({ timeout: 30_000 })
    const section = await row(page, "D").evaluate((el) => {
      let at: Element | null = el
      while (at && !at.matches("[data-status-head]")) at = at.previousElementSibling
      return at?.textContent ?? ""
    })
    expect(section).toContain("리뷰")
    // 끝까지 그린 뒤 구획 머리를 모두 센다
    const more = page.getByRole("button", { name: /건 더 보기$/ })
    while (await more.isVisible()) await more.click()
    const heads = await page.locator("[data-status-head] span:last-child").allTextContents()
    const total = Number((await page.locator("[data-task-count]").textContent())!.replace(/\D/g, ""))
    expect(heads.reduce((n, h) => n + Number(h), 0)).toBe(total)
  })

  // 지키는 것: 찾은 하위 업무는 묶음에 숨지 않는다
  test("검색에 하위만 걸리면 저절로 펼쳐지고, 상위는 이름뿐인 머리", async ({ page }) => {
    await open(page, "팀장", "list")
    await page.getByPlaceholder("업무명 / 담당자 / 제품 검색").fill(nameOf("C3"))
    await expect(row(page, "C3")).toBeVisible()
    await expect(row(page, "R")).toHaveCount(0)
    await expect(head(page, "R")).toContainText(nameOf("R"))
    await expect(page.locator("[data-status-head]")).toHaveText(/할 일\s*1$/)
    await shot(page, "list-search-1440")
  })

  test("내 업무에 하위만 걸려도 같다 — 결과 건수는 걸린 업무만", async ({ page }) => {
    await open(page, "사원3", "list", "/tasks")
    await expect(row(page, "C2")).toBeVisible()
    await expect(head(page, "R")).toBeVisible()
    await expect(row(page, "R")).toHaveCount(0)
    const total = Number((await page.locator("[data-task-count]").textContent())!.replace(/\D/g, ""))
    expect(await page.locator("[data-task-row]").count()).toBe(total)
  })

  // 지키는 것: 볼 수 없는 상위는 묶음 머리로도 이름이 새지 않는다
  test("거부 — 참여자가 아닌 「참여자만」 상위는 이름 · id 가 응답에 없다. 참여자에게는 상위로 묶인다", async ({ page }) => {
    await open(page, "팀장", "list")
    const raw = await (await page.request.get("/tasks?scope=company")).text()
    expect(raw).toContain(ids.HC)
    // 화면으로 넘긴 상위 id 에 없다
    const parentIds = [...raw.matchAll(/parentId\\*":\\*"([0-9a-f-]{36})/g)].map((m) => m[1])
    expect(parentIds).toContain(ids.R)
    expect(parentIds).not.toContain(ids.H)
    // 응답 전체에도 없다. 개발 서버(next dev)는 디버그용으로 DB 응답 원본을 끼워 넣어 볼 수 없다 — CI 는 프로덕션 빌드다
    if (!raw.includes("webpack-internal")) expect(raw).not.toContain(ids.H)
    expect(raw).not.toContain(`${nameOf("H")}"`)
    await page.getByPlaceholder("업무명 / 담당자 / 제품 검색").fill(nameOf("HC"))
    await expect(row(page, "HC")).toBeVisible()
    await expect(page.locator("[data-tree-head]")).toHaveCount(0)
  })

  test("참여자(사원2)에게는 「참여자만」 상위 밑에 묶인다", async ({ page }) => {
    await open(page, "사원2", "list")
    await page.getByPlaceholder("업무명 / 담당자 / 제품 검색").fill(nameOf("HC"))
    await expect(head(page, "H")).toContainText(nameOf("H"))
  })
})

test.describe("보드 @tasks", () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  // 지키는 것: 카드는 제 상태 열에 있고, 상위가 다른 열에 있으면 그 이름 밑에 모인다. 머리는 건수에 들지 않고 끌리지 않는다
  test("같은 열의 하위는 상위 카드 밑에 접히고, 다른 열의 하위는 상위 이름 머리 밑에", async ({ page }) => {
    await open(page, "팀장", "board")
    const doing = column(page, "진행 중")
    const todo = column(page, "할 일")
    await expect(toggle(doing, "R")).toHaveAccessibleName(`${nameOf("R")} 하위 업무 2건, 지연 1건`)
    await expect(card(doing, "C1")).toHaveCount(0)
    await expect(head(todo, "R")).toBeVisible()
    await expect(card(todo, "C2")).toBeVisible()
    await expect(card(todo, "C3")).toBeVisible()
    await shot(page, "board-collapsed-1440")

    // 건수는 카드만 — 접어도 그대로
    const before = await countIn(todo)
    await toggle(todo, "R").click()
    await expect(card(todo, "C2")).toHaveCount(0)
    expect(await countIn(todo)).toBe(before)
    await toggle(todo, "R").click()

    await toggle(doing, "R").click()
    await toggle(doing, "C1").click()
    await expect(card(doing, "G1")).toBeVisible()
    await shot(page, "board-expanded-1440")
    expect(new URL(page.url()).pathname).toBe("/tasks")
  })

  // 지키는 것: 펼치기 단추 · 머리를 잡아끌어도 아무 업무도 옮겨지지 않는다
  test("펼치기 단추와 머리는 끌기를 시작하지 않는다", async ({ page }) => {
    await open(page, "팀장", "board")
    const patches: string[] = []
    page.on("request", (r) => r.method() === "PATCH" && patches.push(r.url()))
    await drag(page, toggle(column(page, "진행 중"), "R"), column(page, "리뷰"))
    await drag(page, head(column(page, "할 일"), "R"), column(page, "리뷰"))
    await page.waitForTimeout(500)
    expect(patches).toEqual([])
    expect(await statusOf("R")).toBe("IN_PROGRESS")
  })

  // 지키는 것: 상위를 옮겨도 하위의 상태는 그대로이고, 옮긴 카드와 남은 카드가 모두 화면에 있다
  test("접힌 묶음의 상위를 옮기면 그 카드만 옮겨지고 하위는 머리 밑에 남는다 · 하위를 옮기면 새 열의 상위 밑에 펼쳐 보인다", async ({ page }) => {
    await open(page, "팀장", "board")
    const doing = column(page, "진행 중")
    const review = column(page, "리뷰")
    const todo = column(page, "할 일")
    await expect(toggle(doing, "R")).toHaveAttribute("aria-expanded", "false")
    await drag(page, slug(doing, "R"), review)
    // 하위 업무가 있는 카드라 묻는다(board-move-children.spec.ts) — 이 업무만 옮긴다
    await page.locator("[data-move-children]").getByRole("button", { name: "이 업무만", exact: true }).click({ timeout: 45_000 })
    await expect(card(review, "R")).toBeVisible()
    await expect(head(doing, "R")).toBeVisible()
    await expect(card(doing, "C1")).toBeVisible()
    await expect.poll(() => statusOf("R")).toBe("REVIEW")
    expect(await Promise.all(["C1", "G1", "C2", "C3"].map(statusOf))).toEqual(["IN_PROGRESS", "IN_PROGRESS", "TODO", "TODO"])

    // 리뷰에는 아직 R 의 하위가 없다 — C2 를 옮기면 R 밑에 들어가고, 접힌 채로 사라지지 않는다
    await expect(toggle(review, "R")).toHaveCount(0)
    await drag(page, slug(todo, "C2"), review)
    await expect(review.locator(`[data-tree-depth='1']:has(a[href$="/tasks/${ids.C2}"])`)).toBeVisible()
    await expect(toggle(review, "R")).toHaveAttribute("aria-expanded", "true")
    await expect.poll(() => statusOf("C2")).toBe("REVIEW")
    await expect(card(todo, "C3")).toBeVisible()
    await expect(card(todo, "C2")).toHaveCount(0)
    // 새로 열어도 같다
    await page.reload()
    await expect(card(review, "C2")).toBeVisible({ timeout: 30_000 })
    await shot(page, "board-moved-1440")
    for (const k of ["R", "C2"]) await prisma.task.update({ where: { id: ids[k] }, data: { status: statuses[k] } })
  })
})

test.describe("폰 @tasks @mobile", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  /** 보이지 않는 막(::after)까지 넣은 누르는 자리 */
  const hit = (l: Locator) => l.evaluate((el) => { const s = getComputedStyle(el, "::after"); return [parseFloat(s.width), parseFloat(s.height)] })

  // 지키는 것: 폰에서도 손자까지 펼쳐 볼 수 있고, 이름이 짓눌리거나 화면이 옆으로 넘치지 않는다
  test("목록 — 펼쳐도 넘치지 않고 이름 자리가 남는다, 누르는 자리 44px", async ({ page }) => {
    await open(page, "팀장", "list")
    const [w, h] = await hit(toggle(page, "R"))
    expect(w).toBeGreaterThanOrEqual(44)
    expect(h).toBeGreaterThanOrEqual(44)
    await shot(page, "list-collapsed-390")
    await toggle(page, "R").tap()
    await toggle(page, "C1").tap()
    await expect(row(page, "G1")).toBeVisible()
    expect((await row(page, "G1").getByText(nameOf("G1")).boundingBox())!.width).toBeGreaterThanOrEqual(90)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await shot(page, "list-expanded-390")
  })

  test("보드 — 진행 중 탭에서 펼치고, 할 일 탭에서는 상위 이름 머리 밑에", async ({ page }) => {
    await open(page, "팀장", "board")
    await expect(head(page, "R").filter({ visible: true })).toBeVisible()
    await shot(page, "board-heads-390")
    await page.getByRole("tab", { name: /진행 중/ }).tap()
    await shot(page, "board-collapsed-390")
    await toggle(page, "R").filter({ visible: true }).tap()
    await toggle(page, "C1").filter({ visible: true }).tap()
    await expect(card(page, "G1").filter({ visible: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await shot(page, "board-expanded-390")
  })
})

test.describe("다크 @tasks", () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" })
  test.skip(!shots, "화면 캡처용")

  test("목록 · 보드 캡처", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("theme", "dark"))
    await open(page, "팀장", "list")
    await toggle(page, "R").click()
    await shot(page, "list-expanded-dark-1440")
    await page.getByRole("button", { name: "보드", exact: true }).click()
    await expect(card(page, "C1").first()).toBeVisible()
    await shot(page, "board-expanded-dark-1440")
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole("tab", { name: /진행 중/ }).click()
    await shot(page, "board-expanded-dark-390")
  })
})
