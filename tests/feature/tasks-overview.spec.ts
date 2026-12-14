import { test, expect } from "@playwright/test"
import { login } from "./_setup"
import {
  chooseAssignees,
  openTasksOverview,
  pickTasksScope,
  switchTasksView,
  toggleStalledTasks,
  visibleTaskCount,
} from "./_actions"

test.describe("업무 탭 — 범위 · 진척도 · 담당 미배정 · 관계도", { tag: "@tasks" }, () => {
  test.beforeEach(async ({ page }) => {
    await login(page, "팀장")
    // 로그인 뒤 첫 화면은 채팅이다 — 업무 탭은 직접 연다. 팀장은 시드에 담당 업무가 없어 회사 범위로 본다
    await page.goto("/tasks?scope=company")
  })

  // 지키는 것: 제목줄 알림 옆에 진척도가 있고, 누르면 기간(이번 주 · 이번 달 · 전체)을 고른다.
  // 예전 현황 띠(진행률 · 멈춤 · 담당 미배정 · 사람 칩 · 상세)는 없다
  test("제목줄 진척도 — 기본 이번 주, 이번 달로 바꾼다", async ({ page }) => {
    const progress = page.locator("[data-header-progress]")
    await expect(progress).toBeVisible()
    await expect(progress).toHaveAccessibleName(/^진행률 이번 주 \d+%$/)
    await progress.click()
    await page.getByRole("menuitemradio", { name: "이번 달" }).click()
    await expect(progress).toHaveAccessibleName(/^진행률 이번 달 \d+%$/)
    await expect(page.getByRole("button", { name: "상세", exact: true })).toHaveCount(0)
    await expect(page.getByRole("link", { name: /^멈춤/ })).toHaveCount(0)
  })

  // 지키는 것: 「멈춤」 은 필터 메뉴 안에 있고, 걸면 툴바 칩(×)으로 푼다 — 범위(회사)는 그대로다
  test("「멈춤」 은 필터 메뉴의 항목이다 — 칩으로 풀고 범위는 지킨다", async ({ page }) => {
    await toggleStalledTasks(page)
    await expect(page).toHaveURL(/\/tasks\?scope=company&filter=stalled$/)
    await expect(page.getByRole("link", { name: "멈춰 있는 업무 필터 해제" })).toBeVisible()
    await toggleStalledTasks(page)
    await expect(page).toHaveURL(/\/tasks\?scope=company$/)
  })

  // 지키는 것: 업무 탭은 내 업무가 기본이고, 「내 업무 ▾」 에서 회사 · 구성원(더보기)으로 바꾼다
  test("범위 — 기본 내 업무, 회사 · 더보기의 구성원으로 바꾼다", async ({ page }) => {
    await page.goto("/tasks")
    await expect(page.locator("[data-tasks-scope]")).toHaveText("내 업무")
    const mine = await visibleTaskCount(page)
    await pickTasksScope(page, "회사")
    await expect(page).toHaveURL(/\/tasks\?scope=company$/)
    await expect.poll(() => visibleTaskCount(page)).toBeGreaterThan(mine)
    await pickTasksScope(page, { member: "사원1" })
    await expect(page).toHaveURL(/\/tasks\?assignee=/)
    await expect(page.locator("[data-tasks-scope]")).toHaveText("사원1")
  })

  // 지키는 것: 담당 미배정은 화면 아래 스낵바 — 누르면 시트로 전부 보고 그 자리에서 담당을 지정한다.
  // 접으면 오른쪽 아래 단추(개수)가 되고, 누르면 다시 펼친다.
  // 미배정 업무는 데모 시드의 3건이다(prisma/demo-seed.ts) — 담당은 화면 · API 로 비울 수 없고, 미배정이 0건이면 스낵바가 없다
  test("담당 미배정 스낵바 — 시트에서 담당 지정 · 접고 펼치기", async ({ page }) => {
    const snack = page.locator("[data-unassigned-snackbar]")
    await expect(snack).toBeVisible()
    const n = Number((await snack.locator("[data-open]").textContent())?.replace(/\D/g, ""))
    expect(n).toBeGreaterThan(0)
    await snack.locator("[data-open]").click()
    const sheet = page.locator("[data-unassigned-sheet]")
    await expect(sheet.locator("[data-task-row]")).toHaveCount(Math.min(n, 40))
    const first = sheet.locator("[data-task-row]").first()
    const taskId = await first.getAttribute("data-task-row")
    await first.locator(`[data-quick-assign-chip="${taskId}"]`).click()
    await chooseAssignees(page.locator(`[data-quick-assign-pop="${taskId}"]`), ["사원1"])
    await expect(sheet.locator(`[data-task-row="${taskId}"]`)).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(snack.locator("[data-open]")).toContainText(String(n - 1))

    await snack.locator("[data-collapse]").click()
    const fab = page.locator("[data-unassigned-fab]")
    await expect(fab).toContainText(String(n - 1))
    await expect(snack).toHaveCount(0)
    await page.reload()
    await expect(page.locator("[data-unassigned-fab]")).toBeVisible()
    await page.locator("[data-unassigned-fab]").click()
    await expect(page.locator("[data-unassigned-snackbar]")).toBeVisible()
  })

  // 지키는 것: 화면 전체가 한 번에 스크롤하고, 보드의 상태 열 머리는 제목줄 밑에 붙는다
  test("화면 전체 스크롤 · 상태 열 머리가 위에 붙는다", async ({ page }) => {
    await switchTasksView(page, "보드")
    const scroller = page.locator("[data-main-scroll]")
    const head = page.locator("[data-status-head]").filter({ visible: true }).first()
    await expect(head).toBeVisible()
    const header = await page.locator("header").first().boundingBox()
    await scroller.evaluate((el) => el.scrollTo(0, el.scrollHeight))
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    const box = await head.boundingBox()
    expect(Math.abs(box!.y - (header!.y + header!.height))).toBeLessThan(3)
  })

  // 지키는 것: 필터 칩은 서버에 다시 묻지 않고 그 자리에서 거른다 — 누른 뒤 화면이 멈췄다가
  // 한꺼번에 바뀌던 블로킹 내비게이션(2026-10-29)이 돌아오지 않는다
  test("필터 칩은 서버 재요청 없이 바로 거른다", async ({ page }) => {
    const all = await visibleTaskCount(page)
    const rsc: string[] = []
    // 보이는 링크를 미리 받는 요청(next-router-prefetch)은 운영 빌드에서 늘 생긴다 — 이 화면을 다시 그리러 가는 것만 센다
    page.on("request", (r) => {
      const h = r.headers()
      if (h["rsc"] && !h["next-router-prefetch"] && new URL(r.url()).pathname === "/tasks") rsc.push(r.url())
    })
    await toggleStalledTasks(page)
    await expect(page).toHaveURL(/\/tasks\?scope=company&filter=stalled$/)
    await expect.poll(() => visibleTaskCount(page)).not.toBe(all)
    await toggleStalledTasks(page)
    await expect.poll(() => visibleTaskCount(page)).toBe(all)
    expect(rsc, "필터를 바꿀 때 서버 컴포넌트를 다시 받으면 안 된다").toEqual([])
  })

  // 지키는 것: 진척도 메뉴의 「업무 현황」 에서 멈춘 업무와 팀원별 현황을 자세히 본다
  test("「업무 현황」 시트가 멈춘 업무·팀원별 현황을 보여 준다", async ({ page }) => {
    await openTasksOverview(page)
    await expect(page.getByText("멈춰 있는 업무").first()).toBeVisible()
    await page.getByRole("tab", { name: "팀원별" }).click()
    await expect(page.getByText("팀원별 현황", { exact: true })).toBeVisible()
  })

  // 지키는 것: 관계도 보기가 업무를 노드로 그린다
  test("관계도 보기가 0이 아닌 노드를 그린다 (시드 데이터 검증)", async ({ page }) => {
    await switchTasksView(page, "관계도")
    await expect(page.locator(".react-flow__node").first()).toBeVisible()
    expect(await page.locator(".react-flow__node").count()).toBeGreaterThan(0)
  })

  // 지키는 것: 관계도에서 제품 라인별로 좁혀 볼 수 있다
  test("제품 라인 필터 칩이 5개 이상 노출된다", async ({ page }) => {
    await switchTasksView(page, "관계도")
    await expect(
      page.getByRole("button", { name: "전체" }).first()
    ).toBeVisible()
    for (const product of ["제품 A", "제품 B", "제품 C", "공통 R&D"]) {
      await expect(
        page.getByText(product, { exact: true }).first()
      ).toBeVisible()
    }
  })

  // 지키는 것: 관계도의 업무 노드를 두 번 누르면 그 업무 상세로 간다 — 맨 위 노드도 도구 막대에
  // 깔리지 않아 누를 수 있다(2026-10-29 CI 에서 깔렸던 것)
  test("REGRESSION: 캔버스 업무 더블클릭 → 실제 UUID 상세 경로", async ({
    page,
  }) => {
    await switchTasksView(page, "관계도")
    await page.getByText("클릭하여 인터랙션", { exact: true }).click()
    const node = page.locator('.react-flow__node[data-id^="task-"]').first()
    await expect(node).toBeVisible()
    const id = (await node.getAttribute("data-id"))!.replace(/^task-/, "")
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    // Select first so the inspector and node outline have settled before the gesture.
    await node.click()
    await expect(
      page.getByRole("button", { name: "상세 열기", exact: true })
    ).toBeVisible()
    await node.dblclick({ delay: 100 })
    await expect(page).toHaveURL(new RegExp(`/tasks/${id}$`))
    await expect(page.locator("body")).not.toContainText(
      "This page could not be found"
    )
  })
})
