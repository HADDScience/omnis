/**
 * 캘린더 — 웍스 일정을 누르면 상세가 열린다. PC 는 오른쪽 패널, 폰은 아래 서랍.
 * 웍스 캘린더(CALDAV_CALENDARS 의 「E2E 회사 일정」, 전체 공개)와 오늘 일정 둘을 시험 DB 에 직접 넣는다.
 */
import { expect, test, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { quickLogin } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
const prisma = new PrismaClient()
const tag = `상세시험${Date.now().toString(36)}`
const FULL = `${tag} 협력사 미팅`
const BARE = `${tag} 사내 행사`
let calendarId = ""

/** 서울 기준 오늘 h시 */
function seoulToday(h: number) {
  const key = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10)
  const [y, m, d] = key.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, d, h - 9))
}

test.beforeAll(async () => {
  if (!LOCAL_DB) return
  const cal = await prisma.externalCalendar.create({
    data: { provider: "naver-works", externalId: `${tag}-cal`, href: `/e2e/${tag}/`, displayName: "E2E 회사 일정", audience: "ALL" },
  })
  calendarId = cal.id
  await prisma.externalCalendarEvent.createMany({
    data: [
      {
        calendarId,
        uid: `${tag}-full`,
        href: `/e2e/${tag}/full.ics`,
        summary: FULL,
        location: "판교 본사 3층 회의실",
        description: "안건\n1. 시제품 일정\n2. 단가",
        startAt: seoulToday(10),
        endAt: seoulToday(11),
        organizer: `boss-${tag}@e2e.test`,
        attendees: [
          { email: `boss-${tag}@e2e.test`, name: "대표", partstat: "ACCEPTED" },
          { email: `me-${tag}@e2e.test`, name: "사원1", partstat: "TENTATIVE" },
        ],
      },
      // 칸이 비어 있는 일정 — 장소 · 주관 · 참석자 · 설명 줄이 아예 없어야 한다
      { calendarId, uid: `${tag}-bare`, href: `/e2e/${tag}/bare.ics`, summary: BARE, startAt: seoulToday(15), endAt: seoulToday(16) },
    ],
  })
})

test.afterAll(async () => {
  if (calendarId) await prisma.externalCalendar.delete({ where: { id: calendarId } }).catch(() => {})
  await prisma.$disconnect()
})

const detail = (page: Page) => page.locator("[data-event-detail]")
const row = (page: Page, title: string) => page.locator("[data-event-row]").filter({ hasText: title })

async function expectFull(page: Page) {
  const d = detail(page)
  await expect(d).toBeVisible()
  await expect(d.getByRole("heading", { name: FULL })).toBeVisible()
  await expect(d.locator("[data-event-calendar]")).toHaveText("E2E 회사 일정")
  await expect(d.locator("[data-event-when]")).toContainText("오전 10:00 – 오전 11:00")
  await expect(d.locator("[data-event-location]")).toHaveText("판교 본사 3층 회의실")
  await expect(d.locator("[data-event-organizer]")).toContainText("대표")
  // 주관은 참석자 목록에서 빠진다
  await expect(d.locator("[data-event-attendees] li")).toHaveCount(1)
  await expect(d.locator("[data-event-attendees]")).toContainText("사원1")
  await expect(d.locator("[data-event-attendees]")).toContainText("미정")
  await expect(d.locator("[data-event-description]")).toContainText("2. 단가")
  await expect(d.locator("[data-event-works-link]")).toHaveAttribute("href", "https://calendar.worksmobile.com")
  await expect(d.locator("[data-event-works-link]")).toHaveAttribute("target", "_blank")
}

async function expectBare(page: Page) {
  const d = detail(page)
  await expect(d.getByRole("heading", { name: BARE })).toBeVisible()
  await expect(d.locator("[data-event-when]")).toBeVisible()
  for (const sel of ["[data-event-location]", "[data-event-attendees]", "[data-event-description]"]) await expect(d.locator(sel)).toHaveCount(0)
  await expect(d.locator("[data-event-organizer]")).toHaveCount(0)
}

test("PC — 달력 칩과 오른쪽 목록 어느 쪽을 눌러도 오른쪽 패널에 상세가 열리고, 없는 칸은 숨는다", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 쓴다")
  await quickLogin(page, "팀장")
  await page.goto("/calendar")

  // 달력 칸의 칩
  await page.locator("[data-event-chip]").filter({ hasText: FULL }).click()
  await expectFull(page)
  const box = await detail(page).boundingBox()
  const vw = page.viewportSize()!.width
  // 오른쪽 가장자리에 붙은 패널
  expect(box!.x + box!.width).toBeGreaterThan(vw - 40)
  expect(box!.width).toBeLessThan(420)
  await page.keyboard.press("Escape")
  await expect(detail(page)).toHaveCount(0)

  // 오늘 목록의 줄 — 빈 칸은 줄째 없다
  await row(page, BARE).click()
  await expectBare(page)
})

test("폰 — 오늘 목록의 일정을 누르면 아래 서랍으로 상세가 열린다 @mobile", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 쓴다")
  await page.setViewportSize({ width: 390, height: 844 })
  await quickLogin(page, "사원1")
  await page.goto("/calendar")

  await row(page, FULL).click()
  await expectFull(page)
  const box = await detail(page).boundingBox()
  // 화면 아래에 붙은 서랍 — 폭은 화면 전체
  expect(box!.y + box!.height).toBeGreaterThan(844 - 40)
  expect(box!.width).toBeGreaterThan(380)
  // 서랍 안에서 가로로 넘치지 않는다
  const overflow = await detail(page).evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
})
