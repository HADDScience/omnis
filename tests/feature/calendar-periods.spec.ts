/**
 * 캘린더 — 점이 주인공, 기간은 얇게 · 뒤로(mydocs/tech/calendar.md 4d).
 * PC: 달 전부를 덮는 기간은 「기간 N」 알약 속, 이 달 안의 기간은 칸 바닥 선, 오른쪽은 사흘 목록.
 * 폰: 한 주만 보이고 손잡이로 한 달, 좌우로 밀면 주를 넘기고, 목록을 내리면 위 주 표시의 날짜가 따라간다.
 */
import { expect, test, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { quickLogin } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
const prisma = new PrismaClient()
const tag = `기간시험${Date.now().toString(36)}`
const FULL = `${tag} 올해 지원사업`
const RAIL = `${tag} 박람회`
const POINT = `${tag} 점 미팅`
let calendarId = ""

/** 서울 오늘에서 n 날 뒤의 "YYYY-MM-DD" */
function seoulKey(n = 0) {
  return new Date(Date.now() + 9 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10)
}
/** 그 날 서울 h시 */
function at(key: string, h: number) {
  const [y, m, d] = key.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, d, h - 9))
}

test.beforeAll(async () => {
  if (!LOCAL_DB) return
  const cal = await prisma.externalCalendar.create({
    data: { provider: "naver-works", externalId: `${tag}-cal`, href: `/e2e/${tag}/`, displayName: "E2E 회사 일정", audience: "ALL" },
  })
  calendarId = cal.id
  const ev = (uid: string, summary: string, startAt: Date, endAt: Date, isAllDay = false) => ({
    calendarId, uid: `${tag}-${uid}`, href: `/e2e/${tag}/${uid}.ics`, summary, startAt, endAt, isAllDay,
  })
  await prisma.externalCalendarEvent.createMany({
    data: [
      // 이 달 전부를 덮는다 — 알약 속
      ev("full", FULL, at(seoulKey(-60), 0), at(seoulKey(60), 0), true),
      // 오늘부터 사흘 — 칸 바닥 선, 이름은 오늘 칸에만
      ev("rail", RAIL, at(seoulKey(0), 0), at(seoulKey(3), 0), true),
      ev("point", POINT, at(seoulKey(0), 10), at(seoulKey(0), 11)),
      // 폰 목록이 내릴 만큼 길어지게 — 내일부터 사흘, 날마다 넷
      ...[1, 2, 3].flatMap((d) => [9, 11, 14, 16].map((h) => ev(`d${d}h${h}`, `${tag} ${d}일 뒤 ${h}시`, at(seoulKey(d), h), at(seoulKey(d), h + 1)))),
    ],
  })
})

test.afterAll(async () => {
  if (calendarId) await prisma.externalCalendar.delete({ where: { id: calendarId } }).catch(() => {})
  await prisma.$disconnect()
})

const agendaDays = (page: Page) => page.locator("[data-agenda-day]:visible")

/** 웍스 일정만 켠다 — 데모 업무 마감이 오늘 칸을 채워 시험 일정이 「+N건 더」 로 밀리지 않게 */
async function worksOnly(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem("omnis.calendar.prefs.v1", JSON.stringify({ groups: ["works"], hiddenCalendars: [], taskScope: "mine" }))
  })
}

test("PC — 기간 상자 없이 알약 · 칸 바닥 선 · 점+시각 칸, 오른쪽은 사흘 목록", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 쓴다")
  await worksOnly(page)
  await quickLogin(page, "팀장")
  await page.goto("/calendar")
  await expect(page.locator("[data-agenda]")).toBeVisible()

  await expect(page.getByText("이 달에 걸친 기간")).toHaveCount(0)

  // 알약 — 누르면 목록에 해를 넘는 기간이 있다. 선(칸 바닥)에는 없다
  await page.locator("[data-period-pill]").click()
  await expect(page.locator("[data-period-sheet]")).toContainText(FULL)
  await expect(page.locator("[data-period-sheet]")).not.toContainText(RAIL)
  await page.keyboard.press("Escape")

  // 박람회는 칸 바닥 선 — 이름은 시작 칸(오늘)이 든 주에 한 번
  const rail = page.locator("section [data-rail]").filter({ hasText: RAIL })
  await expect(rail).toHaveCount(1)
  // 선은 일정 칩 아래 — 오늘 칸의 마지막 칩보다 선 위쪽이 낮다
  const todayCell = page.locator(`section [data-day="${seoulKey(0)}"]`)
  const chip = todayCell.locator("[data-event-chip]").filter({ hasText: POINT })
  await expect(chip).toContainText("10:00")
  const chipBox = (await chip.boundingBox())!
  const railBox = (await rail.boundingBox())!
  expect(railBox.y).toBeGreaterThanOrEqual(chipBox.y + chipBox.height - 1)

  // 오른쪽은 오늘부터 사흘
  await expect(agendaDays(page)).toHaveCount(3)
  await expect(agendaDays(page).first()).toHaveAttribute("data-agenda-day", seoulKey(0))
  // 그날 시작하는 박람회는 목록에, 해를 넘는 기간은 접힌 줄 속에
  const first = agendaDays(page).first()
  await expect(first).toContainText(RAIL)
  await expect(first.locator("[data-event-row]").filter({ hasText: FULL })).toHaveCount(0)
  await first.locator("[data-ongoing] button").first().click()
  await expect(first.locator("[data-ongoing]")).toContainText(FULL)

  // 목록의 일정을 누르면 #382 상세
  await first.locator("[data-event-row]").filter({ hasText: POINT }).click()
  await expect(page.locator("[data-event-detail]")).toContainText(POINT)
})

test("폰 — 한 주만, 손잡이로 한 달, 밀면 다음 주, 목록을 내리면 주 표시가 따라간다 @mobile", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 쓴다")
  await page.setViewportSize({ width: 390, height: 844 })
  await worksOnly(page)
  await quickLogin(page, "사원1")
  await page.goto("/calendar")
  await expect(page.locator("[data-agenda]")).toBeVisible()

  const weeks = page.locator("[data-week]:visible")
  const pressed = page.locator("[data-day] button[aria-pressed=true]:visible")
  await expect(weeks).toHaveCount(1)
  await expect(page.locator(`[data-day="${seoulKey(0)}"]:visible`)).toHaveCount(1)

  // 손잡이 — 누르면 한 달, 다시 누르면 한 주
  const handle = page.locator("[data-week-handle]")
  await handle.click()
  expect(await weeks.count()).toBeGreaterThanOrEqual(5)
  await handle.click()
  await expect(weeks).toHaveCount(1)

  // 목록은 오늘부터 날짜별로 이어진다 — 내리면 위 주 표시의 고른 날이 오늘이 아닌 날로 옮겨 간다
  await expect(agendaDays(page).first()).toHaveAttribute("data-agenda-day", seoulKey(0))
  expect(await agendaDays(page).count()).toBeGreaterThanOrEqual(4)
  const todayLabel = await pressed.getAttribute("aria-label")
  await page.mouse.move(195, 700)
  await page.mouse.wheel(0, 1400)
  await expect.poll(async () => pressed.getAttribute("aria-label")).not.toBe(todayLabel)

  // 왼쪽으로 밀면 다음 주
  await page.mouse.wheel(0, -5000)
  const before = await weeks.first().getAttribute("data-week")
  const strip = weeks.first()
  const box = (await strip.boundingBox())!
  await page.mouse.move(box.x + box.width - 30, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 30, box.y + box.height / 2, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => page.locator("[data-week]:visible").first().getAttribute("data-week")).not.toBe(before)
})
